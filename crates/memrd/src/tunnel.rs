//! The tunnel client: keep one outbound WebSocket to the memr.io relay open, so Claude (web, mobile, desktop) can reach
//! this install with no port forwarding, DNS or TLS on the home network. Frames are `memr_proto::tunnel`.
//!
//! The relay authenticates the person before it forwards anything; this side proves it is the install the license names
//! (a signature with the install key over the relay's nonce), then answers each request frame with the same code as
//! `POST /mcp` ([`memr_server::McpHandle`]). It only runs with a valid license that carries the tunnel, and it never
//! logs a request or an answer.

use anyhow::{Context, Result, bail};
use ed25519_dalek::SigningKey;
use futures_util::{SinkExt, StreamExt};
use memr_proto::license::{Claims, State, sign_challenge};
use memr_proto::tunnel::{ClientFrame, MAX_FRAME_BYTES, PROTO_VERSION, ServerFrame};
use memr_server::McpHandle;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Semaphore, mpsc};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

/// Where the tunnel dials; `MEMR_RELAY_URL` overrides it (tests, staging).
pub const DEFAULT_URL: &str = "wss://memr.io/v1/tunnel";

/// Requests answered at once. The database is one connection at a time anyway; this bounds the waiting.
const CONCURRENT: usize = 8;
/// A connection that stayed up this long was healthy: the next failure starts the backoff over.
const HEALTHY_AFTER: Duration = Duration::from_secs(30);

pub struct Config {
    pub url: String,
    pub dir: PathBuf,
    pub key: SigningKey,
    pub issuers: Vec<ed25519_dalek::VerifyingKey>,
}

/// Why a session ended, which decides how long to wait before the next try.
#[derive(Debug, PartialEq, Eq)]
enum Ended {
    /// The connection dropped (or never came up): retry with the usual backoff.
    Dropped,
    /// The relay said Bye with a reason.
    Bye(String),
}

/// Exponential backoff with full jitter, so a restarted relay is not hit by every install at once.
pub struct Backoff {
    attempt: u32,
    base: Duration,
    cap: Duration,
}

impl Backoff {
    pub fn new(base: Duration, cap: Duration) -> Self {
        Backoff {
            attempt: 0,
            base,
            cap,
        }
    }

    pub fn reset(&mut self) {
        self.attempt = 0;
    }

    /// The next wait: a random time up to `base * 2^attempt` (never above `cap`), at least half the base.
    pub fn next(&mut self) -> Duration {
        let ceiling = self
            .base
            .saturating_mul(1u32.checked_shl(self.attempt.min(16)).unwrap_or(u32::MAX))
            .min(self.cap);
        self.attempt = self.attempt.saturating_add(1);
        let mut b = [0u8; 8];
        let _ = getrandom::fill(&mut b);
        let unit = (u64::from_le_bytes(b) >> 11) as f64 / (1u64 << 53) as f64; // [0, 1)
        let floor = self.base / 2;
        floor + (ceiling.saturating_sub(floor)).mul_f64(unit)
    }
}

/// How long to wait after the relay hung up with a reason: a refusal that will not clear by itself waits long.
fn wait_after_bye(reason: &str) -> Duration {
    match reason {
        // another copy of this install holds the tunnel: do not fight it
        "superseded" => Duration::from_secs(300),
        "license_expired"
        | "license_invalid"
        | "no_tunnel_entitlement"
        | "install_revoked"
        | "install_unknown"
        | "unsupported_protocol" => Duration::from_secs(900),
        _ => Duration::from_secs(60),
    }
}

/// The saved license's claims if it lets this install use the tunnel right now.
fn tunnel_license(cfg: &Config) -> Option<(String, Claims)> {
    let token = std::fs::read_to_string(cfg.dir.join("license")).ok()?;
    let token = token.trim().to_string();
    let claims =
        crate::activation::verify_any(&token, &cfg.issuers, &cfg.key.verifying_key()).ok()?;
    (claims.tunnel && claims.state(crate::activation::now()) == State::Valid)
        .then_some((token, claims))
}

/// Run until the process ends: connect, serve requests, reconnect. Quiet while there is no license with the tunnel.
pub async fn run(cfg: Config, handle: McpHandle) {
    let mut backoff = Backoff::new(Duration::from_secs(1), Duration::from_secs(60));
    loop {
        let Some((token, claims)) = tunnel_license(&cfg) else {
            // not activated, no tunnel on the plan, or between renewals: look again later
            tokio::time::sleep(Duration::from_secs(300)).await;
            continue;
        };
        let started = Instant::now();
        let wait = match session(&cfg, &token, &claims, &handle).await {
            Ok(Ended::Bye(reason)) => {
                eprintln!("memrd: the relay closed the tunnel ({reason})");
                wait_after_bye(&reason)
            }
            Ok(Ended::Dropped) => {
                if started.elapsed() >= HEALTHY_AFTER {
                    backoff.reset();
                }
                backoff.next()
            }
            Err(e) => {
                eprintln!("memrd: tunnel: {e:#}");
                backoff.next()
            }
        };
        tokio::time::sleep(wait).await;
    }
}

fn frame(f: &ClientFrame) -> Result<Message> {
    Ok(Message::text(serde_json::to_string(f)?))
}

fn parse(m: &Message) -> Option<ServerFrame> {
    match m {
        Message::Text(t) if t.len() <= MAX_FRAME_BYTES => serde_json::from_str(t.as_str()).ok(),
        _ => None,
    }
}

async fn session(cfg: &Config, token: &str, claims: &Claims, handle: &McpHandle) -> Result<Ended> {
    let ws_cfg = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME_BYTES + 4096))
        .max_frame_size(Some(MAX_FRAME_BYTES + 4096));
    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(20),
        tokio_tungstenite::connect_async_with_config(cfg.url.as_str(), Some(ws_cfg), false),
    )
    .await
    .context("connecting to the relay timed out")?
    .context("connecting to the relay")?;

    ws.send(frame(&ClientFrame::Hello {
        proto: PROTO_VERSION,
        install: claims.install.clone(),
        license: token.to_string(),
    })?)
    .await?;
    let nonce = match handshake_step(&mut ws).await? {
        Step::Frame(ServerFrame::Challenge { nonce }) => nonce,
        Step::Frame(_) => bail!("the relay did not start with a challenge"),
        Step::Ended(e) => return Ok(e),
    };
    ws.send(frame(&ClientFrame::Proof {
        sig: sign_challenge(&nonce, &cfg.key),
    })?)
    .await?;
    match handshake_step(&mut ws).await? {
        Step::Frame(ServerFrame::Ready { .. }) => {}
        Step::Frame(_) => bail!("the relay did not say ready"),
        Step::Ended(e) => return Ok(e),
    }

    // Answers are produced by tasks and written by this one, so a slow answer never holds up a ping.
    let (out_tx, mut out_rx) = mpsc::channel::<ClientFrame>(CONCURRENT * 2);
    let gate = Arc::new(Semaphore::new(CONCURRENT));
    loop {
        tokio::select! {
            out = out_rx.recv() => {
                let Some(f) = out else { return Ok(Ended::Dropped) };
                ws.send(frame(&f)?).await?;
            }
            msg = ws.next() => {
                let Some(msg) = msg else { return Ok(Ended::Dropped) };
                let msg = msg?;
                match msg {
                    Message::Close(_) => return Ok(Ended::Dropped),
                    Message::Ping(_) | Message::Pong(_) => continue,
                    _ => {}
                }
                match parse(&msg) {
                    Some(ServerFrame::Request { id, body }) => {
                        let permit = gate.clone().acquire_owned().await?;
                        let (tx, handle) = (out_tx.clone(), handle.clone());
                        tokio::spawn(async move {
                            let answer = answer(&handle, &body).await;
                            let _ = tx.send(ClientFrame::Response { id, body: answer }).await;
                            drop(permit);
                        });
                    }
                    Some(ServerFrame::Ping { n }) => ws.send(frame(&ClientFrame::Pong { n })?).await?,
                    Some(ServerFrame::Bye { reason }) => return Ok(Ended::Bye(reason)),
                    // a late Ready, a stray Challenge, or something unreadable: ignore it
                    Some(_) | None => {}
                }
            }
        }
    }
}

enum Step {
    Frame(ServerFrame),
    Ended(Ended),
}

async fn handshake_step<S>(ws: &mut S) -> Result<Step>
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let next = tokio::time::timeout(Duration::from_secs(15), ws.next())
            .await
            .context("the relay did not answer the handshake")?;
        let Some(msg) = next else {
            return Ok(Step::Ended(Ended::Dropped));
        };
        match msg? {
            Message::Close(_) => return Ok(Step::Ended(Ended::Dropped)),
            Message::Ping(_) | Message::Pong(_) => continue,
            m => match parse(&m) {
                Some(ServerFrame::Bye { reason }) => return Ok(Step::Ended(Ended::Bye(reason))),
                Some(f) => return Ok(Step::Frame(f)),
                None => bail!("the relay sent something that is not a frame"),
            },
        }
    }
}

/// The answer to one request frame: the MCP code's answer, unless it would not fit in a frame.
async fn answer(handle: &McpHandle, body: &Value) -> Value {
    fit(handle.call(body).await, body)
}

/// The answer, or an error in its place when it would not fit in a frame (the relay drops a tunnel that sends one).
fn fit(a: Value, body: &Value) -> Value {
    let too_big = serde_json::to_string(&a).map_or(true, |s| s.len() + 64 > MAX_FRAME_BYTES);
    if too_big {
        let id = body.get("id").cloned().unwrap_or(Value::Null);
        return json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000,
            "message": "the answer is larger than the tunnel carries (1 MiB): ask for less at a time"}});
    }
    a
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use http_body_util::BodyExt;
    use memr_proto::license::{self, Claims};
    use memr_relay::{InstallRecord, Installs, Options, Relay};
    use std::collections::HashMap;
    use std::sync::Mutex;
    use tower::ServiceExt;

    #[test]
    fn backoff_grows_stays_under_the_cap_and_resets() {
        let mut b = Backoff::new(Duration::from_secs(1), Duration::from_secs(60));
        let mut ceiling = Duration::from_secs(1);
        for _ in 0..12 {
            let w = b.next();
            assert!(w >= Duration::from_millis(500), "{w:?}");
            assert!(
                w <= ceiling.max(Duration::from_secs(1)),
                "{w:?} > {ceiling:?}"
            );
            ceiling = (ceiling * 2).min(Duration::from_secs(60));
        }
        assert!(b.next() <= Duration::from_secs(60));
        b.reset();
        assert!(b.next() <= Duration::from_secs(1));
    }

    #[test]
    fn a_refusal_waits_longer_than_a_drop() {
        assert!(wait_after_bye("license_expired") > wait_after_bye("something_new"));
        assert!(wait_after_bye("superseded") >= Duration::from_secs(300));
    }

    struct Records(Mutex<HashMap<String, InstallRecord>>);
    #[async_trait::async_trait]
    impl Installs for Records {
        async fn find(&self, id: &str) -> Option<InstallRecord> {
            self.0.lock().unwrap().get(id).cloned()
        }
        async fn active_for(&self, account: &str) -> Option<InstallRecord> {
            self.0
                .lock()
                .unwrap()
                .values()
                .find(|r| r.account == account && !r.revoked)
                .cloned()
        }
    }
    struct Env {
        relay: Arc<Relay>,
        url: String,
        issuer: SigningKey,
        install: SigningKey,
        dir: PathBuf,
        handle: McpHandle,
        records: Arc<Records>,
    }

    fn handle() -> McpHandle {
        // ping, initialize and notifications are answered without the database, so a URL that goes nowhere will do
        let services = memr_server::Services {
            auth: Box::new(crate::local::NoAuth::new(vec![])),
            tenancy: Box::new(crate::local::OwnerTenancy),
            entitlements: Box::new(crate::activation::Licensed {
                dir: std::env::temp_dir(),
                issuers: vec![],
                install: None,
            }),
            capabilities: serde_json::json!({}),
            pictures: None,
            embedder: None,
        };
        memr_server::build(
            memr_server::Db::new("postgres://nobody@127.0.0.1:1/none"),
            services,
            memr_server::WebOptions::default(),
        )
        .1
    }

    async fn env(tweak: impl FnOnce(&mut InstallRecord)) -> Env {
        let issuer = SigningKey::from_bytes(&[7; 32]);
        let install = SigningKey::from_bytes(&[9; 32]);
        let mut rec = InstallRecord {
            id: "inst_1".into(),
            account: "acct_1".into(),
            key: install.verifying_key(),
            revoked: false,
            tunnel: true,
        };
        tweak(&mut rec);
        let records = Arc::new(Records(Mutex::new(HashMap::from([(
            "inst_1".to_string(),
            rec,
        )]))));
        let relay = Relay::new(
            vec![issuer.verifying_key()],
            records.clone(),
            Options {
                request_timeout: Duration::from_secs(5),
                internal_secret: Some("s3cret".into()),
                ..Options::default()
            },
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/v1/tunnel", listener.local_addr().unwrap());
        let app = relay.router();
        tokio::spawn(async move { axum::serve(listener, app).await });
        let dir = std::env::temp_dir().join(format!("memrd-tunnel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Env {
            relay,
            url,
            issuer,
            install,
            dir,
            handle: handle(),
            records,
        }
    }

    impl Env {
        fn claims(&self, tunnel: bool, exp_in: i64) -> Claims {
            let now = crate::activation::now();
            Claims {
                sub: "acct_1".into(),
                install: "inst_1".into(),
                key: license::encode_key(&self.install.verifying_key()),
                plan: "personal".into(),
                users: 1,
                namespaces: 1,
                tunnel,
                iat: now,
                exp: now + exp_in,
            }
        }

        fn config(&self, key: SigningKey) -> Config {
            Config {
                url: self.url.clone(),
                dir: self.dir.clone(),
                key,
                issuers: vec![self.issuer.verifying_key()],
            }
        }

        /// One session with this license, in the background; the result is what ended it.
        fn connect(
            &self,
            claims: Claims,
            key: SigningKey,
        ) -> tokio::task::JoinHandle<Result<Ended>> {
            let token = license::sign(&claims, &self.issuer);
            let (cfg, handle) = (self.config(key), self.handle.clone());
            tokio::spawn(async move { session(&cfg, &token, &claims, &handle).await })
        }

        async fn wait_online(&self) {
            for _ in 0..200 {
                if self.relay.is_online("inst_1") {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            panic!("the tunnel never came up");
        }

        /// What the hosted function sends: the shared secret, and the account it has already authenticated.
        async fn post(&self, secret: &str, body: Value) -> (StatusCode, Value) {
            self.post_for(secret, "acct_1", body).await
        }

        async fn post_for(&self, secret: &str, account: &str, body: Value) -> (StatusCode, Value) {
            let req = Request::post("/internal/forward")
                .header(header::AUTHORIZATION, format!("Bearer {secret}"))
                .header(memr_relay::ACCOUNT_HEADER, account)
                .body(Body::from(body.to_string()))
                .unwrap();
            let res = self.relay.router().oneshot(req).await.unwrap();
            let status = res.status();
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            (
                status,
                serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            )
        }
    }

    fn ping(id: u64) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "method": "ping"})
    }

    #[tokio::test]
    async fn a_request_through_the_relay_is_answered_by_the_install() {
        let e = env(|_| {}).await;
        let task = e.connect(e.claims(true, 3600), e.install.clone());
        e.wait_online().await;

        let (status, answer) = e.post("s3cret", ping(5)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(answer, json!({"jsonrpc": "2.0", "id": 5, "result": {}}));

        // a notification has nothing to say: accepted, no body
        let (status, _) = e
            .post(
                "s3cret",
                json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            )
            .await;
        assert_eq!(status, StatusCode::ACCEPTED);

        // several at once, each matched to its own caller
        let mut all = Vec::new();
        for i in 10..20u64 {
            let relay = e.relay.clone();
            all.push(tokio::spawn(async move {
                (i, relay.forward("inst_1", ping(i)).await)
            }));
        }
        for t in all {
            let (i, a) = t.await.unwrap();
            assert_eq!(a.unwrap()["id"], i);
        }
        task.abort();
    }

    #[tokio::test]
    async fn only_the_hosted_function_may_forward_and_only_to_its_own_account() {
        let e = env(|_| {}).await;
        let _task = e.connect(e.claims(true, 3600), e.install.clone());
        e.wait_online().await;
        // no secret, the wrong secret, or an empty one
        let (status, _) = e.post("wrong", ping(1)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, _) = e.post("", ping(1)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        // another account has no install: it is told so, and nothing reaches this one
        let (status, answer) = e.post_for("s3cret", "acct_2", ping(2)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(answer["error"]["code"], -32001);
        assert!(
            answer["error"]["message"]
                .as_str()
                .unwrap()
                .contains("no active")
        );
        // and a relay with no secret set does not mount the route at all
        let bare = Relay::new(vec![], e.records.clone(), Options::default());
        let req = Request::post("/internal/forward")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            bare.router().oneshot(req).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn an_offline_install_gets_a_clear_error_not_a_hang() {
        let e = env(|_| {}).await;
        let (status, answer) = e.post("s3cret", ping(3)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(answer["id"], 3);
        assert_eq!(answer["error"]["code"], -32001);
        assert!(
            answer["error"]["message"]
                .as_str()
                .unwrap()
                .contains("offline")
        );
    }

    #[tokio::test]
    async fn a_newer_tunnel_supersedes_the_older_one() {
        let e = env(|_| {}).await;
        let first = e.connect(e.claims(true, 3600), e.install.clone());
        e.wait_online().await;
        let second = e.connect(e.claims(true, 3600), e.install.clone());
        let ended = tokio::time::timeout(Duration::from_secs(5), first)
            .await
            .expect("the first tunnel should be closed")
            .unwrap()
            .unwrap();
        assert_eq!(ended, Ended::Bye("superseded".into()));
        // and the new one carries traffic
        let a = e.relay.forward("inst_1", ping(1)).await.unwrap();
        assert_eq!(a["id"], 1);
        second.abort();
    }

    async fn refused(e: &Env, claims: Claims, key: SigningKey) -> Ended {
        tokio::time::timeout(Duration::from_secs(5), e.connect(claims, key))
            .await
            .expect("the relay should answer")
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn the_relay_refuses_what_it_should() {
        let bye = |r: &str| Ended::Bye(r.into());

        let e = env(|_| {}).await;
        // expired (the relay gives no grace), and a license without the tunnel
        assert_eq!(
            refused(&e, e.claims(true, -10), e.install.clone()).await,
            bye("license_expired")
        );
        assert_eq!(
            refused(&e, e.claims(false, 3600), e.install.clone()).await,
            bye("no_tunnel_entitlement")
        );
        // signed by someone else
        let mut forged = e.claims(true, 3600);
        forged.sub = "acct_2".into();
        assert_eq!(
            refused(&e, forged, e.install.clone()).await,
            bye("license_invalid")
        );
        // the license is right but the connecting machine does not hold the install key
        assert_eq!(
            refused(&e, e.claims(true, 3600), SigningKey::from_bytes(&[1; 32])).await,
            bye("bad_proof")
        );
        assert!(!e.relay.is_online("inst_1"));

        // revoked at memr.io: refused at once, whatever the license says
        let e = env(|r| r.revoked = true).await;
        assert_eq!(
            refused(&e, e.claims(true, 3600), e.install.clone()).await,
            bye("install_revoked")
        );
        // the plan no longer carries the tunnel
        let e = env(|r| r.tunnel = false).await;
        assert_eq!(
            refused(&e, e.claims(true, 3600), e.install.clone()).await,
            bye("no_tunnel_entitlement")
        );
        // an install the relay never heard of
        let e = env(|_| {}).await;
        e.records.0.lock().unwrap().clear();
        assert_eq!(
            refused(&e, e.claims(true, 3600), e.install.clone()).await,
            bye("install_unknown")
        );
    }

    #[test]
    fn an_answer_too_big_for_a_frame_is_an_error_not_a_dropped_tunnel() {
        let ask = json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call"});
        let small = json!({"jsonrpc": "2.0", "id": 4, "result": {"ok": true}});
        assert_eq!(fit(small.clone(), &ask), small);
        let huge = json!({"jsonrpc": "2.0", "id": 4, "result": "x".repeat(MAX_FRAME_BYTES)});
        let a = fit(huge, &ask);
        assert_eq!(a["id"], 4);
        assert!(a["error"]["message"].as_str().unwrap().contains("1 MiB"));
        assert!(serde_json::to_string(&a).unwrap().len() < MAX_FRAME_BYTES);
    }

    #[tokio::test]
    async fn the_tunnel_stays_up_through_pings() {
        let mut e = env(|_| {}).await;
        // a relay that pings every 100 ms drops a client that does not pong; this one must stay online
        let issuer = e.issuer.clone();
        let relay = Relay::new(
            vec![issuer.verifying_key()],
            e.records.clone(),
            Options {
                ping_every: Duration::from_millis(100),
                ..Options::default()
            },
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        e.url = format!("ws://{}/v1/tunnel", listener.local_addr().unwrap());
        let app = relay.router();
        tokio::spawn(async move { axum::serve(listener, app).await });
        e.relay = relay;
        let task = e.connect(e.claims(true, 3600), e.install.clone());
        e.wait_online().await;
        tokio::time::sleep(Duration::from_millis(700)).await; // seven pings
        assert!(e.relay.is_online("inst_1"));
        assert_eq!(e.relay.forward("inst_1", ping(2)).await.unwrap()["id"], 2);
        task.abort();
    }

    #[test]
    fn only_a_valid_license_with_the_tunnel_connects() {
        let issuer = SigningKey::from_bytes(&[7; 32]);
        let install = SigningKey::from_bytes(&[9; 32]);
        let dir = std::env::temp_dir().join(format!("memrd-tunnel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            url: String::new(),
            dir: dir.clone(),
            key: install.clone(),
            issuers: vec![issuer.verifying_key()],
        };
        assert!(tunnel_license(&cfg).is_none(), "not activated");
        let now = crate::activation::now();
        let claims = |tunnel, exp| Claims {
            sub: "a".into(),
            install: "i".into(),
            key: license::encode_key(&install.verifying_key()),
            plan: "personal".into(),
            users: 1,
            namespaces: 1,
            tunnel,
            iat: now,
            exp,
        };
        let put =
            |c: &Claims| std::fs::write(dir.join("license"), license::sign(c, &issuer)).unwrap();
        put(&claims(false, now + 3600));
        assert!(tunnel_license(&cfg).is_none(), "no tunnel on the plan");
        put(&claims(true, now - 10));
        assert!(
            tunnel_license(&cfg).is_none(),
            "expired (grace is for the data, not the tunnel)"
        );
        put(&claims(true, now + 3600));
        assert!(tunnel_license(&cfg).is_some());
    }
}

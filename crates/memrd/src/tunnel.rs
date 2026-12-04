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
    use memr_proto::license::{self, Claims};
    use memr_proto::tunnel::ServerFrame;
    use tokio::net::TcpListener;
    use tokio_tungstenite::WebSocketStream;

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

    // ---- the client against a stand-in for the other end of the wire format --------------------------------------

    type Peer = WebSocketStream<tokio::net::TcpStream>;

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

    struct Fixture {
        listener: TcpListener,
        issuer: SigningKey,
        install: SigningKey,
        dir: PathBuf,
    }

    async fn fixture() -> Fixture {
        let dir = std::env::temp_dir().join(format!("memrd-tunnel-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Fixture {
            listener: TcpListener::bind("127.0.0.1:0").await.unwrap(),
            issuer: SigningKey::from_bytes(&[7; 32]),
            install: SigningKey::from_bytes(&[9; 32]),
            dir,
        }
    }

    impl Fixture {
        fn claims(&self, exp_in: i64) -> Claims {
            let now = crate::activation::now();
            Claims {
                sub: "acct_1".into(),
                install: "inst_1".into(),
                key: license::encode_key(&self.install.verifying_key()),
                plan: "personal".into(),
                users: 1,
                namespaces: 1,
                tunnel: true,
                iat: now,
                exp: now + exp_in,
            }
        }

        /// The client, in the background, against whatever accepts on this fixture's port.
        fn client(&self) -> tokio::task::JoinHandle<Result<Ended>> {
            let claims = self.claims(3600);
            let token = license::sign(&claims, &self.issuer);
            let cfg = Config {
                url: format!("ws://{}/", self.listener.local_addr().unwrap()),
                dir: self.dir.clone(),
                key: self.install.clone(),
                issuers: vec![self.issuer.verifying_key()],
            };
            let handle = handle();
            tokio::spawn(async move { session(&cfg, &token, &claims, &handle).await })
        }

        async fn accept(&self) -> Peer {
            let (tcp, _) = self.listener.accept().await.unwrap();
            tokio_tungstenite::accept_async(tcp).await.unwrap()
        }

        /// Takes the client through the handshake, checking what it sends: the hello names this install and carries a
        /// license that verifies, and the proof is a signature by the install's key over the challenge.
        async fn handshake(&self, ws: &mut Peer) {
            let Some(ClientFrame::Hello {
                proto,
                install,
                license: token,
            }) = recv(ws).await
            else {
                panic!("expected a hello");
            };
            assert_eq!(proto, PROTO_VERSION);
            assert_eq!(install, "inst_1");
            let claims = license::verify(&token, &self.issuer.verifying_key()).unwrap();
            assert_eq!(claims.install, "inst_1");
            send(
                ws,
                &ServerFrame::Challenge {
                    nonce: "n-123".into(),
                },
            )
            .await;
            let Some(ClientFrame::Proof { sig }) = recv(ws).await else {
                panic!("expected a proof");
            };
            assert!(license::verify_challenge(
                "n-123",
                &sig,
                &self.install.verifying_key()
            ));
            send(ws, &ServerFrame::Ready { license: None }).await;
        }
    }

    async fn send(ws: &mut Peer, f: &ServerFrame) {
        ws.send(Message::text(serde_json::to_string(f).unwrap()))
            .await
            .unwrap();
    }

    async fn recv(ws: &mut Peer) -> Option<ClientFrame> {
        loop {
            let m = tokio::time::timeout(Duration::from_secs(5), ws.next())
                .await
                .expect("the client should have sent something")?
                .ok()?;
            if let Message::Text(t) = m {
                return serde_json::from_str(t.as_str()).ok();
            }
        }
    }

    async fn ended(client: tokio::task::JoinHandle<Result<Ended>>) -> Ended {
        tokio::time::timeout(Duration::from_secs(5), client)
            .await
            .expect("the client should have stopped")
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn the_client_proves_the_install_key_and_answers_requests_with_the_mcp_code() {
        let f = fixture().await;
        let client = f.client();
        let mut ws = f.accept().await;
        f.handshake(&mut ws).await;

        let ask = |id: u64, body: Value| ServerFrame::Request { id, body };
        send(
            &mut ws,
            &ask(7, json!({"jsonrpc": "2.0", "id": 5, "method": "ping"})),
        )
        .await;
        let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
            panic!("expected a response");
        };
        assert_eq!(
            (id, body),
            (7, json!({"jsonrpc": "2.0", "id": 5, "result": {}}))
        );

        // a notification has nothing to say: the response carries no body
        send(
            &mut ws,
            &ask(
                8,
                json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            ),
        )
        .await;
        let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
            panic!("expected a response");
        };
        assert_eq!((id, body), (8, Value::Null));

        // several at once come back each under its own id
        for i in 10..20u64 {
            send(
                &mut ws,
                &ask(i, json!({"jsonrpc": "2.0", "id": i, "method": "ping"})),
            )
            .await;
        }
        let mut seen = Vec::new();
        for _ in 10..20 {
            let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
                panic!("expected a response");
            };
            assert_eq!(body["id"], id);
            seen.push(id);
        }
        seen.sort_unstable();
        assert_eq!(seen, (10..20).collect::<Vec<_>>());
        client.abort();
    }

    #[tokio::test]
    async fn the_client_answers_a_ping_with_the_same_number() {
        let f = fixture().await;
        let client = f.client();
        let mut ws = f.accept().await;
        f.handshake(&mut ws).await;
        send(&mut ws, &ServerFrame::Ping { n: 41 }).await;
        assert_eq!(recv(&mut ws).await, Some(ClientFrame::Pong { n: 41 }));
        client.abort();
    }

    #[tokio::test]
    async fn a_bye_ends_the_session_with_its_reason_in_the_handshake_and_after() {
        // in the middle of the handshake
        let f = fixture().await;
        let client = f.client();
        let mut ws = f.accept().await;
        assert!(matches!(
            recv(&mut ws).await,
            Some(ClientFrame::Hello { .. })
        ));
        send(
            &mut ws,
            &ServerFrame::Bye {
                reason: "license_expired".into(),
            },
        )
        .await;
        assert_eq!(ended(client).await, Ended::Bye("license_expired".into()));

        // once established
        let f = fixture().await;
        let client = f.client();
        let mut ws = f.accept().await;
        f.handshake(&mut ws).await;
        send(
            &mut ws,
            &ServerFrame::Bye {
                reason: "superseded".into(),
            },
        )
        .await;
        assert_eq!(ended(client).await, Ended::Bye("superseded".into()));
    }

    #[tokio::test]
    async fn a_dropped_connection_is_a_drop_to_retry_not_a_refusal() {
        let f = fixture().await;
        let client = f.client();
        let mut ws = f.accept().await;
        f.handshake(&mut ws).await;
        drop(ws);
        // a connection that just goes away is either a clean end or a protocol error; neither is a refusal, and `run` backs
        // off and retries on both
        let result = tokio::time::timeout(Duration::from_secs(5), client)
            .await
            .expect("the client should have stopped")
            .unwrap();
        assert!(matches!(result, Ok(Ended::Dropped) | Err(_)), "{result:?}");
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

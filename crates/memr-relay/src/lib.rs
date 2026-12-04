//! The relay: the memr.io side of the tunnel.
//!
//! A self-hosted install dials out to `GET /v1/tunnel` (a WebSocket) and proves who it is. There is no connector URL of
//! its own: Claude talks to the one hosted `/mcp`, and when a tool call names the person's self-hosted namespace, the
//! hosted function (which has already done the OAuth, the connector revoke checks and the rate limits) hands the message
//! to `POST /internal/forward` here, which sends it down that account's tunnel as a request frame. Frames are
//! `memr_proto::tunnel`, the same crate the daemon uses, so the two sides cannot drift.
//!
//! What this crate decides, and what a deployment supplies:
//! * **Decided here:** the handshake (license signature and expiry, install ownership, the entitlement, proof of the
//!   install key), one live tunnel per install (a newer one supersedes), keepalive, the frame cap, forwarding with a
//!   timeout, and a clear JSON-RPC error when the install is offline.
//! * **Supplied** ([`Installs`]): the install records (hosted: `private.installs`). The internal route answers only a
//!   caller that holds the shared secret ([`Options::internal_secret`]); without one it is not mounted at all.
//!
//! Request and answer bodies are never logged or stored; only counts and bytes are metered ([`Meter`]).

use async_trait::async_trait;
use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use ed25519_dalek::VerifyingKey;
use memr_proto::license::{self, Claims};
use memr_proto::tunnel::{ClientFrame, MAX_FRAME_BYTES, PROTO_VERSION, ServerFrame};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

/// What the relay knows about an install (hosted: a row of `private.installs`, and the plan's tunnel entitlement now).
#[derive(Clone, Debug)]
pub struct InstallRecord {
    pub id: String,
    /// The account that owns it (the license's `sub`).
    pub account: String,
    /// The install's public key.
    pub key: VerifyingKey,
    /// `revoked_at` is set: the tunnel is refused at once, whatever the license says.
    pub revoked: bool,
    /// The account's plan carries the tunnel right now (a cancelled plan stops it before the license runs out).
    pub tunnel: bool,
}

/// Counts for one tunnel session, reported when it ends. No bodies, ever.
#[derive(Clone, Copy, Debug, Default)]
pub struct Meter {
    pub requests: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
}

#[async_trait]
pub trait Installs: Send + Sync {
    async fn find(&self, install: &str) -> Option<InstallRecord>;
    /// The account's one active install (an account has at most one), for `/h/mcp`.
    async fn active_for(&self, account: &str) -> Option<InstallRecord>;
    /// The tunnel just came up (`last seen`).
    async fn seen(&self, _install: &str) {}
    /// The tunnel ended; here is what passed through it.
    async fn metered(&self, _install: &str, _m: Meter) {}
}

#[derive(Clone, Debug)]
pub struct Options {
    /// How long to wait for the install's answer to one request.
    pub request_timeout: Duration,
    /// Ping this often; a tunnel that has not answered the previous ping by the next one is dropped.
    pub ping_every: Duration,
    /// How long each handshake step may take.
    pub handshake_step: Duration,
    /// Requests waiting for a tunnel that is busy.
    pub queue: usize,
    /// The secret the hosted `mcp` function sends to `/internal/forward`. None: that route is not mounted.
    pub internal_secret: Option<String>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            request_timeout: Duration::from_secs(60),
            ping_every: Duration::from_secs(25),
            handshake_step: Duration::from_secs(10),
            queue: 32,
            internal_secret: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ForwardError {
    /// No live tunnel for this install.
    Offline,
    /// The install did not answer in time.
    Timeout,
}

struct Job {
    body: Value,
    reply: oneshot::Sender<Value>,
}

struct Live {
    generation: u64,
    jobs: mpsc::Sender<Job>,
}

pub struct Relay {
    issuers: Vec<VerifyingKey>,
    installs: Arc<dyn Installs>,
    opts: Options,
    live: Mutex<HashMap<String, Live>>,
    generation: std::sync::atomic::AtomicU64,
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl Relay {
    pub fn new(
        issuers: Vec<VerifyingKey>,
        installs: Arc<dyn Installs>,
        opts: Options,
    ) -> Arc<Self> {
        Arc::new(Relay {
            issuers,
            installs,
            opts,
            live: Mutex::new(HashMap::new()),
            generation: std::sync::atomic::AtomicU64::new(0),
        })
    }

    /// `GET /v1/tunnel` (the install dials in), and `POST /internal/forward` (the hosted function's requests) when an
    /// internal secret is set.
    pub fn router(self: &Arc<Self>) -> Router {
        let mut r = Router::new().route("/v1/tunnel", get(tunnel_upgrade));
        if self.opts.internal_secret.is_some() {
            r = r.route("/internal/forward", post(forward_post));
        }
        r.layer(DefaultBodyLimit::max(MAX_FRAME_BYTES))
            .with_state(self.clone())
    }

    pub fn is_online(&self, install: &str) -> bool {
        self.live
            .lock()
            .map(|l| l.get(install).is_some_and(|l| !l.jobs.is_closed()))
            .unwrap_or(false)
    }

    /// Send one JSON-RPC message (or batch) down the install's tunnel and wait for the answer.
    pub async fn forward(&self, install: &str, body: Value) -> Result<Value, ForwardError> {
        let jobs = {
            let live = self.live.lock().map_err(|_| ForwardError::Offline)?;
            live.get(install).map(|l| l.jobs.clone())
        }
        .ok_or(ForwardError::Offline)?;
        let (reply, answer) = oneshot::channel();
        jobs.send(Job { body, reply })
            .await
            .map_err(|_| ForwardError::Offline)?;
        match tokio::time::timeout(self.opts.request_timeout, answer).await {
            Ok(Ok(v)) => Ok(v),
            // the sender went away: the tunnel closed while the request was in flight
            Ok(Err(_)) => Err(ForwardError::Offline),
            Err(_) => Err(ForwardError::Timeout),
        }
    }

    fn register(&self, install: &str, jobs: mpsc::Sender<Job>) -> u64 {
        let generation = self
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        if let Ok(mut live) = self.live.lock() {
            // dropping the old entry closes its job channel: that tunnel says Bye{superseded} and ends
            live.insert(install.to_string(), Live { generation, jobs });
        }
        generation
    }

    fn unregister(&self, install: &str, generation: u64) {
        if let Ok(mut live) = self.live.lock()
            && live
                .get(install)
                .is_some_and(|l| l.generation == generation)
        {
            live.remove(install);
        }
    }
}

// ---- the install's side: the tunnel -------------------------------------------------------------------------------

async fn tunnel_upgrade(State(r): State<Arc<Relay>>, ws: WebSocketUpgrade) -> Response {
    ws.max_message_size(MAX_FRAME_BYTES + 4096)
        .max_frame_size(MAX_FRAME_BYTES + 4096)
        .on_upgrade(move |socket| async move { serve_tunnel(r, socket).await })
}

async fn send_frame(ws: &mut WebSocket, f: &ServerFrame) -> bool {
    match serde_json::to_string(f) {
        Ok(t) => ws.send(Message::Text(t.into())).await.is_ok(),
        Err(_) => false,
    }
}

async fn bye(ws: &mut WebSocket, reason: &str) {
    send_frame(
        ws,
        &ServerFrame::Bye {
            reason: reason.into(),
        },
    )
    .await;
    let _ = ws.send(Message::Close(None)).await;
}

/// The next client frame, within `limit`. `None`: it hung up, sent something else, or was too slow.
async fn next_frame(ws: &mut WebSocket, limit: Duration) -> Option<ClientFrame> {
    loop {
        match tokio::time::timeout(limit, ws.recv()).await.ok()?? {
            Ok(Message::Text(t)) if t.len() <= MAX_FRAME_BYTES => {
                return serde_json::from_str(t.as_str()).ok();
            }
            Ok(Message::Ping(_) | Message::Pong(_)) => continue,
            _ => return None,
        }
    }
}

fn nonce() -> String {
    let mut b = [0u8; 24];
    // an entropy failure is not recoverable and not expected; an all-zero nonce is refused by the proof check below
    let _ = getrandom::fill(&mut b);
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    URL_SAFE_NO_PAD.encode(b)
}

/// Why a hello is refused, as the `Bye` reason the install shows its owner.
fn check_hello(
    r: &Relay,
    install: &str,
    token: &str,
    rec: &InstallRecord,
) -> Result<Claims, &'static str> {
    let claims = r
        .issuers
        .iter()
        .find_map(|k| license::verify(token, k).ok())
        .ok_or("license_invalid")?;
    if claims.install != install || install != rec.id || claims.sub != rec.account {
        return Err("license_invalid");
    }
    if claims.key != license::encode_key(&rec.key) {
        return Err("license_invalid");
    }
    if rec.revoked {
        return Err("install_revoked");
    }
    // The relay is stricter than the daemon: the grace period is for the person's own data, not for our bandwidth.
    if now() > claims.exp {
        return Err("license_expired");
    }
    if !claims.tunnel || !rec.tunnel {
        return Err("no_tunnel_entitlement");
    }
    Ok(claims)
}

async fn serve_tunnel(r: Arc<Relay>, mut ws: WebSocket) {
    let step = r.opts.handshake_step;
    let Some(ClientFrame::Hello {
        proto,
        install,
        license: token,
    }) = next_frame(&mut ws, step).await
    else {
        return bye(&mut ws, "bad_hello").await;
    };
    if proto != PROTO_VERSION {
        return bye(&mut ws, "unsupported_protocol").await;
    }
    let Some(rec) = r.installs.find(&install).await else {
        return bye(&mut ws, "install_unknown").await;
    };
    if let Err(why) = check_hello(&r, &install, &token, &rec) {
        return bye(&mut ws, why).await;
    }
    let n = nonce();
    if !send_frame(&mut ws, &ServerFrame::Challenge { nonce: n.clone() }).await {
        return;
    }
    let Some(ClientFrame::Proof { sig }) = next_frame(&mut ws, step).await else {
        return bye(&mut ws, "bad_proof").await;
    };
    if !license::verify_challenge(&n, &sig, &rec.key) {
        return bye(&mut ws, "bad_proof").await;
    }
    if !send_frame(&mut ws, &ServerFrame::Ready { license: None }).await {
        return;
    }
    let (jobs_tx, jobs_rx) = mpsc::channel(r.opts.queue);
    let generation = r.register(&install, jobs_tx);
    r.installs.seen(&install).await;
    let meter = run(&r, ws, jobs_rx).await;
    r.unregister(&install, generation);
    r.installs.metered(&install, meter).await;
}

/// The established tunnel: forward jobs down, answers up, keep it alive.
async fn run(r: &Relay, mut ws: WebSocket, mut jobs: mpsc::Receiver<Job>) -> Meter {
    let mut meter = Meter::default();
    let mut pending: HashMap<u64, oneshot::Sender<Value>> = HashMap::new();
    let mut next_id = 1u64;
    let mut ping = tokio::time::interval(r.opts.ping_every);
    ping.tick().await;
    let mut ping_n = 0u64;
    let mut awaiting_pong = false;
    loop {
        tokio::select! {
            job = jobs.recv() => {
                let Some(job) = job else {
                    // a newer tunnel took this install's place
                    bye(&mut ws, "superseded").await;
                    break;
                };
                let id = next_id;
                next_id += 1;
                let frame = ServerFrame::Request { id, body: job.body };
                let Ok(text) = serde_json::to_string(&frame) else { continue };
                meter.requests += 1;
                meter.bytes_out += text.len() as u64;
                pending.insert(id, job.reply);
                if ws.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            msg = ws.recv() => {
                let text = match msg {
                    Some(Ok(Message::Text(t))) if t.len() <= MAX_FRAME_BYTES => t,
                    Some(Ok(Message::Ping(_))) => continue,
                    _ => break, // closed, binary, oversized or an error
                };
                meter.bytes_in += text.len() as u64;
                match serde_json::from_str::<ClientFrame>(text.as_str()) {
                    Ok(ClientFrame::Response { id, body }) => {
                        if let Some(reply) = pending.remove(&id) {
                            let _ = reply.send(body);
                        }
                    }
                    Ok(ClientFrame::Pong { n }) if n == ping_n => awaiting_pong = false,
                    Ok(ClientFrame::Pong { .. }) => {}
                    // a second hello or proof, or something unreadable: not how this goes
                    _ => break,
                }
            }
            _ = ping.tick() => {
                if awaiting_pong {
                    break; // did not answer the last ping
                }
                ping_n += 1;
                awaiting_pong = true;
                if !send_frame(&mut ws, &ServerFrame::Ping { n: ping_n }).await {
                    break;
                }
            }
        }
    }
    // dropping `pending` drops the reply senders: requests in flight are answered "offline"
    meter
}

// ---- the hosted function's side: /internal/forward ----------------------------------------------------------------

fn rpc_error(request: &Value, code: i64, message: &str) -> Value {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// The error a person sees in Claude when their install is not connected.
pub const OFFLINE: &str = "your memr is offline: it is not connected to memr.io right now. Check that `memrd serve` is running on your machine and can reach the internet.";
pub const TIMEOUT: &str =
    "your memr did not answer in time. It is connected but busy or stuck; try again.";

/// Equal without stopping at the first difference, so the time taken does not tell how much of a guess was right.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// The header that names the account the hosted function already authenticated.
pub const ACCOUNT_HEADER: &str = "x-memr-account";

async fn forward_post(State(r): State<Arc<Relay>>, headers: HeaderMap, body: Bytes) -> Response {
    let secret = r.opts.internal_secret.as_deref().unwrap_or_default();
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    if secret.is_empty() || !same(given.as_bytes(), secret.as_bytes()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(account) = headers
        .get(ACCOUNT_HEADER)
        .and_then(|v| v.to_str().ok())
        .filter(|a| !a.is_empty())
    else {
        return (StatusCode::BAD_REQUEST, "no account named").into_response();
    };
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            axum::Json(rpc_error(&Value::Null, -32700, "parse error")),
        )
            .into_response();
    };
    // an account has at most one active install, so the account is enough to find it
    let Some(rec) = r.installs.active_for(account).await else {
        return axum::Json(rpc_error(
            &msg,
            -32001,
            "this account has no active self-hosted install",
        ))
        .into_response();
    };
    if rec.revoked || !rec.tunnel {
        return (StatusCode::FORBIDDEN, "this install may not use the tunnel").into_response();
    }
    match r.forward(&rec.id, msg.clone()).await {
        Ok(Value::Null) => StatusCode::ACCEPTED.into_response(), // a notification
        Ok(answer) => axum::Json(answer).into_response(),
        Err(ForwardError::Offline) => axum::Json(rpc_error(&msg, -32001, OFFLINE)).into_response(),
        Err(ForwardError::Timeout) => axum::Json(rpc_error(&msg, -32002, TIMEOUT)).into_response(),
    }
}

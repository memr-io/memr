//! What the service writes to its log about each call, to find out why one failed or was slow.
//!
//! Every MCP call that reaches the database gets a short request id and one line when it ends:
//!
//! ```text
//! mcp req=3f9a1c2e tool=search ms=84 ok
//! mcp req=77b0d1aa tool=update ms=31 refused="not found"
//! mcp req=0c4e9b12 tool=search ms=6120 ok SLOW phases=db_acquire:5890,resolve:4,embed:180,handle:226 pool=size:4,in_use:4,idle:0,waiting:2
//! ```
//!
//! A call that was slow (over `MEMR_SLOW_MS`, default 2000), failed, or was abandoned by its client before it ended also
//! gets its phases (milliseconds in each: waiting for a database connection, resolving the namespace, embedding a search
//! query, the tool itself, the usage log) and the connection pool's state. A database error inside a call is logged by the
//! data layer with the same `req=`. `/api` requests (the app) are logged the same way, but only when slow or failed.
//!
//! `MEMR_LOG` picks how much: `error` (failures and abandoned calls), `warn` (also slow calls), `info` (the default: also a
//! line per MCP call) or `debug` (also every `/api` request, and phases on every line). Lines never carry what an entry
//! says: no titles, details, queries or arguments, only tool names, timings, ids the service made up and refusal kinds.

use crate::Db;
use axum::extract::{MatchedPath, Request};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::Value;
use std::fmt::Write as _;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(crate) enum Level {
    Error,
    Warn,
    Info,
    Debug,
}

fn parse_level(s: &str) -> Level {
    match s.trim().to_ascii_lowercase().as_str() {
        "error" => Level::Error,
        "warn" | "warning" => Level::Warn,
        "debug" | "trace" => Level::Debug,
        _ => Level::Info,
    }
}

pub(crate) fn level() -> Level {
    static L: std::sync::OnceLock<Level> = std::sync::OnceLock::new();
    *L.get_or_init(|| parse_level(&std::env::var("MEMR_LOG").unwrap_or_default()))
}

/// A call that takes longer than this is logged as slow, with its phases.
pub(crate) fn slow_after() -> Duration {
    static S: std::sync::OnceLock<Duration> = std::sync::OnceLock::new();
    *S.get_or_init(|| {
        let ms = std::env::var("MEMR_SLOW_MS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(2000);
        Duration::from_millis(ms.max(1))
    })
}

/// How a call ended.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Ok,
    /// The call was answered with a refusal the caller should read (not found, a rule, bad arguments): its kind only.
    Refused(String),
    /// Something went wrong on our side (the database, a bug): the message.
    Error(String),
}

/// One call being traced.
pub(crate) struct Call {
    id: String,
    /// `mcp` or `api`.
    kind: &'static str,
    /// What was called: `tool=search`, `method=tools/list`, `GET /api/entries/{id}`.
    what: String,
    started: Instant,
    phases: Mutex<Vec<(&'static str, Duration)>>,
    finished: AtomicBool,
}

tokio::task_local! {
    static CURRENT: Arc<Call>;
}

/// A short id for one request.
pub(crate) fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..8].to_string()
}

impl Call {
    pub(crate) fn new(kind: &'static str, what: String) -> Arc<Self> {
        Arc::new(Self {
            id: new_id(),
            kind,
            what,
            started: Instant::now(),
            phases: Mutex::new(Vec::new()),
            finished: AtomicBool::new(false),
        })
    }

    /// What an MCP message is, for the log: the tool a `tools/call` names, otherwise the method.
    pub(crate) fn for_mcp(req: &Value, session: Option<&str>) -> Arc<Self> {
        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let mut what = if method == "tools/call" {
            let name = req
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            format!("tool={}", safe_word(name))
        } else {
            format!("method={}", safe_word(method))
        };
        if let Some(s) = session {
            let _ = write!(
                what,
                " session={}",
                safe_word(&s.chars().take(8).collect::<String>())
            );
        }
        Self::new("mcp", what)
    }

    /// Log how it ended (once).
    pub(crate) fn finish(&self, outcome: &Outcome, db: &Db) {
        if self.finished.swap(true, Ordering::Relaxed) {
            return;
        }
        let elapsed = self.started.elapsed();
        let slow = elapsed >= slow_after();
        let lvl = match outcome {
            Outcome::Error(_) => Level::Error,
            _ if slow => Level::Warn,
            _ if self.kind == "mcp" => Level::Info,
            _ => Level::Debug,
        };
        if lvl > level() {
            return;
        }
        let detail = slow || matches!(outcome, Outcome::Error(_)) || level() >= Level::Debug;
        eprintln!(
            "{}",
            self.line(elapsed, outcome, slow, detail.then(|| db.stats()))
        );
    }

    fn line(
        &self,
        elapsed: Duration,
        outcome: &Outcome,
        slow: bool,
        pool: Option<PoolStats>,
    ) -> String {
        let mut s = format!(
            "{} req={} {} ms={}",
            self.kind,
            self.id,
            self.what,
            elapsed.as_millis()
        );
        match outcome {
            Outcome::Ok => s.push_str(" ok"),
            Outcome::Refused(k) => {
                let _ = write!(s, " refused={k:?}");
            }
            Outcome::Error(e) => {
                let _ = write!(s, " error={e:?}");
            }
        }
        if slow {
            s.push_str(" SLOW");
        }
        if let Some(p) = pool {
            let _ = write!(s, " phases={} pool={p}", self.phases());
        }
        s
    }

    fn phases(&self) -> String {
        let p = self.phases.lock().unwrap();
        if p.is_empty() {
            return "none".into();
        }
        p.iter()
            .map(|(n, d)| format!("{n}:{}", d.as_millis()))
            .collect::<Vec<_>>()
            .join(",")
    }
}

/// Keeps a call's log line coming even when its client gives up and the call is dropped half-way.
pub(crate) struct Watch<'a> {
    pub call: Arc<Call>,
    pub db: &'a Db,
}

impl Drop for Watch<'_> {
    fn drop(&mut self) {
        // finish() already ran on the normal path; here only an abandoned call is left to report
        if !self.call.finished.load(Ordering::Relaxed) {
            // an assistant's call given up is worth a line; a browser leaving a page mid-request is not (unless slow)
            let outcome = if self.call.kind == "mcp" {
                Outcome::Error("cancelled: the client went away before the answer".into())
            } else {
                Outcome::Refused("cancelled".into())
            };
            self.call.finish(&outcome, self.db);
        }
    }
}

/// Run `f` as `call`: phases recorded inside it are the call's, and the data layer's log lines carry its id.
pub(crate) async fn run<F: Future>(call: Arc<Call>, f: F) -> F::Output {
    let id = call.id.clone();
    CURRENT.scope(call, memr_pg::trace::scope(id, f)).await
}

/// Count `d` as time spent in `name` by the call running now (nothing outside a call).
pub(crate) fn phase(name: &'static str, d: Duration) {
    let _ = CURRENT.try_with(|c| c.phases.lock().unwrap().push((name, d)));
}

/// Run `f`, counting its time as `name`.
pub(crate) async fn timed<F: Future>(name: &'static str, f: F) -> F::Output {
    let t = Instant::now();
    let out = f.await;
    phase(name, t.elapsed());
    out
}

/// The request id of the call running now, for a log line written elsewhere.
pub(crate) fn tag() -> String {
    memr_pg::trace::tag()
}

/// How an MCP answer ended. The text of a refusal is what the assistant reads and may quote what it was given, so only
/// its kind is kept: the words before the first `:` ("not found", "Not saved"), or a short message that has none.
pub(crate) fn mcp_outcome(answer: &Value) -> Outcome {
    if let Some(e) = answer.get("error") {
        let msg = e["message"].as_str().unwrap_or("");
        return if e["code"].as_i64() == Some(-32000) {
            Outcome::Error(msg.to_string())
        } else {
            Outcome::Refused(refusal_kind(msg))
        };
    }
    if answer.pointer("/result/isError") == Some(&Value::Bool(true)) {
        let text = answer
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("");
        if text == "internal error" || text.starts_with("the database") {
            return Outcome::Error(text.to_string());
        }
        return Outcome::Refused(refusal_kind(text));
    }
    Outcome::Ok
}

fn refusal_kind(text: &str) -> String {
    let kind = match text.split_once(':') {
        Some((head, _)) => head.trim(),
        None if text.chars().count() <= 60 => text.trim(),
        None => "refused",
    };
    if kind.chars().count() > 60 {
        return "refused".into();
    }
    // tool names in "Tool x not found" are the caller's words: keep the shape only
    if kind.starts_with("Tool ") && kind.ends_with(" not found") {
        return "unknown tool".into();
    }
    kind.to_string()
}

/// A word from the request (a tool or method name) as the log may show it: letters, digits, `_`, `-`, `/` and `.` only.
fn safe_word(s: &str) -> String {
    let w: String = s
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/' | '.'))
        .take(64)
        .collect();
    if w.is_empty() { "-".into() } else { w }
}

/// The pool's state when a line is written.
#[derive(Clone, Copy, Debug)]
pub struct PoolStats {
    pub size: usize,
    pub in_use: usize,
    pub idle: usize,
    pub waiting: usize,
}

impl std::fmt::Display for PoolStats {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "size:{},in_use:{},idle:{},waiting:{}",
            self.size, self.in_use, self.idle, self.waiting
        )
    }
}

/// Middleware for the app's requests: a request id for the data layer's lines, and a line when slow or failed.
pub(crate) async fn api_log(
    axum::extract::State(s): axum::extract::State<crate::State>,
    req: Request,
    next: Next,
) -> Response {
    // the route's pattern (`/api/entries/{id}`), never the path itself: a path can carry an entry's id
    let Some(route) = req
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str().to_string())
    else {
        return next.run(req).await;
    };
    if !route.starts_with("/api") {
        return next.run(req).await;
    }
    let call = Call::new("api", format!("{} {route}", req.method()));
    let watch = Watch {
        call: call.clone(),
        db: &s.db,
    };
    let res = run(call.clone(), next.run(req)).await;
    let status = res.status();
    let outcome = if status.is_server_error() {
        Outcome::Error(format!("status {}", status.as_u16()))
    } else if status.is_client_error() {
        Outcome::Refused(format!("status {}", status.as_u16()))
    } else {
        Outcome::Ok
    };
    call.finish(&outcome, watch.db);
    res
}

#[cfg(test)]
mod tests;

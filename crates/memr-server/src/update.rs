//! Upgrades of a self-hosted install: finding out that a newer release exists, and (optionally) asking for it to be installed.
//!
//! **Looking.** [`Updates::spawn`] starts a background task that asks the public image registry (ghcr.io) which version tags
//! `memr-io/memrd` has, on start and then about every twelve hours. It sends an anonymous registry token request and a tag
//! list request, nothing about the install (no identifier, no version, no data); the registry sees an address, as for any
//! download. The newest release is kept in memory and shown in the app without a click. A button checks again at once.
//!
//! **Installing.** This service never replaces itself and never touches the container runtime. It writes one file, `request`
//! (a version number), into a small directory it shares with an optional *updater* container (`updater/`, the only thing with
//! access to the Docker socket). The updater checks the signature on the image, backs the database up, switches the service
//! to the new image and rolls back when the new one does not come up healthy; it writes `status.json` (a heartbeat and the
//! last result) back into the same directory. With no updater running, the app says so and shows the commands to run by hand.
//!
//! The one setting, "upgrade automatically" (off by default), lives in `updates.json` in the home directory.
//!
//! Routes (all need a sign-in, and answer 404 when this deployment has no [`Updates`], e.g. hosted):
//! `GET /api/updates`, `POST /api/updates/check`, `PUT /api/updates/settings {"auto": bool}`, `POST /api/updates/upgrade`.

use crate::State;
use crate::api::ApiErr;
use axum::Json;
use axum::Router;
use axum::extract::State as St;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const REGISTRY: &str = "https://ghcr.io";
const IMAGE: &str = "memr-io/memrd";
/// Tags asked for at a time, and how many pages are read before giving up on a list that never ends.
const PAGE: usize = 100;
const MAX_PAGES: usize = 100;
/// Between two looks, plus up to an hour more (so installs do not all ask at the same minute).
const EVERY: u64 = 12 * 3600;
const JITTER: u64 = 3600;
/// After a failed look (offline, registry down) try again sooner.
const RETRY: u64 = 3600;
/// The updater writes its heartbeat every few seconds; this long without one and it is not running.
const HEARTBEAT_FRESH: u64 = 120;
/// An upgrade (pull, backup, start, wait for health) can take a while; its status is believed this long.
const UPGRADE_FRESH: u64 = 30 * 60;

pub(crate) fn routes() -> Router<State> {
    Router::new()
        .route("/api/updates", get(status))
        .route("/api/updates/check", post(check))
        .route("/api/updates/settings", put(settings))
        .route("/api/updates/upgrade", post(upgrade))
}

/// `1.2.3` as numbers; anything else (`latest`, `dev`, `1.2.3-rc1`) is not a release.
fn release(tag: &str) -> Option<(u64, u64, u64)> {
    let mut p = tag.split('.');
    let v = (
        p.next()?.parse().ok()?,
        p.next()?.parse().ok()?,
        p.next()?.parse().ok()?,
    );
    p.next().is_none().then_some(v)
}

/// The newest release among a registry's tags.
pub(crate) fn newest(tags: &[String]) -> Option<String> {
    tags.iter()
        .filter_map(|t| release(t).map(|v| (v, t)))
        .max()
        .map(|(_, t)| t.clone())
}

pub(crate) fn is_newer(latest: &str, current: &str) -> bool {
    matches!((release(latest), release(current)), (Some(l), Some(c)) if l > c)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// A bit of spread, 0..JITTER, from the clock's nanoseconds (it needs no secrecy).
fn jitter() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::from(d.subsec_nanos()) % JITTER)
}

/// What the updater container last reported (`status.json` in the shared directory).
#[derive(Debug, Clone, Deserialize, Default, PartialEq)]
pub(crate) struct UpdaterStatus {
    /// Unix seconds of the last heartbeat.
    #[serde(default)]
    pub ts: u64,
    /// What it is doing now: `idle` or `upgrading`.
    #[serde(default)]
    pub state: String,
    /// The version this updater is (empty or `unknown`: a build without one).
    #[serde(default)]
    pub updater: String,
    /// The version the database container runs (empty: not known).
    #[serde(default)]
    pub db: String,
    /// Why it cannot work (`unavailable`): no Docker socket, no compose file.
    #[serde(default)]
    pub problem: Option<String>,
    /// Settings this release's compose file has and the install's own does not, comma separated (empty: none, or not known).
    /// An upgrade never changes that file.
    #[serde(default)]
    pub compose_missing: String,
    /// How the last upgrade it ran ended: `done`, `failed` (nothing changed) or `rolled_back`.
    #[serde(default)]
    pub last: Option<LastUpgrade>,
}

#[derive(Debug, Clone, Deserialize, Default, PartialEq)]
pub(crate) struct LastUpgrade {
    #[serde(default)]
    pub result: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub at: u64,
}

impl UpdaterStatus {
    /// Heartbeating, and not in the middle of an upgrade.
    fn ready(&self, now: u64) -> bool {
        self.state == "idle" && now.saturating_sub(self.ts) <= HEARTBEAT_FRESH
    }
    fn busy(&self, now: u64) -> bool {
        self.state == "upgrading" && now.saturating_sub(self.ts) <= UPGRADE_FRESH
    }
    /// The database image or the updater itself runs a version other than `current` (a release is the service, the database
    /// image and the updater, all the same version). Unknown versions are not "behind".
    fn behind(&self, current: &str) -> bool {
        let differs = |v: &str| !v.is_empty() && v != "unknown" && v != current;
        differs(&self.updater) || differs(&self.db)
    }
    /// The last upgrade to `version` did not work.
    fn failed(&self, version: &str) -> bool {
        self.last.as_ref().is_some_and(|l| {
            l.version == version && matches!(l.result.as_str(), "failed" | "rolled_back")
        })
    }
}

#[derive(Default)]
struct Inner {
    latest: Option<String>,
    checked_at: Option<u64>,
    error: Option<String>,
    /// Unix seconds; the background task looks when it is reached.
    next_check: u64,
}

/// The update state of one self-hosted install.
pub struct Updates {
    home: PathBuf,
    handoff: Option<PathBuf>,
    registry: String,
    current: String,
    inner: Mutex<Inner>,
}

impl Updates {
    /// `home`: where `updates.json` (the setting) lives. `handoff`: the directory shared with the updater (it may not exist:
    /// then there is no updater). `current`: this build's version.
    pub fn new(home: &Path, handoff: Option<&Path>, current: &str) -> Self {
        Self::with_registry(home, handoff, current, REGISTRY)
    }

    pub fn with_registry(
        home: &Path,
        handoff: Option<&Path>,
        current: &str,
        registry: &str,
    ) -> Self {
        Self {
            home: home.to_path_buf(),
            handoff: handoff.map(Path::to_path_buf),
            registry: registry.trim_end_matches('/').to_string(),
            current: current.to_string(),
            inner: Mutex::new(Inner::default()),
        }
    }

    /// Look on start, then about every twelve hours; and ask the updater for an upgrade when "upgrade automatically" is on.
    pub fn spawn(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            // a short pause so a restart loop does not hammer the registry, and the service is up first
            me.inner.lock().unwrap().next_check = now() + 20 + jitter() % 60;
            loop {
                me.tick(now()).await;
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        });
    }

    /// One turn of the background task, with the clock given (for tests).
    pub(crate) async fn tick(&self, at: u64) {
        let due = at >= self.inner.lock().unwrap().next_check;
        if due {
            let _ = self.look(at).await;
        }
        let _ = self.auto_upgrade(at);
    }

    /// Ask the registry, and remember the answer (or why there is none).
    pub(crate) async fn look(&self, at: u64) -> Result<(), String> {
        let registry = self.registry.clone();
        let got = tokio::task::spawn_blocking(move || fetch_tags(&registry))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        let mut i = self.inner.lock().unwrap();
        match got {
            Ok(tags) => {
                i.latest = newest(&tags);
                i.checked_at = Some(at);
                i.error = None;
                i.next_check = at + EVERY + jitter();
                Ok(())
            }
            Err(e) => {
                i.error = Some(format!("Couldn't reach the registry: {e}"));
                i.next_check = at + RETRY;
                Err(e)
            }
        }
    }

    pub fn auto(&self) -> bool {
        std::fs::read_to_string(self.home.join("updates.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["auto"].as_bool())
            .unwrap_or(false)
    }

    pub fn set_auto(&self, on: bool) -> Result<(), String> {
        write_atomic(
            &self.home.join("updates.json"),
            json!({"auto": on}).to_string().as_bytes(),
        )
        .map_err(|e| format!("could not save the setting: {e}"))
    }

    fn updater(&self) -> Option<UpdaterStatus> {
        let t = std::fs::read_to_string(self.handoff.as_ref()?.join("status.json")).ok()?;
        serde_json::from_str(&t).ok()
    }

    fn pending(&self) -> bool {
        self.handoff
            .as_ref()
            .is_some_and(|d| d.join("request").exists())
    }

    fn newer(&self) -> Option<String> {
        let i = self.inner.lock().unwrap();
        i.latest.clone().filter(|l| is_newer(l, &self.current))
    }

    /// The version to ask the updater for: the newest release when there is one, else this build's own version when the
    /// database image or the updater is behind it (the updater brings them along; it needs the service to be current).
    fn wanted(&self) -> Option<String> {
        self.newer().or_else(|| {
            self.updater()
                .filter(|s| s.behind(&self.current))
                .map(|_| self.current.clone())
        })
    }

    /// Hand the updater a request for `version`.
    fn request(&self, version: &str) -> Result<(), String> {
        if release(version).is_none() {
            return Err("not a release version".into());
        }
        let dir = self.handoff.as_ref().ok_or("this install has no updater")?;
        write_atomic(&dir.join("request"), format!("{version}\n").as_bytes())
            .map_err(|e| format!("could not reach the updater: {e}"))
    }

    /// With "upgrade automatically" on, ask for the newest release once: not while an upgrade runs or is already asked
    /// for, not when the updater is not there, and not again for a version whose upgrade just failed (a person can press
    /// the button to try again). Returns the version asked for.
    pub(crate) fn auto_upgrade(&self, at: u64) -> Option<String> {
        if !self.auto() {
            return None;
        }
        let version = self.wanted()?;
        let st = self.updater()?;
        if !st.ready(at) || self.pending() || st.failed(&version) {
            return None;
        }
        self.request(&version).ok()?;
        Some(version)
    }

    /// What the app shows.
    pub(crate) fn view(&self, at: u64) -> Value {
        let i = self.inner.lock().unwrap();
        let latest = i.latest.clone();
        let update = latest
            .as_deref()
            .is_some_and(|l| is_newer(l, &self.current));
        let st = self.updater();
        let configured = self.handoff.as_ref().is_some_and(|d| d.is_dir());
        let available = st.as_ref().is_some_and(|s| s.ready(at) || s.busy(at));
        let busy = self.pending() || st.as_ref().is_some_and(|s| s.busy(at));
        json!({
            "current": self.current,
            "latest": latest,
            "update_available": update,
            // the database image or the updater runs an older version than this service: "Upgrade now" brings them along
            "stack_behind": st.as_ref().is_some_and(|s| s.behind(&self.current)),
            "versions": {
                "service": self.current,
                "updater": st.as_ref().map(|s| s.updater.clone()).filter(|v| !v.is_empty()),
                "database": st.as_ref().map(|s| s.db.clone()).filter(|v| !v.is_empty()),
            },
            "checked_at": i.checked_at,
            "check_error": i.error,
            "auto": self.auto(),
            "upgrader": {
                // a directory is shared with an updater service (the published compose file, with its `updater` service)
                "configured": configured,
                // and it is running: it heartbeats
                "available": available,
                "busy": busy,
                "problem": st.as_ref().and_then(|s| s.problem.clone()),
                "compose_missing": st.as_ref().map(|s| s.compose_missing.clone()).filter(|m| !m.is_empty()),
                "last": st.as_ref().and_then(|s| s.last.as_ref()).map(|l| json!({
                    "result": l.result, "version": l.version, "message": l.message, "at": l.at,
                })),
            },
        })
    }
}

/// Write beside, then rename over: whoever reads (the updater, or this service later) never sees half a file.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .tls_config(memr_tls::ureq_tls())
        .build()
        .into()
}

fn fetch_tags(registry: &str) -> Result<Vec<String>, String> {
    let agent = agent();
    // ghcr.io hands out an anonymous token for a public image; a plain mirror may have no such endpoint and need none
    let token = agent
        .get(&format!("{registry}/token?scope=repository:{IMAGE}:pull"))
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
        .and_then(|t| t["token"].as_str().map(String::from));
    // The registry answers a page at a time, oldest tags first, so the newest release is on the last page.
    let mut tags = Vec::new();
    let mut page = format!("/v2/{IMAGE}/tags/list?n={PAGE}");
    for _ in 0..MAX_PAGES {
        let mut req = agent.get(&format!("{registry}{page}"));
        if let Some(t) = &token {
            req = req.header("Authorization", &format!("Bearer {t}"));
        }
        let mut res = req.call().map_err(|e| e.to_string())?;
        let next = res
            .headers()
            .get("link")
            .and_then(|v| v.to_str().ok())
            .and_then(|l| next_page(l, registry));
        let list: Value = res.body_mut().read_json().map_err(|e| e.to_string())?;
        if let Some(a) = list["tags"].as_array() {
            tags.extend(a.iter().filter_map(|t| t.as_str().map(String::from)));
        }
        match next {
            Some(n) if n != page => page = n,
            _ => return Ok(tags),
        }
    }
    Err("its list of versions did not end".into())
}

/// The path of the next page in a `Link` header (`</v2/...?last=x&n=100>; rel="next"`). Only this image's tag list on the
/// same registry is followed, so the token goes nowhere else.
fn next_page(link: &str, registry: &str) -> Option<String> {
    let (url, rest) = link.trim().strip_prefix('<')?.split_once('>')?;
    if !rest.replace('"', "").contains("rel=next") {
        return None;
    }
    let path = url.strip_prefix(registry).unwrap_or(url);
    path.starts_with(&format!("/v2/{IMAGE}/tags/list?"))
        .then(|| path.to_string())
}

/// Signed in, and this deployment keeps update state.
async fn guard(s: &State, h: &HeaderMap) -> Result<Arc<Updates>, ApiErr> {
    s.svc.auth.authenticate(h).await.map_err(ApiErr::from)?;
    s.web
        .updates
        .clone()
        .ok_or_else(|| ApiErr::one(StatusCode::NOT_FOUND, "this deployment has no upgrades"))
}

async fn status(St(s): St<State>, h: HeaderMap) -> Result<Json<Value>, ApiErr> {
    Ok(Json(guard(&s, &h).await?.view(now())))
}

/// The "Check now" button.
async fn check(St(s): St<State>, h: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let u = guard(&s, &h).await?;
    u.look(now()).await.map_err(|e| {
        ApiErr::one(
            StatusCode::BAD_GATEWAY,
            format!("Couldn't reach the registry: {e}"),
        )
    })?;
    u.auto_upgrade(now());
    Ok(Json(u.view(now())))
}

async fn settings(
    St(s): St<State>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiErr> {
    let u = guard(&s, &h).await?;
    let on = body["auto"]
        .as_bool()
        .ok_or_else(|| ApiErr::one(StatusCode::BAD_REQUEST, "say {\"auto\": true} or false"))?;
    u.set_auto(on)
        .map_err(|e| ApiErr::one(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if on {
        u.auto_upgrade(now()); // one that is already waiting goes now
    }
    Ok(Json(u.view(now())))
}

/// The "Upgrade now" button: asks the updater for the newest release.
async fn upgrade(St(s): St<State>, h: HeaderMap) -> Result<(StatusCode, Json<Value>), ApiErr> {
    let u = guard(&s, &h).await?;
    let version = u.wanted().ok_or_else(|| {
        ApiErr::one(
            StatusCode::CONFLICT,
            "There is no newer version, and the database image and the updater are up to date.",
        )
    })?;
    let at = now();
    let st = u.updater();
    if !st.as_ref().is_some_and(|s| s.ready(at)) {
        let why = if st.as_ref().is_some_and(|s| s.busy(at)) || u.pending() {
            "An upgrade is already under way."
        } else {
            "No updater is running, so this service cannot upgrade itself. Use the commands shown instead."
        };
        return Err(ApiErr::one(StatusCode::CONFLICT, why));
    }
    if u.pending() {
        return Err(ApiErr::one(
            StatusCode::CONFLICT,
            "An upgrade is already under way.",
        ));
    }
    u.request(&version)
        .map_err(|e| ApiErr::one(StatusCode::BAD_GATEWAY, e))?;
    Ok((StatusCode::ACCEPTED, Json(u.view(at))))
}

#[cfg(test)]
mod tests;

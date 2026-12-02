//! Activation: tie this install to a memr.io account with a signed, short-lived license.
//!
//! `memrd activate` asks memr.io for a code, the person approves it in a browser on any device, and the install
//! receives a license naming its own public key. The license is verified offline against the issuer keys compiled into
//! this binary, and renewed in the background. A license past its grace makes the install read-only; an install that
//! was never activated works fully (activation is only needed for the tunnel).

use anyhow::{Context, Result, anyhow, bail};
use ed25519_dalek::{SigningKey, VerifyingKey};
use memr_proto::activation::{
    DEACTIVATE_PATH, POLL_PATH, PollRequest, PollResponse, RENEW_PATH, RenewResponse, START_PATH,
    SignedRequest, StartRequest, StartResponse, sign_request,
};
use memr_proto::license::{self, Claims, LicenseError, State};
use memr_server::{Entitlement, Entitlements, Principal};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The default place activation talks to; `MEMR_ACTIVATION_URL` overrides it (tests, staging).
pub const DEFAULT_URL: &str = "https://memr.io";

/// The keys memr.io signs licenses with: `(key id, public key base64url)`. A list so a key can be rotated: a release ships
/// the new key, then memr.io starts signing with it, then the old one is dropped from a later release.
/// The private halves are Supabase secrets of memr.io's installs function, never in any repository.
pub const ISSUER_KEYS: &[(&str, &str)] =
    &[("2026-12-02", "ada-O5BUpHTIrcemrfUeEdo8ovUXtNb6X0Z7cwTtZbo")];

/// Renew when less than this much of the license is left, so a week-long license is refreshed on day 4.
const RENEW_WITHIN_SECS: i64 = 3 * 24 * 3600;
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const LICENSE_FILE: &str = "license";

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The accepted issuer keys: the compiled-in ones, plus `MEMR_ISSUER_KEY` (a public key, for testing against a stub
/// issuer). The license is not copy protection (see memr-proto), so an override changes nothing the relay trusts.
pub fn issuer_keys() -> Vec<VerifyingKey> {
    let mut v: Vec<VerifyingKey> = ISSUER_KEYS
        .iter()
        .filter_map(|(_, k)| license::decode_key(k))
        .collect();
    if let Some(k) = std::env::var("MEMR_ISSUER_KEY")
        .ok()
        .and_then(|k| license::decode_key(k.trim()))
    {
        v.push(k);
    }
    v
}

/// `verify_for` against each accepted issuer key.
pub fn verify_any(
    token: &str,
    issuers: &[VerifyingKey],
    install: &VerifyingKey,
) -> Result<Claims, LicenseError> {
    let mut last = LicenseError::Signature;
    for k in issuers {
        match license::verify_for(token, k, install) {
            Ok(c) => return Ok(c),
            Err(e) => last = e,
        }
    }
    Err(last)
}

fn license_path(dir: &Path) -> PathBuf {
    dir.join(LICENSE_FILE)
}

/// Write beside, then rename over, mode 0600: a reader never sees half a file.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    crate::local::write_private(&tmp, bytes)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// The saved license's claims, if there is one that verifies for this install. `Ok(None)`: not activated.
pub fn current(
    dir: &Path,
    issuers: &[VerifyingKey],
    install: &VerifyingKey,
) -> Result<Option<Claims>> {
    let token = match std::fs::read_to_string(license_path(dir)) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e).context("reading the license"),
    };
    verify_any(token.trim(), issuers, install)
        .map(Some)
        .map_err(|e| anyhow!("the saved license is not valid for this install ({e})"))
}

/// What the license lets this install do now. Not activated: the free local plan. Activated: the license's plan, and
/// writes until the license is past its grace. An unreadable or foreign license is treated as not activated for writes
/// (nothing is locked because of a bad file), and `status` says what is wrong.
pub fn entitlement_for(claims: Option<&Claims>, now: i64) -> Entitlement {
    match claims {
        None => Entitlement {
            plan: "personal".into(),
            writes: true,
        },
        Some(c) => Entitlement {
            plan: c.plan.clone(),
            writes: c.allows_writes(now),
        },
    }
}

/// Reads the license from the home directory on each question (a small file), so `memrd activate` and renewals take
/// effect on a running service with no restart.
pub struct Licensed {
    pub dir: PathBuf,
    pub issuers: Vec<VerifyingKey>,
    pub install: Option<VerifyingKey>,
}

#[async_trait::async_trait]
impl Entitlements for Licensed {
    async fn entitlement(&self, _: &Principal) -> Entitlement {
        let claims = self
            .install
            .as_ref()
            .and_then(|k| current(&self.dir, &self.issuers, k).ok().flatten());
        entitlement_for(claims.as_ref(), now())
    }
}

/// A one-line description of the license for `memrd status`.
pub fn describe(claims: &Claims, now: i64) -> String {
    let left = claims.exp - now;
    let days = |s: i64| s.abs() / 86_400;
    match claims.state(now) {
        State::Valid => format!(
            "active, plan {}, renews in {} days{}",
            claims.plan,
            (left - RENEW_WITHIN_SECS).max(0) / 86_400,
            if claims.tunnel { ", tunnel on" } else { "" }
        ),
        State::Grace => format!(
            "expired {} days ago but still working (grace); connect to memr.io to renew",
            days(left)
        ),
        State::ReadOnly => format!(
            "expired {} days ago: read-only until renewed (nothing is hidden or deleted)",
            days(left)
        ),
    }
}

// ---- talking to memr.io -------------------------------------------------------------------------------------------

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .http_status_as_error(false)
        .build()
        .into()
}

fn post<B: serde::Serialize, R: serde::de::DeserializeOwned>(
    base: &str,
    path: &str,
    body: &B,
) -> Result<R> {
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut resp = agent()
        .post(&url)
        .send_json(body)
        .map_err(|e| anyhow!("could not reach {url}: {e}"))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let text = resp.body_mut().read_to_string().unwrap_or_default();
        let msg = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v["error"].as_str().map(str::to_string))
            .unwrap_or(text);
        bail!("memr.io answered {status}: {}", msg.trim());
    }
    resp.body_mut()
        .read_json::<R>()
        .map_err(|e| anyhow!("unexpected answer from {url}: {e}"))
}

pub fn host_label() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .filter(|h| !h.is_empty())
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|h| h.trim().to_string())
        })
        .unwrap_or_else(|| "memr install".into())
}

/// Start activation: what to show the person.
pub fn start(base: &str, key: &SigningKey) -> Result<StartResponse> {
    post(
        base,
        START_PATH,
        &StartRequest {
            key: license::encode_key(&key.verifying_key()),
            label: host_label(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
    )
}

/// One poll. Approved: the license is verified against this install and the issuer keys, and saved.
pub fn poll(
    base: &str,
    dir: &Path,
    key: &SigningKey,
    issuers: &[VerifyingKey],
    device_code: &str,
) -> Result<PollResponse> {
    let r: PollResponse = post(
        base,
        POLL_PATH,
        &PollRequest {
            device_code: device_code.into(),
            key: license::encode_key(&key.verifying_key()),
        },
    )?;
    if let PollResponse::Approved { license: token } = &r {
        accept(dir, issuers, &key.verifying_key(), token)?;
    }
    Ok(r)
}

/// Verify a license and, if it is for this install and signed by memr.io, save it.
pub fn accept(
    dir: &Path,
    issuers: &[VerifyingKey],
    install: &VerifyingKey,
    token: &str,
) -> Result<Claims> {
    if issuers.is_empty() {
        bail!("this build has no memr.io issuer key, so it cannot check a license");
    }
    let claims = verify_any(token, issuers, install)
        .map_err(|e| anyhow!("memr.io sent a license this install cannot accept ({e})"))?;
    write_atomic(&license_path(dir), token.as_bytes())?;
    Ok(claims)
}

/// The whole `memrd activate`: show the code, wait for approval, save the license.
pub async fn activate(
    base: &str,
    dir: &Path,
    key: &SigningKey,
    issuers: Vec<VerifyingKey>,
) -> Result<Claims> {
    if issuers.is_empty() {
        bail!("this build has no memr.io issuer key yet, so activation is not available");
    }
    let start = {
        let (base, key) = (base.to_string(), key.clone());
        tokio::task::spawn_blocking(move || self::start(&base, &key)).await??
    };
    println!(
        "To activate this install, open {} and confirm the code {}.",
        start.verification_url, start.user_code
    );
    println!(
        "Waiting for approval (the code works for {} minutes)...",
        start.expires_in / 60
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(start.expires_in as u64);
    loop {
        tokio::time::sleep(Duration::from_secs(start.interval.max(1) as u64)).await;
        if std::time::Instant::now() > deadline {
            bail!("the code expired; run `memrd activate` again");
        }
        let (b, d, k, i, c) = (
            base.to_string(),
            dir.to_path_buf(),
            key.clone(),
            issuers.clone(),
            start.device_code.clone(),
        );
        match tokio::task::spawn_blocking(move || poll(&b, &d, &k, &i, &c)).await?? {
            PollResponse::Pending => {}
            PollResponse::Denied => bail!("the request was denied at memr.io"),
            PollResponse::Expired => bail!("the code expired; run `memrd activate` again"),
            PollResponse::InstallLimit { message } => bail!("{message}"),
            PollResponse::Approved { .. } => {
                return current(dir, &issuers, &key.verifying_key())?
                    .context("the license was not saved");
            }
        }
    }
}

/// Ask memr.io for a fresh license. `Ok(true)`: renewed. `Ok(false)`: memr.io says this install was revoked (the saved
/// license is left to run out as usual).
pub fn renew(
    base: &str,
    dir: &Path,
    key: &SigningKey,
    issuers: &[VerifyingKey],
    claims: &Claims,
) -> Result<bool> {
    let req = sign_request("renew", &claims.install, now(), key);
    match post::<SignedRequest, RenewResponse>(base, RENEW_PATH, &req)? {
        RenewResponse::Renewed { license: token } => {
            accept(dir, issuers, &key.verifying_key(), &token)?;
            Ok(true)
        }
        RenewResponse::Revoked => Ok(false),
    }
}

/// Tell memr.io this install is gone (freeing the account's one install slot) and forget the license. If memr.io cannot
/// be reached the license is kept and the error says so: pass `local_only` to forget it anyway.
pub fn deactivate(
    base: &str,
    dir: &Path,
    key: &SigningKey,
    issuers: &[VerifyingKey],
    local_only: bool,
) -> Result<()> {
    let claims =
        current(dir, issuers, &key.verifying_key())?.context("this install is not activated")?;
    if !local_only {
        let req = sign_request("deactivate", &claims.install, now(), key);
        post::<SignedRequest, serde_json::Value>(base, DEACTIVATE_PATH, &req)?;
    }
    std::fs::remove_file(license_path(dir))?;
    Ok(())
}

/// Background renewal, for `serve`: look every few hours and renew when the license is within three days of expiring
/// (or past it). Failures are logged and retried; they never stop the service.
pub fn spawn_renewal(base: String, dir: PathBuf, key: SigningKey, issuers: Vec<VerifyingKey>) {
    tokio::spawn(async move {
        loop {
            let (b, d, k, i) = (base.clone(), dir.clone(), key.clone(), issuers.clone());
            let r = tokio::task::spawn_blocking(move || renew_if_due(&b, &d, &k, &i, now())).await;
            match r {
                Ok(Ok(Some(true))) => eprintln!("memrd: license renewed"),
                Ok(Ok(Some(false))) => eprintln!("memrd: memr.io says this install was revoked"),
                Ok(Ok(None)) => {}
                Ok(Err(e)) => eprintln!("memrd: license renewal failed, will retry: {e:#}"),
                Err(e) => eprintln!("memrd: license renewal task failed: {e}"),
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

/// `None`: nothing to do (not activated, or not due).
pub fn renew_if_due(
    base: &str,
    dir: &Path,
    key: &SigningKey,
    issuers: &[VerifyingKey],
    now: i64,
) -> Result<Option<bool>> {
    let Some(claims) = current(dir, issuers, &key.verifying_key())? else {
        return Ok(None);
    };
    if claims.exp - now > RENEW_WITHIN_SECS {
        return Ok(None);
    }
    renew(base, dir, key, issuers, &claims).map(Some)
}

// ---- the same thing from Settings → memr.io ----------------------------------------------------------------------

#[derive(Default)]
struct Flow {
    /// A code the person has been shown and may still approve.
    pending: Option<Pending>,
    /// Why the last attempt ended without a license (denied, expired, memr.io unreachable).
    error: Option<String>,
}

#[derive(Clone)]
struct Pending {
    user_code: String,
    url: String,
    expires: i64,
}

/// What Settings → memr.io talks to: the saved license, and a connecting flow that runs in the background while the
/// page shows the code and waits.
pub struct Manager {
    base: String,
    dir: PathBuf,
    key: SigningKey,
    issuers: Vec<VerifyingKey>,
    flow: std::sync::Arc<tokio::sync::Mutex<Flow>>,
}

impl Manager {
    pub fn new(base: String, dir: PathBuf, key: SigningKey, issuers: Vec<VerifyingKey>) -> Self {
        Manager {
            base,
            dir,
            key,
            issuers,
            flow: Default::default(),
        }
    }

    fn view(&self, flow: &Flow, now: i64) -> serde_json::Value {
        use serde_json::json;
        let pending = flow
            .pending
            .as_ref()
            .filter(|p| p.expires > now)
            .map(|p| json!({"user_code": p.user_code, "url": p.url, "expires": p.expires}));
        let mut error = flow.error.clone();
        let (state, plan, tunnel, expires) =
            match current(&self.dir, &self.issuers, &self.key.verifying_key()) {
                Ok(None) => ("none", None, false, None),
                Ok(Some(c)) => (
                    match c.state(now) {
                        State::Valid => "active",
                        State::Grace => "grace",
                        State::ReadOnly => "read_only",
                    },
                    Some(c.plan.clone()),
                    c.tunnel,
                    Some(c.exp),
                ),
                Err(e) => {
                    error = Some(format!("{e:#}"));
                    ("invalid", None, false, None)
                }
            };
        json!({
            "available": !self.issuers.is_empty(),
            "state": state, "plan": plan, "tunnel": tunnel, "expires": expires,
            "pending": pending, "error": error,
        })
    }
}

#[async_trait::async_trait]
impl memr_server::Connection for Manager {
    async fn status(&self) -> serde_json::Value {
        let flow = self.flow.lock().await;
        self.view(&flow, now())
    }

    async fn start(&self) -> Result<serde_json::Value, String> {
        if self.issuers.is_empty() {
            return Err("this build has no memr.io issuer key, so it cannot be activated".into());
        }
        let mut flow = self.flow.lock().await;
        if flow.pending.as_ref().is_some_and(|p| p.expires > now()) {
            return Ok(self.view(&flow, now()));
        }
        flow.error = None;
        let (base, key) = (self.base.clone(), self.key.clone());
        let s = tokio::task::spawn_blocking(move || start(&base, &key))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("{e:#}"))?;
        flow.pending = Some(Pending {
            user_code: s.user_code.clone(),
            url: s.verification_url.clone(),
            expires: now() + s.expires_in as i64,
        });
        let view = self.view(&flow, now());
        drop(flow);
        // Wait for the approval in the background; Settings polls `status` meanwhile.
        let (base, dir, key, issuers, state) = (
            self.base.clone(),
            self.dir.clone(),
            self.key.clone(),
            self.issuers.clone(),
            self.flow.clone(),
        );
        tokio::spawn(async move {
            let deadline = std::time::Instant::now() + Duration::from_secs(s.expires_in as u64);
            let outcome: Option<String> = loop {
                tokio::time::sleep(Duration::from_secs(s.interval.max(1) as u64)).await;
                if std::time::Instant::now() > deadline {
                    break Some("The code expired. Connect again for a new one.".into());
                }
                let (b, d, k, i, c) = (
                    base.clone(),
                    dir.clone(),
                    key.clone(),
                    issuers.clone(),
                    s.device_code.clone(),
                );
                match tokio::task::spawn_blocking(move || poll(&b, &d, &k, &i, &c)).await {
                    Ok(Ok(PollResponse::Pending)) => {}
                    Ok(Ok(PollResponse::Approved { .. })) => break None,
                    Ok(Ok(PollResponse::Denied)) => {
                        break Some("The request was denied at memr.io.".into());
                    }
                    Ok(Ok(PollResponse::Expired)) => {
                        break Some("The code expired. Connect again for a new one.".into());
                    }
                    Ok(Ok(PollResponse::InstallLimit { message })) => break Some(message),
                    // a hiccup reaching memr.io: keep trying until the code runs out
                    Ok(Err(_)) | Err(_) => {}
                }
            };
            let mut f = state.lock().await;
            f.pending = None;
            f.error = outcome;
        });
        Ok(view)
    }

    async fn deactivate(&self, local_only: bool) -> Result<(), String> {
        let (base, dir, key, issuers) = (
            self.base.clone(),
            self.dir.clone(),
            self.key.clone(),
            self.issuers.clone(),
        );
        tokio::task::spawn_blocking(move || deactivate(&base, &dir, &key, &issuers, local_only))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| {
                if local_only {
                    format!("{e:#}")
                } else {
                    format!(
                        "{e:#}. If memr.io cannot be reached, you can forget the license here only."
                    )
                }
            })?;
        self.flow.lock().await.error = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use memr_proto::activation::verify_request;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn k(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }

    fn claims(install: &SigningKey, exp: i64) -> Claims {
        Claims {
            sub: "acct".into(),
            install: "inst-1".into(),
            key: license::encode_key(&install.verifying_key()),
            plan: "free".into(),
            users: 1,
            namespaces: 1,
            tunnel: false,
            iat: 0,
            exp,
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("memrd-act-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A one-thread stub of memr.io: answers each request from `answers` (path -> JSON), records the bodies.
    fn stub(
        answers: Vec<(&'static str, u16, String)>,
    ) -> (String, Arc<Mutex<Vec<(String, String)>>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s2 = seen.clone();
        std::thread::spawn(move || {
            for stream in l.incoming() {
                let mut s = stream.unwrap();
                let mut buf = vec![0u8; 16384];
                let mut n = 0;
                let (head, body) = loop {
                    n += s.read(&mut buf[n..]).unwrap();
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    if let Some(i) = text.find("\r\n\r\n") {
                        let len = text
                            .lines()
                            .find_map(|l| {
                                l.to_lowercase()
                                    .strip_prefix("content-length: ")
                                    .map(|v| v.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if n >= i + 4 + len {
                            break (text[..i].to_string(), text[i + 4..i + 4 + len].to_string());
                        }
                    }
                };
                let path = head.split_whitespace().nth(1).unwrap().to_string();
                s2.lock().unwrap().push((path.clone(), body));
                let (status, json) = answers
                    .iter()
                    .find(|(p, _, _)| *p == path)
                    .map(|(_, c, j)| (*c, j.clone()))
                    .unwrap_or((404, r#"{"error":"no such path"}"#.into()));
                let _ = write!(
                    s,
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{json}",
                    json.len()
                );
            }
        });
        (base, seen)
    }

    #[test]
    fn the_compiled_in_issuer_keys_are_valid_and_distinct() {
        assert!(!ISSUER_KEYS.is_empty(), "a release that cannot activate");
        for (id, k) in ISSUER_KEYS {
            assert!(
                license::decode_key(k).is_some(),
                "issuer key {id} does not decode"
            );
        }
        let ids: std::collections::HashSet<_> = ISSUER_KEYS.iter().map(|(i, _)| i).collect();
        assert_eq!(ids.len(), ISSUER_KEYS.len(), "duplicate key ids");
    }

    #[test]
    fn not_activated_is_free_and_writable() {
        let e = entitlement_for(None, 0);
        assert!(e.writes);
        assert_eq!(e.plan, "personal");
    }

    #[test]
    fn a_lapsed_license_is_read_only_past_grace() {
        let c = claims(&k(1), 1000);
        assert!(entitlement_for(Some(&c), 1000).writes);
        assert!(entitlement_for(Some(&c), 1000 + license::GRACE_SECS).writes);
        assert!(!entitlement_for(Some(&c), 1000 + license::GRACE_SECS + 1).writes);
    }

    #[test]
    fn a_license_for_another_install_or_issuer_is_refused() {
        let (issuer, install) = (k(9), k(1));
        let dir = tmp("refuse");
        let tok = license::sign(&claims(&install, 10), &issuer);
        // right everything
        accept(
            &dir,
            &[issuer.verifying_key()],
            &install.verifying_key(),
            &tok,
        )
        .unwrap();
        // another install's key
        assert!(accept(&dir, &[issuer.verifying_key()], &k(2).verifying_key(), &tok).is_err());
        // another issuer
        assert!(
            accept(
                &dir,
                &[k(8).verifying_key()],
                &install.verifying_key(),
                &tok
            )
            .is_err()
        );
        // no issuer keys compiled in: refuses rather than trusting anything
        assert!(accept(&dir, &[], &install.verifying_key(), &tok).is_err());
    }

    #[test]
    fn rotation_accepts_either_key() {
        let (old, new, install) = (k(9), k(7), k(1));
        let issuers = [old.verifying_key(), new.verifying_key()];
        for signer in [&old, &new] {
            let tok = license::sign(&claims(&install, 10), signer);
            assert!(verify_any(&tok, &issuers, &install.verifying_key()).is_ok());
        }
    }

    #[test]
    fn activation_saves_the_license_the_stub_issues() {
        let (issuer, install) = (k(9), k(1));
        let tok = license::sign(&claims(&install, now() + 7 * 86400), &issuer);
        let (base, seen) = stub(vec![
            (
                START_PATH,
                200,
                r#"{"device_code":"dc","user_code":"ABCD-1234","verification_url":"https://memr.io/activate?code=ABCD-1234","interval":1,"expires_in":600}"#.into(),
            ),
            (POLL_PATH, 200, format!(r#"{{"status":"approved","license":"{tok}"}}"#)),
        ]);
        let dir = tmp("activate");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let c = rt
            .block_on(activate(
                &base,
                &dir,
                &install,
                vec![issuer.verifying_key()],
            ))
            .unwrap();
        assert_eq!(c.install, "inst-1");
        assert!(license_path(&dir).exists());
        // the public key went out, the private half never did
        let sent = seen
            .lock()
            .unwrap()
            .iter()
            .map(|(_, b)| b.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(sent.contains(&license::encode_key(&install.verifying_key())));
        assert!(!sent.contains(&base64_of(&install.to_bytes())));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let m = std::fs::metadata(license_path(&dir))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(m & 0o777, 0o600);
        }
    }

    fn base64_of(b: &[u8]) -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
    }

    #[test]
    fn a_denied_or_limited_activation_says_so() {
        let install = k(1);
        let (base, _) = stub(vec![
            (START_PATH, 200, r#"{"device_code":"dc","user_code":"X","verification_url":"u","interval":1,"expires_in":600}"#.into()),
            (POLL_PATH, 200, r#"{"status":"install_limit","message":"this account already has an active install: deactivate it first"}"#.into()),
        ]);
        let dir = tmp("limit");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let e = rt
            .block_on(activate(&base, &dir, &install, vec![k(9).verifying_key()]))
            .unwrap_err();
        assert!(
            e.to_string().contains("already has an active install"),
            "{e}"
        );
        assert!(!license_path(&dir).exists());
    }

    #[test]
    fn renewal_happens_only_when_due_and_sends_a_valid_signature() {
        let (issuer, install) = (k(9), k(1));
        let issuers = [issuer.verifying_key()];
        let dir = tmp("renew");
        let t = 1_000_000;
        // a license with 5 days left: not due
        let old = license::sign(&claims(&install, t + 5 * 86400), &issuer);
        accept(&dir, &issuers, &install.verifying_key(), &old).unwrap();
        let newer = license::sign(&claims(&install, t + 12 * 86400), &issuer);
        let (base, seen) = stub(vec![(
            RENEW_PATH,
            200,
            format!(r#"{{"status":"renewed","license":"{newer}"}}"#),
        )]);
        assert_eq!(
            renew_if_due(&base, &dir, &install, &issuers, t).unwrap(),
            None
        );
        assert!(seen.lock().unwrap().is_empty());
        // 2 days left: due
        let r = renew_if_due(&base, &dir, &install, &issuers, t + 3 * 86400).unwrap();
        assert_eq!(r, Some(true));
        let body = seen.lock().unwrap()[0].1.clone();
        let req: SignedRequest = serde_json::from_str(&body).unwrap();
        assert!(verify_request(
            "renew",
            &req,
            &install.verifying_key(),
            now()
        ));
        let c = current(&dir, &issuers, &install.verifying_key())
            .unwrap()
            .unwrap();
        assert_eq!(c.exp, t + 12 * 86400);
    }

    #[test]
    fn a_revoked_install_keeps_its_license_until_it_runs_out() {
        let (issuer, install) = (k(9), k(1));
        let issuers = [issuer.verifying_key()];
        let dir = tmp("revoked");
        let tok = license::sign(&claims(&install, 100), &issuer);
        accept(&dir, &issuers, &install.verifying_key(), &tok).unwrap();
        let (base, _) = stub(vec![(RENEW_PATH, 200, r#"{"status":"revoked"}"#.into())]);
        assert_eq!(
            renew_if_due(&base, &dir, &install, &issuers, 100).unwrap(),
            Some(false)
        );
        assert!(license_path(&dir).exists());
    }

    #[test]
    fn deactivate_tells_memr_io_then_forgets() {
        let (issuer, install) = (k(9), k(1));
        let issuers = [issuer.verifying_key()];
        let dir = tmp("deact");
        let tok = license::sign(&claims(&install, now() + 86400), &issuer);
        accept(&dir, &issuers, &install.verifying_key(), &tok).unwrap();
        // unreachable server: the license stays, and the error says why
        assert!(deactivate("http://127.0.0.1:1", &dir, &install, &issuers, false).is_err());
        assert!(license_path(&dir).exists());
        let (base, seen) = stub(vec![(DEACTIVATE_PATH, 200, "{}".into())]);
        deactivate(&base, &dir, &install, &issuers, false).unwrap();
        assert!(!license_path(&dir).exists());
        let req: SignedRequest = serde_json::from_str(&seen.lock().unwrap()[0].1).unwrap();
        assert!(verify_request(
            "deactivate",
            &req,
            &install.verifying_key(),
            now()
        ));
    }

    #[test]
    fn settings_connect_flow_shows_a_code_then_the_license() {
        use memr_server::Connection;
        let (issuer, install) = (k(9), k(1));
        let tok = license::sign(&claims(&install, now() + 7 * 86400), &issuer);
        let (base, _) = stub(vec![
            (
                START_PATH,
                200,
                r#"{"device_code":"dc","user_code":"ABCD-1234","verification_url":"https://memr.io/activate?code=ABCD-1234","interval":1,"expires_in":600}"#.into(),
            ),
            (POLL_PATH, 200, format!(r#"{{"status":"approved","license":"{tok}"}}"#)),
            (DEACTIVATE_PATH, 200, "{}".into()),
        ]);
        let dir = tmp("manager");
        let m = Manager::new(
            base,
            dir.clone(),
            install.clone(),
            vec![issuer.verifying_key()],
        );
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            assert_eq!(m.status().await["state"], "none");
            let v = m.start().await.unwrap();
            assert_eq!(v["pending"]["user_code"], "ABCD-1234");
            assert_eq!(
                v["pending"]["url"],
                "https://memr.io/activate?code=ABCD-1234"
            );
            // starting again while a code is live hands back the same one
            assert_eq!(
                m.start().await.unwrap()["pending"]["user_code"],
                "ABCD-1234"
            );
            for _ in 0..30 {
                if m.status().await["state"] == "active" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            let st = m.status().await;
            assert_eq!(st["state"], "active");
            assert_eq!(st["pending"], serde_json::Value::Null);
            assert_eq!(st["plan"], "free");
            m.deactivate(false).await.unwrap();
            assert_eq!(m.status().await["state"], "none");
        });
    }

    #[test]
    fn settings_connect_reports_a_denial_and_a_missing_issuer_key() {
        use memr_server::Connection;
        let (issuer, install) = (k(9), k(1));
        let (base, _) = stub(vec![
            (START_PATH, 200, r#"{"device_code":"dc","user_code":"WXYZ-9999","verification_url":"u","interval":1,"expires_in":600}"#.into()),
            (POLL_PATH, 200, r#"{"status":"denied"}"#.into()),
        ]);
        let m = Manager::new(
            base.clone(),
            tmp("denied"),
            install.clone(),
            vec![issuer.verifying_key()],
        );
        let none = Manager::new(base, tmp("nokey"), install, vec![]);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            m.start().await.unwrap();
            for _ in 0..30 {
                if m.status().await["pending"].is_null() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            let st = m.status().await;
            assert_eq!(st["state"], "none");
            assert!(st["error"].as_str().unwrap().contains("denied"), "{st}");
            assert_eq!(none.status().await["available"], false);
            assert!(none.start().await.is_err());
        });
    }
}

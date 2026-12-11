//! The self-hosted implementations of the three seams `memr-server` leaves open: one local bearer token, the one owner,
//! and the license (not wired yet: until activation exists an install writes as the `personal` plan).

use async_trait::async_trait;
use axum::http::{HeaderMap, header};
use memr_pg::Pg;
use memr_server::{Auth, AuthError, Identity, Principal, SetupDone, Tenancy};
#[cfg(test)]
use memr_server::{Entitlement, Entitlements};

/// A random token, 64 hex characters: what Claude Desktop or Code sends as `Authorization: Bearer <token>`.
pub fn new_token() -> anyhow::Result<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| anyhow::anyhow!("no randomness: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Compares without stopping at the first difference, so timing says nothing about how much of a guess was right.
fn same(a: &[u8], b: &[u8]) -> bool {
    let n = a.len().max(b.len());
    let mut diff = a.len() ^ b.len();
    for i in 0..n {
        diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
    }
    diff == 0
}

/// How long a browser session lasts (the cookie's Max-Age matches).
const SESSION_SECONDS: u64 = 30 * 24 * 3600;
/// The shortest password the wizard takes.
pub const MIN_PASSWORD: usize = 10;

/// Writes a file only this user can read, refusing to replace one that exists.
#[cfg(unix)]
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> anyhow::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(bytes)?;
    Ok(())
}

#[cfg(not(unix))]
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> anyhow::Result<()> {
    Ok(std::fs::write(path, bytes)?)
}

/// Sign-in for a service that holds one person's data: the bearer token for Claude on this machine, and for a browser the
/// password chosen in the first-run wizard (the token also signs in, as the way back in). With a home directory the files
/// are `password` (an argon2id hash), `setup-code` (while no password exists) and `session.key` (signs the cookies); they
/// are read as needed, so `memrd reset-password` takes effect on a running service.
pub struct TokenAuth {
    token: String,
    /// Signs the session cookies.
    key: Vec<u8>,
    /// Where the password and setup code live; none (tests, embedding) means no wizard and no password.
    dir: Option<std::path::PathBuf>,
    /// One setup at a time.
    setup_lock: tokio::sync::Mutex<()>,
}

impl TokenAuth {
    /// A token only, nothing on disk: no wizard, no password (tests).
    #[cfg(test)]
    pub fn new(token: String) -> Self {
        let mut key = vec![0u8; 32];
        getrandom::fill(&mut key).expect("randomness for the session key");
        Self {
            token,
            key,
            dir: None,
            setup_lock: tokio::sync::Mutex::new(()),
        }
    }

    /// With the home directory: the first-run wizard, a password, and cookies that survive a restart.
    pub fn with_home(token: String, dir: &std::path::Path) -> anyhow::Result<Self> {
        let path = dir.join("session.key");
        let key = match std::fs::read_to_string(&path) {
            Ok(k) => k.trim().as_bytes().to_vec(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let k = new_token()?;
                match write_private(&path, k.as_bytes()) {
                    Ok(()) => k.into_bytes(),
                    // lost a race with another start: use theirs
                    Err(_) => std::fs::read_to_string(&path)?.trim().as_bytes().to_vec(),
                }
            }
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            token,
            key,
            dir: Some(dir.to_path_buf()),
            setup_lock: tokio::sync::Mutex::new(()),
        })
    }

    fn password_hash(&self) -> Option<String> {
        let h = std::fs::read_to_string(self.dir.as_ref()?.join("password")).ok()?;
        Some(h.trim().to_string()).filter(|h| !h.is_empty())
    }

    /// The one-time code that lets the first visitor claim a fresh install; none once a password exists. Made on first
    /// need and kept until used, so a restart does not change what the log says.
    pub fn setup_code(&self) -> Option<String> {
        let dir = self.dir.as_ref()?;
        if self.password_hash().is_some() {
            return None;
        }
        let path = dir.join("setup-code");
        if let Ok(c) = std::fs::read_to_string(&path) {
            return Some(c.trim().to_string());
        }
        let t = new_token().ok()?.to_uppercase();
        let code = format!("{}-{}-{}", &t[0..4], &t[4..8], &t[8..12]);
        match write_private(&path, code.as_bytes()) {
            Ok(()) => Some(code),
            Err(_) => std::fs::read_to_string(&path)
                .ok()
                .map(|c| c.trim().to_string()),
        }
    }

    /// Forget the password (the way back in when it is lost); the next visit to the app is the wizard again.
    pub fn reset_password(dir: &std::path::Path) -> anyhow::Result<()> {
        match std::fs::remove_file(dir.join("password")) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// What the cookie holds: an expiry and a signature over it, the password's hash (so a new password ends every older
    /// session) and the token (so does a new token). It names no secret and cannot be forged without the key.
    fn session_value(&self) -> String {
        let exp = now() + SESSION_SECONDS;
        format!("v2.{exp}.{}", self.sign(exp))
    }

    fn sign(&self, exp: u64) -> String {
        let pw = self.password_hash().unwrap_or_default();
        hex(&hmac_sha256(
            &self.key,
            format!("memr-session-v2|{exp}|{pw}|{}", self.token).as_bytes(),
        ))
    }

    fn session_ok(&self, value: &str) -> bool {
        let mut parts = value.split('.');
        let (Some("v2"), Some(exp), Some(mac), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return false;
        };
        let Ok(exp) = exp.parse::<u64>() else {
            return false;
        };
        exp > now() && same(mac.as_bytes(), self.sign(exp).as_bytes())
    }
}

/// `abcd-efgh` and `ABCD EFGH` are the same code.
fn plain(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .collect::<String>()
        .to_uppercase()
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(name)?.strip_prefix('='))
}

#[async_trait]
impl Auth for TokenAuth {
    async fn login(&self, secret: &str) -> Option<String> {
        if let Some(hash) = self.password_hash() {
            let given = secret.to_string();
            // argon2 is deliberately slow: keep it off the async threads
            let ok = tokio::task::spawn_blocking(move || {
                use argon2::{Argon2, PasswordVerifier};
                Argon2::default()
                    .verify_password(given.as_bytes(), hash.as_str())
                    .is_ok()
            })
            .await
            .unwrap_or(false);
            if ok {
                return Some(self.session_value());
            }
        }
        same(secret.as_bytes(), self.token.as_bytes()).then(|| self.session_value())
    }

    async fn setup_needed(&self) -> bool {
        self.dir.is_some() && self.password_hash().is_none()
    }

    async fn connect_token(&self) -> Option<String> {
        Some(self.token.clone())
    }

    async fn setup(&self, code: &str, password: &str) -> Result<SetupDone, String> {
        let _one_at_a_time = self.setup_lock.lock().await;
        let dir = self
            .dir
            .as_ref()
            .ok_or("this install has no setup wizard")?;
        if self.password_hash().is_some() {
            return Err("This install is already set up. Sign in instead.".into());
        }
        let expected = self
            .setup_code()
            .ok_or("no setup code: run `memrd setup-code`")?;
        if !same(plain(code).as_bytes(), plain(&expected).as_bytes()) {
            return Err("That setup code is not right. Copy it from the service's log, or run `memrd setup-code`.".into());
        }
        if password.chars().count() < MIN_PASSWORD {
            return Err(format!(
                "The password needs at least {MIN_PASSWORD} characters."
            ));
        }
        let pw = password.to_string();
        let hash = tokio::task::spawn_blocking(move || {
            use argon2::{Argon2, PasswordHasher};
            Argon2::default()
                .hash_password(pw.as_bytes())
                .map(|h| h.to_string())
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())??;
        write_private(&dir.join("password"), hash.as_bytes())
            .map_err(|e| format!("could not save the password: {e}"))?;
        let _ = std::fs::remove_file(dir.join("setup-code"));
        Ok(SetupDone {
            session: self.session_value(),
            token: self.token.clone(),
        })
    }

    async fn authenticate(&self, headers: &HeaderMap) -> Result<Identity, AuthError> {
        if let Some(c) = cookie(headers, memr_server::SESSION_COOKIE) {
            return if self.session_ok(c) {
                Ok(Identity::default())
            } else {
                Err(AuthError::Invalid)
            };
        }
        let value = headers
            .get(header::AUTHORIZATION)
            .ok_or(AuthError::Missing)?
            .to_str()
            .map_err(|_| AuthError::Invalid)?;
        let given = value
            .strip_prefix("Bearer ")
            .ok_or(AuthError::Invalid)?
            .trim();
        if same(given.as_bytes(), self.token.as_bytes()) {
            Ok(Identity::default()) // names nobody: there is one person
        } else {
            Err(AuthError::Invalid)
        }
    }
}

/// No sign-in at all, for a service on your own machine. A service anyone can reach is still a risk, because any web page
/// you open can send requests to `localhost` (or to a name that an attacker's DNS points at it). So it answers only
/// requests whose `Host` is this machine (or a name you list) and whose `Origin`, when there is one, is the same site.
pub struct NoAuth {
    hosts: Vec<String>,
}

impl NoAuth {
    pub fn new(extra_hosts: Vec<String>) -> Self {
        Self {
            hosts: extra_hosts.into_iter().map(|h| h.to_lowercase()).collect(),
        }
    }
}

/// `host:port` or `host` or `[::1]:port` to just the host, lower-cased.
fn host_only(h: &str) -> String {
    let h = h.trim().to_lowercase();
    if let Some(rest) = h.strip_prefix('[') {
        return format!("[{}]", rest.split(']').next().unwrap_or(""));
    }
    h.split(':').next().unwrap_or("").to_string()
}

#[async_trait]
impl Auth for NoAuth {
    async fn authenticate(&self, headers: &HeaderMap) -> Result<Identity, AuthError> {
        let host = headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| AuthError::Rejected("a Host header is required".into()))?;
        let name = host_only(host);
        let local = matches!(name.as_str(), "localhost" | "127.0.0.1" | "[::1]")
            || name.ends_with(".localhost");
        if !local && !self.hosts.contains(&name) {
            return Err(AuthError::Rejected(format!(
                "this install answers only on this machine (not as {name}); to allow a name, add it to MEMR_ALLOWED_HOSTS"
            )));
        }
        if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            // Same site only: the page that sent this was itself served from this address.
            let site = origin.split("://").nth(1).unwrap_or(origin);
            if !site.eq_ignore_ascii_case(host.trim()) {
                return Err(AuthError::Rejected(format!(
                    "a page from {origin} may not use this install"
                )));
            }
        }
        Ok(Identity::default())
    }
}

/// Can this listen address be reached from other machines? (`0.0.0.0`, `::` and real addresses can; loopback cannot.)
pub fn is_loopback(listen: &str) -> bool {
    let host = listen
        .rsplit_once(':')
        .map_or(listen, |(h, _)| h)
        .trim_matches(['[', ']']);
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The install's one owner and their home namespace.
pub struct OwnerTenancy;

#[async_trait]
impl Tenancy for OwnerTenancy {
    async fn resolve(
        &self,
        pg: &mut Pg,
        _: &Identity,
        namespace: Option<uuid::Uuid>,
    ) -> Result<Principal, String> {
        match pg.owner().await {
            Ok(Some((user, ns))) => match namespace {
                // One person, one namespace: naming any other is the same "not found" a non-member gets.
                Some(x) if x != ns => Err(format!("not found: namespace {x}")),
                _ => Ok(Principal { user, ns }),
            },
            Ok(None) => Err("not set up yet: run `memrd init`".into()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn one_namespace(&self) -> bool {
        true
    }
}

/// Tests that do not exercise the license: the `personal` plan, may write. (`serve` uses `activation::Licensed`.)
#[cfg(test)]
pub struct LocalEntitlements;

#[cfg(test)]
#[async_trait]
impl Entitlements for LocalEntitlements {
    async fn entitlement(&self, _: &Principal) -> Entitlement {
        Entitlement {
            plan: "personal".into(),
            writes: true,
        }
    }
}

#[cfg(test)]
mod tests;

/// The whole service against a real database, connected the way the container connects: as the low-privilege `memr_app`
/// role. Skipped unless db/test.sh (or MEMR_TEST_PG and MEMR_TEST_PG_APP) provides the databases.
#[cfg(test)]
mod serve_tests;

// --- pictures ---------------------------------------------------------------------------------------------------------------

/// Picture files in a directory of the install's home (`<home>/pictures/<namespace>/<entry>/<name>`), with links signed by a
/// key kept next to them: a link names one file and stops working at its expiry, so an assistant can fetch it without a sign-in.
pub struct FilePictures {
    dir: std::path::PathBuf,
    key: Vec<u8>,
    base: String,
}

impl FilePictures {
    /// `base` is the address links start with (`http://127.0.0.1:8787`, or the public one behind a proxy).
    pub fn open(home: &std::path::Path, base: &str) -> anyhow::Result<Self> {
        let dir = home.join("pictures");
        std::fs::create_dir_all(&dir)?;
        let key_path = home.join("pictures.key");
        let key = match std::fs::read(&key_path) {
            Ok(k) if k.len() >= 32 => k,
            _ => {
                let k = new_token()?.into_bytes();
                std::fs::write(&key_path, &k)?;
                k
            }
        };
        Ok(Self {
            dir,
            key,
            base: base.trim_end_matches('/').to_string(),
        })
    }

    fn sign(&self, path: &str, expires: u64) -> String {
        hex(&hmac_sha256(
            &self.key,
            format!("{path}\n{expires}").as_bytes(),
        ))
    }

    /// Only plain relative paths made of our own parts: never a way out of the directory.
    fn file(&self, path: &str) -> Option<std::path::PathBuf> {
        let ok = !path.is_empty()
            && path.split('/').all(|p| {
                !p.is_empty()
                    && p != "."
                    && p != ".."
                    && p.chars()
                        .all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c))
            });
        ok.then(|| self.dir.join(path))
    }
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    let mut k = if key.len() > 64 {
        Sha256::digest(key).to_vec()
    } else {
        key.to_vec()
    };
    k.resize(64, 0);
    let mut inner = Sha256::new();
    inner.update(k.iter().map(|b| b ^ 0x36).collect::<Vec<_>>());
    inner.update(msg);
    let mut outer = Sha256::new();
    outer.update(k.iter().map(|b| b ^ 0x5c).collect::<Vec<_>>());
    outer.update(inner.finalize());
    outer.finalize().to_vec()
}

#[async_trait]
impl memr_server::pictures::Pictures for FilePictures {
    async fn put(&self, path: &str, bytes: &[u8], _mime: &str) -> Result<(), String> {
        let f = self.file(path).ok_or("bad picture path")?;
        if let Some(parent) = f.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // never overwrite: an earlier picture stays so a revert can bring it back
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        use std::io::Write;
        o.open(&f)
            .and_then(|mut h| h.write_all(bytes))
            .map_err(|e| e.to_string())
    }

    async fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        let f = self.file(path)?;
        let bytes = std::fs::read(&f).ok()?;
        let mime = match f.extension()?.to_str()? {
            "jpg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => return None,
        };
        Some((bytes, mime.into()))
    }

    fn link(&self, path: &str, seconds: u64) -> String {
        let e = now() + seconds;
        format!(
            "{}/api/pictures/{path}?e={e}&s={}",
            self.base,
            self.sign(path, e)
        )
    }

    fn check(&self, path: &str, expires: u64, signature: &str) -> bool {
        expires >= now() && constant_eq(self.sign(path, expires).as_bytes(), signature.as_bytes())
    }

    async fn remove(&self, path: &str) {
        if let Some(f) = self.file(path) {
            let _ = std::fs::remove_file(&f);
            // and the folders made for it, up to the store's own (a folder that still holds something stays)
            for dir in f.ancestors().skip(1).take_while(|d| *d != self.dir) {
                if std::fs::remove_dir(dir).is_err() {
                    break;
                }
            }
        }
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

#[cfg(test)]
mod picture_tests;

/// Settings → memr.io: the routes need a signed-in person, and a deployment without a connection has none.
#[cfg(test)]
mod connection_tests;

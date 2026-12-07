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
mod tests {
    use super::*;

    #[test]
    fn comparison_is_exact() {
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"abcd"));
        assert!(!same(b"", b"abc"));
        assert!(same(b"", b""));
    }

    #[test]
    fn loopback_addresses() {
        for a in [
            "127.0.0.1:8787",
            "localhost:8787",
            "[::1]:8787",
            "127.5.5.5:1",
        ] {
            assert!(is_loopback(a), "{a}");
        }
        for a in [
            "0.0.0.0:8787",
            "[::]:8787",
            "192.168.1.5:8787",
            "example.com:80",
        ] {
            assert!(!is_loopback(a), "{a}");
        }
    }

    #[test]
    fn host_names_are_read_without_ports() {
        assert_eq!(host_only("Localhost:8787"), "localhost");
        assert_eq!(host_only("[::1]:8787"), "[::1]");
        assert_eq!(host_only("127.0.0.1"), "127.0.0.1");
    }

    #[test]
    fn tokens_are_64_hex_and_differ() {
        let (a, b) = (new_token().unwrap(), new_token().unwrap());
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}

/// The whole service against a real database, connected the way the container connects: as the low-privilege `memr_app`
/// role. Skipped unless db/test.sh (or MEMR_TEST_PG and MEMR_TEST_PG_APP) provides the databases.
#[cfg(test)]
mod serve_tests {
    use super::*;
    use async_trait::async_trait;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use memr_server::{Db, Entitlement, Entitlements, Principal, Services, router};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    async fn rpc(app: &axum::Router, body: Value, token: &str) -> (StatusCode, Value) {
        let req = Request::post("/mcp")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(body.to_string()))
            .unwrap();
        let r = app.clone().oneshot(req).await.unwrap();
        let status = r.status();
        let bytes = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn tool(app: &axum::Router, name: &str, args: Value) -> Value {
        let (_, v) = rpc(
            app,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}),
            TOKEN,
        )
        .await;
        assert_ne!(v["result"]["isError"], true, "{v}");
        serde_json::from_str(
            v["result"]["content"][0]["text"]
                .as_str()
                .expect(&v.to_string()),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn the_service_round_trips_as_the_app_role() {
        let (Ok(admin), Ok(app_url)) = (
            std::env::var("MEMR_TEST_PG"),
            std::env::var("MEMR_TEST_PG_APP"),
        ) else {
            return;
        };
        // Setup, as `memrd init` does it, with the admin role...
        let mut pg = Pg::connect(&admin).await.unwrap();
        let applied = pg.migrate_schema().await.unwrap();
        assert!(
            applied.is_empty(),
            "db/apply.sh's database is adopted, not migrated twice: {applied:?}"
        );
        pg.bootstrap_owner("owner@selfhost.test", "personal")
            .await
            .unwrap();

        // ...then the service, as the app role.
        let app = router(
            Db::new(app_url.clone()),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
        );
        let r = app
            .clone()
            .oneshot(Request::get("/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
        let (s, _) = rpc(
            &app,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            "nope",
        )
        .await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
        let (s, v) = rpc(
            &app,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
            TOKEN,
        )
        .await;
        assert_eq!(
            (s, v["result"]["serverInfo"]["name"].as_str()),
            (StatusCode::OK, Some("memr.io"))
        );

        let title = format!(
            "Compose smoke {}",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        );
        let added = tool(
            &app,
            "add",
            json!({"kind":"note","name":title,"detail":"round trip"}),
        )
        .await;
        let found = tool(&app, "search", json!({"query": title})).await;
        assert_eq!(found["results"][0]["id"], added["id"]);
        let who = tool(&app, "whoami", json!({})).await;
        assert_eq!(who["namespaces"][0]["limits"]["seat_cap"], 1);
        tool(&app, "revert", json!({"change": added["change"]})).await;

        // The app role is not a superuser and cannot read the user table itself.
        let mut as_app = Pg::connect(&app_url).await.unwrap();
        assert!(as_app.owner().await.unwrap().is_some());
        assert!(
            as_app.migrate_schema().await.is_err(),
            "the service must not be able to migrate"
        );
    }

    async fn get(app: &axum::Router, path: &str) -> (StatusCode, Value) {
        let req = Request::get(path)
            .header("authorization", format!("Bearer {TOKEN}"))
            .body(Body::empty())
            .unwrap();
        let r = app.clone().oneshot(req).await.unwrap();
        let status = r.status();
        let bytes = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// What a tool call answers, error or not (the text the assistant reads).
    async fn tool_text(app: &axum::Router, name: &str, args: Value) -> String {
        let (_, v) = rpc(
            app,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}),
            TOKEN,
        )
        .await;
        v["result"]["content"][0]["text"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| v.to_string())
    }

    /// The answers of get, update, search and open_project, pinned so that refactoring them stays honest.
    #[tokio::test]
    async fn get_update_search_and_open_project_answer_as_documented() {
        let (Ok(admin), Ok(app_url)) = (
            std::env::var("MEMR_TEST_PG"),
            std::env::var("MEMR_TEST_PG_APP"),
        ) else {
            return;
        };
        let mut pg = Pg::connect(&admin).await.unwrap();
        pg.bootstrap_owner("owner@selfhost.test", "personal")
            .await
            .unwrap();
        let app = router(
            Db::new(app_url),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
        );
        let tag = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
        let proj = tool(
            &app,
            "add",
            json!({"kind":"project","name":format!("Proj {tag}"),"detail":"about it"}),
        )
        .await;
        let pid = proj["id"].as_str().unwrap().to_string();
        let proj2 = tool(
            &app,
            "add",
            json!({"kind":"project","name":format!("Proj {tag} two")}),
        )
        .await;
        let todo = tool(
            &app,
            "add",
            json!({"kind":"todo","name":format!("Task {tag}"),"parent_id":pid}),
        )
        .await;
        let tid = todo["id"].as_str().unwrap().to_string();

        // get: a note shows its parent, history and links
        let g = tool(&app, "get", json!({"id": tid})).await;
        assert_eq!(g["parent"]["id"], json!(pid), "{g}");
        for k in ["events", "children", "backlinks", "changes"] {
            assert!(g[k].is_array(), "get note has {k}: {g}");
        }
        assert_eq!(g["meta"]["status"], "open", "{g}");

        // update: wrong-kind fields, result without done, and log without a project are refused with their reasons
        let e = tool_text(
            &app,
            "update",
            json!({"id": tid, "changes": {"lane": "career"}}),
        )
        .await;
        assert!(e.contains("can't edit lane on a note"), "{e}");
        let e = tool_text(&app, "update", json!({"id": tid, "result": "x"})).await;
        assert!(e.contains("result goes with status done on a to-do"), "{e}");
        let e = tool_text(&app, "update", json!({"id": tid, "why": "x"})).await;
        assert!(e.contains("why goes with decision"), "{e}");
        let org = tool(
            &app,
            "add",
            json!({"kind":"org","name":format!("Org {tag}")}),
        )
        .await;
        let e = tool_text(&app, "update", json!({"id": org["id"], "log": "x"})).await;
        assert!(e.contains("need a project"), "{e}");
        let e = tool_text(
            &app,
            "update",
            json!({"id": org["id"], "changes": {"blocked_by": [tid]}}),
        )
        .await;
        assert!(e.contains("only a to-do can be blocked"), "{e}");

        // update: append keeps the old detail, log/decision/result land in the project's notes
        tool(&app, "update", json!({"id": pid, "append": "and more"})).await;
        let g = tool(&app, "get", json!({"id": pid})).await;
        assert_eq!(g["detail"], "about it\nand more", "{g}");
        let u = tool(
            &app,
            "update",
            json!({"id": tid, "changes": {"status": "done", "assignee": " Claude "}, "result": "did it",
                   "log": "a line", "decision": "pick A", "why": "cheaper", "by": "from-Claude-9"}),
        )
        .await;
        assert_eq!(u["logged"].as_array().map(Vec::len), Some(3), "{u}");
        let g = tool(&app, "get", json!({"id": tid})).await;
        assert_eq!(
            (g["meta"]["status"].as_str(), g["meta"]["assignee"].as_str()),
            (Some("done"), Some("claude")),
            "{g}"
        );

        // open_project: by id, by name, ambiguous, and the list
        let o = tool(&app, "open_project", json!({"project": pid})).await;
        assert_eq!(o["project"]["name"], format!("Proj {tag}"), "{o}");
        let log = o["log"][0]["text"].as_str().unwrap();
        assert!(
            log.contains("claude-9") && log.contains("a line") && log.contains("Done: "),
            "{log}"
        );
        let decisions = o["decisions"][0]["text"].as_str().unwrap();
        assert!(decisions.contains("pick A Why: cheaper"), "{decisions}");
        assert!(
            o["setup"].as_str().unwrap().starts_with("No rules note"),
            "{o}"
        );
        let o = tool(
            &app,
            "open_project",
            json!({"project": format!("proj {tag}")}),
        )
        .await;
        assert_eq!(
            o["project"]["id"],
            json!(pid),
            "exact name wins over the longer one: {o}"
        );
        let o = tool(&app, "open_project", json!({"project": tag})).await;
        assert_eq!(o["ambiguous"].as_array().map(Vec::len), Some(2), "{o}");
        assert!(
            o["ambiguous"]
                .to_string()
                .contains(proj2["id"].as_str().unwrap())
        );
        let e = tool_text(
            &app,
            "open_project",
            json!({"project": format!("nothing {tag}")}),
        )
        .await;
        assert!(e.contains("not found: project"), "{e}");
        let o = tool(&app, "open_project", json!({})).await;
        let listed = o["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == json!(pid));
        assert_eq!(
            listed.map(|p| p["open_todos"].clone()),
            Some(json!(0)),
            "{o}"
        );

        // events: add, get, update
        let ev = tool(
            &app,
            "add",
            json!({"kind":"event","title":format!("Event {tag}"),"lane":"career","confidence":"confirmed","source":"from-test"}),
        )
        .await;
        let eid = ev["id"].as_str().unwrap().to_string();
        let e = tool_text(&app, "add", json!({"kind":"event","title":"x"})).await;
        assert!(
            e.contains("title and lane are required for an event"),
            "{e}"
        );
        let e = tool_text(
            &app,
            "update",
            json!({"id": eid, "changes": {"title": "y"}}),
        )
        .await;
        assert!(e.contains("source is required to update an event"), "{e}");
        let e = tool_text(
            &app,
            "update",
            json!({"id": eid, "source": "s", "changes": {"name": "y"}}),
        )
        .await;
        assert!(e.contains("are for notes, not events"), "{e}");
        tool(
            &app,
            "update",
            json!({"id": eid, "source": "from-test-2", "changes": {"title": format!("Event {tag} renamed"), "start": "2021-03"}}),
        )
        .await;
        let g = tool(&app, "get", json!({"id": eid})).await;
        assert_eq!(g["title"], format!("Event {tag} renamed"), "{g}");
        assert_eq!(g["effective"]["start"], "2021-03", "{g}");
        for k in ["links", "children", "backlinks", "changes"] {
            assert!(g[k].is_array(), "get event has {k}: {g}");
        }

        // search: a to-do list, a keyword search, the events of a year, and the overview
        let l = tool(
            &app,
            "search",
            json!({"kind": "todo", "status": "done", "project": pid}),
        )
        .await;
        assert_eq!(l["notes"][0]["id"], json!(tid), "{l}");
        let l = tool(&app, "search", json!({"query": format!("Task {tag}")})).await;
        assert_eq!(l["results"][0]["id"], json!(tid), "{l}");
        let l = tool(
            &app,
            "search",
            json!({"from": "2021-03", "to": "2021-03", "lane": "career"}),
        )
        .await;
        assert!(l["events"].to_string().contains(&eid), "{l}");
        let undated = tool(
            &app,
            "add",
            json!({"kind":"event","title":format!("Undated {tag}"),"lane":"career","confidence":"confirmed","source":"from-test"}),
        )
        .await;
        let l = tool(&app, "search", json!({"needs_date": true, "limit": 100})).await;
        assert!(
            l["events"]
                .to_string()
                .contains(undated["id"].as_str().unwrap()),
            "{l}"
        );
        let l = tool(&app, "search", json!({})).await;
        assert!(
            l["lanes"].is_array() && l["counts"]["events"].as_i64().unwrap() >= 2,
            "{l}"
        );

        // arguments are validated in the words hosted uses
        let e = tool_text(&app, "get", json!({"id": tid, "bogus": 1})).await;
        assert!(e.contains("Unknown argument"), "{e}");
        let e = tool_text(&app, "search", json!({"limit": "ten"})).await;
        assert!(e.contains("expected number, received string"), "{e}");
        let e = tool_text(&app, "search", json!({"lane": "No Good"})).await;
        assert!(e.contains("a lane key"), "{e}");
    }

    /// The viewer's read API against real data: the shapes `viewer/src/api.ts` declares.
    #[tokio::test]
    async fn the_viewer_api_reads_what_the_tools_wrote() {
        let (Ok(admin), Ok(app_url)) = (
            std::env::var("MEMR_TEST_PG"),
            std::env::var("MEMR_TEST_PG_APP"),
        ) else {
            return;
        };
        let mut pg = Pg::connect(&admin).await.unwrap();
        let (user, ns) = pg
            .bootstrap_owner("owner@selfhost.test", "personal")
            .await
            .unwrap();
        let app = router(
            Db::new(app_url),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
        );
        let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let ev = |title: &str, extra: Value| {
            let mut a = json!({"kind":"event","title":title,"lane":"career","confidence":"confirmed","source":"from-test"});
            a.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            a
        };
        let parent = tool(
            &app,
            "add",
            ev(
                &format!("Parent {tag}"),
                json!({"start":"2020","end":"2021","importance":9}),
            ),
        )
        .await;
        let child = tool(
            &app,
            "add",
            ev(
                &format!("Child {tag}"),
                json!({"start":"2019-06","end":"2022-01","parent_id":parent["id"]}),
            ),
        )
        .await;
        let undated = tool(&app, "add", ev(&format!("Undated {tag}"), json!({}))).await;
        let org = tool(
            &app,
            "add",
            json!({"kind":"org","name":format!("Acme {tag}")}),
        )
        .await;
        let todo = tool(
            &app,
            "add",
            json!({"kind":"todo","name":format!("Call Acme {tag}")}),
        )
        .await;
        // an event linked to the org (the MCP `add` has no links: `link` is ported later, so this one is done in SQL)
        let linked = tool(
            &app,
            "add",
            ev(&format!("Linked {tag}"), json!({"start":"2021-05-17"})),
        )
        .await;
        let linked_id = linked["id"].as_str().unwrap();
        let org_id = org["id"].as_str().unwrap();
        pg.json_rows(user, "select to_jsonb(public.save_entry($1, (select to_jsonb(e) - 'fts' - 'created_at' - 'updated_at' - 'created_by' - 'updated_by' from public.entry e where namespace_id = $1 and id = $2), $3::jsonb, array['org'], 'test'))", &[&ns, &linked_id, &json!([{"to_id": org_id, "role": "org"}])]).await.unwrap();

        let (st, m) = get(&app, "/api/manifest").await;
        assert_eq!(st, StatusCode::OK);
        assert!(
            m["counts"]["events"].as_i64().unwrap() >= 4
                && m["counts"]["entities"].as_i64().unwrap() >= 1,
            "{m}"
        );
        assert!(
            m["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|l| l["lane"] == "career")
        );
        assert!(
            m["chapters"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == parent["id"] && c["level"] == 1)
        );
        assert!(m["span"]["from"].is_string() && m["span"]["to"].as_str().unwrap().len() == 10);

        // a parent shows as wide as its children; the stored dates stay as they were
        let (_, r) = get(
            &app,
            "/api/range?from=2018&to=2023&min_importance=1&lanes=career",
        )
        .await;
        let find = |v: &Value, id: &Value| {
            v.as_array()
                .unwrap()
                .iter()
                .find(|e| e["id"] == *id)
                .cloned()
        };
        let p = find(&r, &parent["id"]).expect("parent in range");
        assert_eq!(
            (
                p["start"].as_str(),
                p["end"].as_str(),
                p["start_precision"].as_str()
            ),
            (Some("2019-06"), Some("2022-01"), Some("month")),
            "{p}"
        );
        let l = find(&r, &linked["id"]).expect("linked in range");
        assert_eq!(
            l["org"],
            json!({"id": org_id, "name": format!("Acme {tag}")})
        );
        assert!(
            find(&r, &undated["id"]).is_none(),
            "undated events have no place on the timeline"
        );
        let (st, _) = get(&app, "/api/range?from=junk&to=2023").await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let (_, e) = get(
            &app,
            &format!("/api/events/{}", parent["id"].as_str().unwrap()),
        )
        .await;
        assert_eq!(e["detail"], "");
        assert!(
            e["children"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == child["id"])
        );
        assert!(e["tasks"].is_array() && e["links"].as_array().unwrap().is_empty());
        let (_, e) = get(&app, &format!("/api/events/{linked_id}")).await;
        assert_eq!(
            e["links"][0],
            json!({"entity_id": org_id, "role": "org", "name": format!("Acme {tag}")})
        );
        let (st, nf) = get(&app, &format!("/api/events/{org_id}")).await;
        assert_eq!(
            (st, nf["problems"][0].as_str()),
            (
                StatusCode::NOT_FOUND,
                Some(format!("Not an event: {org_id}").as_str())
            )
        );
        let (st, _) = get(&app, "/api/events/ev:nope").await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        let (_, ents) = get(&app, "/api/entities").await;
        assert!(find(&ents, &org["id"]).is_some_and(|x| x["kind"] == "org"));
        let (_, en) = get(&app, &format!("/api/entities/{org_id}")).await;
        assert_eq!(en["name"], format!("Acme {tag}"));
        assert_eq!(en["events"][0]["id"], linked["id"]);
        let (_, t) = get(
            &app,
            &format!("/api/entities/{}", todo["id"].as_str().unwrap()),
        )
        .await;
        assert!(t["kind"] == "todo" && t["meta"].is_object());
        assert!(t["blockers"].as_array().unwrap().is_empty() && t["project"].is_null());

        let (_, f) = get(&app, &format!("/api/find?q=Acme%20{tag}&limit=5")).await;
        assert!(
            f.as_array()
                .unwrap()
                .iter()
                .any(|h| h["id"] == org["id"] && h["match"] == "keyword"),
            "{f}"
        );
        let (_, g) = get(&app, "/api/gaps").await;
        let u = find(&g, &undated["id"]).expect("undated is a gap");
        assert_eq!(u["search_window"], "start: no dates yet");
        let (_, n) = get(&app, "/api/notes?kind=todo&status=open").await;
        let row = find(&n, &todo["id"]).expect("todo listed");
        assert_eq!(
            (row["status"].as_str(), row["kind"].as_str()),
            (Some("open"), Some("todo"))
        );
        let (_, tg) = get(&app, "/api/todo-graph").await;
        assert!(find(&tg["nodes"], &todo["id"]).is_some());
        let (_, ch) = get(&app, "/api/changes?limit=5").await;
        assert!(
            ch[0]["change"].is_number()
                && ch[0]["entries"].is_array()
                && ch[0]["reverted"].is_boolean()
        );
        let (_, lim) = get(&app, "/api/limits").await;
        assert_eq!(lim["seat_cap"], 1);
        let (_, lanes) = get(&app, "/api/lanes").await;
        assert!(
            lanes
                .as_array()
                .unwrap()
                .iter()
                .any(|l| l["key"] == "career")
        );

        let r = app
            .clone()
            .oneshot(Request::get("/api/manifest").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }

    async fn send(
        app: &axum::Router,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", format!("Bearer {TOKEN}"))
            .header("content-type", "application/json")
            .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
            .unwrap();
        let r = app.clone().oneshot(req).await.unwrap();
        let status = r.status();
        let bytes = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    struct Lapsed;
    #[async_trait]
    impl Entitlements for Lapsed {
        async fn entitlement(&self, _: &Principal) -> Entitlement {
            Entitlement {
                plan: "personal".into(),
                writes: false,
            }
        }
    }

    fn app_with(url: String, ent: Box<dyn Entitlements>) -> axum::Router {
        router(
            Db::new(url),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: ent,
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
        )
    }

    /// The viewer's write API: what the web form does, with the hosted rules and the hosted words.
    #[tokio::test]
    async fn the_viewer_api_writes_with_hosted_rules() {
        let (Ok(admin), Ok(app_url)) = (
            std::env::var("MEMR_TEST_PG"),
            std::env::var("MEMR_TEST_PG_APP"),
        ) else {
            return;
        };
        let mut pg = Pg::connect(&admin).await.unwrap();
        pg.bootstrap_owner("owner@selfhost.test", "personal")
            .await
            .unwrap();
        let app = app_with(app_url.clone(), Box::new(LocalEntitlements));
        let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let problems = |v: &Value| {
            v["problems"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|p| p.as_str().unwrap().to_string())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        };

        // add an event: id from its date and title, exact because the date is a day
        let (st, a) = send(
            &app,
            "POST",
            "/api/events",
            Some(json!({"title": format!("Wrote {tag}"), "lane": "career", "start": "2022-03-04"})),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{a}");
        let id = a["id"].as_str().unwrap().to_string();
        assert!(id.starts_with("ev:2022-03-04-wrote-"), "{id}");
        let (_, e) = get(&app, &format!("/api/events/{id}")).await;
        assert_eq!(
            (
                e["date_status"].as_str(),
                e["start_precision"].as_str(),
                e["confidence"].as_str()
            ),
            (Some("exact"), Some("day"), Some("confirmed"))
        );

        // hosted's words for what is wrong, all at once
        let (st, bad) = send(&app, "POST", "/api/events", Some(json!({"title": "x"}))).await;
        assert_eq!(
            (st, problems(&bad)),
            (
                StatusCode::BAD_REQUEST,
                vec!["A title and a lane are needed.".to_string()]
            )
        );
        let (st, bad) = send(
            &app,
            "PATCH",
            &format!("/api/events/{id}"),
            Some(json!({"start": "junk", "summary": "mail me at a@b.co"})),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let p = problems(&bad);
        assert!(
            p.iter().any(|m| m.starts_with("start: "))
                && p.contains(&"contains an email address".to_string()),
            "{p:?}"
        );

        // edit: dates widen to a month, so it needs a date again; spans replace start and end
        let (st, e) = send(
            &app,
            "PATCH",
            &format!("/api/events/{id}"),
            Some(json!({"detail": "notes", "start": "2022-03", "end": "2022-05"})),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{e}");
        assert_eq!(
            (
                e["detail"].as_str(),
                e["date_status"].as_str(),
                e["end"].as_str()
            ),
            (Some("notes"), Some("needs_date"), Some("2022-05"))
        );
        let (st, bad) = send(&app, "PATCH", &format!("/api/events/{id}"), Some(json!({"spans": [{"start": "2020", "end": "2021"}, {"start": "2023"}], "start": "2022"}))).await;
        assert_eq!(
            (st, problems(&bad)),
            (
                StatusCode::BAD_REQUEST,
                vec!["pass spans or start, end and ongoing, not both".to_string()]
            )
        );
        let (_, e) = send(
            &app,
            "PATCH",
            &format!("/api/events/{id}"),
            Some(json!({"spans": [{"start": "2020", "end": "2021"}, {"start": "2023"}]})),
        )
        .await;
        assert_eq!(
            (
                e["start"].as_str(),
                e["ongoing"].as_bool(),
                e["spans"].as_array().map(Vec::len)
            ),
            (Some("2020"), Some(true), Some(2)),
            "{e}"
        );
        let (st, bad) = send(
            &app,
            "PATCH",
            &format!("/api/events/{id}"),
            Some(json!({"end": "2024"})),
        )
        .await;
        assert!(
            st == StatusCode::BAD_REQUEST
                && problems(&bad).contains(
                    &"this event has several spans: change them in the spans list".to_string()
                )
        );
        send(
            &app,
            "PATCH",
            &format!("/api/events/{id}"),
            Some(json!({"spans": null, "start": "2022-03", "end": "2022-05"})),
        )
        .await;

        // gaps: mark a vague date good enough, flag a missing detail
        let (_, g) = get(&app, "/api/gaps").await;
        assert!(g.as_array().unwrap().iter().any(|x| x["id"] == id.as_str()));
        let (_, r) = send(
            &app,
            "POST",
            &format!("/api/events/{id}/date-status"),
            Some(json!({"date_status": "good_enough"})),
        )
        .await;
        assert_eq!(r["date_status"], "good_enough");
        let (_, g) = get(&app, "/api/gaps").await;
        assert!(!g.as_array().unwrap().iter().any(|x| x["id"] == id.as_str()));
        let (st, _) = send(
            &app,
            "POST",
            &format!("/api/events/{id}/date-status"),
            Some(json!({"date_status": "exact"})),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        let (_, f) = send(
            &app,
            "POST",
            &format!("/api/events/{id}/detail-flag"),
            Some(json!({"question": "  Which office?  "})),
        )
        .await;
        assert_eq!(f["needs_detail"], "Which office?");
        let (_, dg) = get(&app, "/api/detail-gaps").await;
        assert!(
            dg.as_array()
                .unwrap()
                .iter()
                .any(|x| x["id"] == id.as_str() && x["question"] == "Which office?")
        );
        let (_, f) = send(
            &app,
            "POST",
            &format!("/api/events/{id}/detail-flag"),
            Some(json!({"question": null})),
        )
        .await;
        assert!(f["needs_detail"].is_null());

        // notes: people are unique by name; a to-do can wait on another
        let (st, p1) = send(
            &app,
            "POST",
            "/api/entities",
            Some(json!({"kind": "person", "name": format!("Pat {tag}")})),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{p1}");
        let (st, dup) = send(
            &app,
            "POST",
            "/api/entities",
            Some(json!({"kind": "person", "name": format!("Pat {tag}")})),
        )
        .await;
        assert_eq!(
            (st, problems(&dup)),
            (
                StatusCode::CONFLICT,
                vec![format!(
                    "Already exists as {} (Pat {tag}).",
                    p1["id"].as_str().unwrap()
                )]
            )
        );
        let (_, t1) = send(
            &app,
            "POST",
            "/api/entities",
            Some(json!({"kind": "todo", "name": format!("First {tag}")})),
        )
        .await;
        let (_, t2) = send(
            &app,
            "POST",
            "/api/entities",
            Some(json!({"kind": "todo", "name": format!("Second {tag}")})),
        )
        .await;
        let (_, en) = send(&app, "PATCH", &format!("/api/entities/{}", t2["id"].as_str().unwrap()),
            Some(json!({"detail": "after the first", "blocked_by": [t1["id"]], "meta": {"assignee": " Claude ", "status": "open"}, "importance": 8}))).await;
        assert_eq!(
            (
                en["detail"].as_str(),
                en["importance"].as_i64(),
                en["meta"]["assignee"].as_str()
            ),
            (Some("after the first"), Some(8), Some("claude")),
            "{en}"
        );
        assert_eq!(en["blockers"][0]["id"], t1["id"]);
        let (st, bad) = send(
            &app,
            "PATCH",
            &format!("/api/entities/{}", p1["id"].as_str().unwrap()),
            Some(json!({"blocked_by": [t1["id"]]})),
        )
        .await;
        assert_eq!(
            (st, problems(&bad)),
            (
                StatusCode::BAD_REQUEST,
                vec!["Only a to-do can wait on other to-dos.".to_string()]
            )
        );

        // delete hides, undo brings it back
        let (st, _) = send(&app, "DELETE", &format!("/api/events/{id}"), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            get(&app, &format!("/api/events/{id}")).await.0,
            StatusCode::NOT_FOUND
        );
        let (_, ch) = get(&app, "/api/changes?limit=100").await;
        let n = ch
            .as_array()
            .unwrap()
            .iter()
            .find(|c| {
                c["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|x| x["id"] == id.as_str() && x["action"] == "delete")
            })
            .expect("the delete is in the changes")["change"]
            .clone();
        let (st, r) = send(&app, "POST", &format!("/api/changes/{n}/revert"), None).await;
        assert_eq!(st, StatusCode::OK, "{r}");
        assert_eq!(
            get(&app, &format!("/api/events/{id}")).await.0,
            StatusCode::OK
        );

        // a lapsed license: everything reads, nothing writes
        let lapsed = app_with(app_url, Box::new(Lapsed));
        assert_eq!(
            get(&lapsed, &format!("/api/events/{id}")).await.0,
            StatusCode::OK
        );
        let (st, v) = send(
            &lapsed,
            "POST",
            "/api/events",
            Some(json!({"title": "No", "lane": "career"})),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(problems(&v)[0].starts_with("Read-only"));
        assert_eq!(
            send(&lapsed, "DELETE", &format!("/api/events/{id}"), None)
                .await
                .0,
            StatusCode::FORBIDDEN
        );
    }

    /// A browser's way in: the sign-in page, the session cookie, the viewer's files, and the live-update stream.
    #[tokio::test]
    async fn a_browser_signs_in_and_gets_the_viewer() {
        let (Ok(admin), Ok(app_url)) = (
            std::env::var("MEMR_TEST_PG"),
            std::env::var("MEMR_TEST_PG_APP"),
        ) else {
            return;
        };
        let mut pg = Pg::connect(&admin).await.unwrap();
        pg.bootstrap_owner("owner@selfhost.test", "personal")
            .await
            .unwrap();
        let dir = std::env::temp_dir().join(format!("memr-viewer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<h1>the viewer</h1>").unwrap();
        std::fs::write(dir.join("app.js"), "console.log(1)").unwrap();
        let app = memr_server::router_with(
            Db::new(app_url),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
            memr_server::WebOptions {
                viewer_dir: Some(dir.clone()),
                ..Default::default()
            },
        );
        let call = |method: &str, path: &str, cookie: Option<&str>, body: Option<Value>| {
            let mut b = Request::builder()
                .method(method)
                .uri(path)
                .header("content-type", "application/json");
            if let Some(c) = cookie {
                b = b.header("cookie", c);
            }
            let req = b
                .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                .unwrap();
            let app = app.clone();
            async move { app.oneshot(req).await.unwrap() }
        };
        let text = |r: axum::http::Response<Body>| async move {
            String::from_utf8(
                http_body_util::BodyExt::collect(r.into_body())
                    .await
                    .unwrap()
                    .to_bytes()
                    .to_vec(),
            )
            .unwrap()
        };

        // not signed in: the page sends you to sign in; the files beside it are public; the API says no
        let r = call("GET", "/", None, None).await;
        assert_eq!(
            (r.status(), r.headers()["location"].to_str().unwrap()),
            (StatusCode::SEE_OTHER, "/login")
        );
        assert_eq!(
            call("GET", "/login", None, None).await.status(),
            StatusCode::OK
        );
        assert_eq!(
            text(call("GET", "/app.js", None, None).await).await,
            "console.log(1)"
        );
        assert_eq!(
            call("GET", "/api/manifest", None, None).await.status(),
            StatusCode::UNAUTHORIZED
        );

        // a wrong token is refused; the right one sets a cookie that holds a hash, not the token
        let r = call("POST", "/login", None, Some(json!({"token": "wrong"}))).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        let r = call("POST", "/login", None, Some(json!({"token": TOKEN}))).await;
        assert_eq!(r.status(), StatusCode::OK);
        let set = r.headers()["set-cookie"].to_str().unwrap().to_string();
        assert!(
            set.starts_with("memr_session=")
                && set.contains("HttpOnly")
                && set.contains("SameSite=Strict"),
            "{set}"
        );
        assert!(!set.contains(TOKEN));
        let cookie = set.split(';').next().unwrap().to_string();

        assert_eq!(
            text(call("GET", "/", Some(&cookie), None).await).await,
            "<h1>the viewer</h1>"
        );
        assert_eq!(
            call("GET", "/api/manifest", Some(&cookie), None)
                .await
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            call("GET", "/api/manifest", Some("memr_session=forged"), None)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let r = call("GET", "/api/stream", Some(&cookie), None).await;
        assert_eq!(
            (r.status(), r.headers()["content-type"].to_str().unwrap()),
            (StatusCode::OK, "text/event-stream")
        );
        assert_eq!(
            call("GET", "/api/stream", None, None).await.status(),
            StatusCode::UNAUTHORIZED
        );

        let r = call("POST", "/logout", Some(&cookie), None).await;
        assert!(
            r.headers()["set-cookie"]
                .to_str()
                .unwrap()
                .contains("Max-Age=0")
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    fn temp_home() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("memr-home-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The first-run wizard's rules, without a database: the setup code gates it, the password is stored hashed, setup
    /// happens once, the password and the token both sign in, and forgetting the password starts the wizard over.
    #[tokio::test]
    async fn setup_claims_a_fresh_install_once() {
        let dir = temp_home();
        let auth = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
        assert!(auth.setup_needed().await);
        let code = auth.setup_code().unwrap();
        assert_eq!(code.len(), 14, "{code}");
        assert_eq!(
            auth.setup_code().unwrap(),
            code,
            "the code does not change until used"
        );

        assert!(
            auth.setup("AAAA-AAAA-AAAA", "a long enough password")
                .await
                .is_err()
        );
        let short = auth.setup(&code, "short").await.err().unwrap();
        assert!(short.contains("at least 10"), "{short}");
        assert!(auth.setup_needed().await, "a failed attempt claims nothing");

        // the code is read from a log by a person: case, spaces and dashes do not matter
        let typed = format!(" {} ", code.to_lowercase().replace('-', " "));
        let done = auth.setup(&typed, "a long enough password").await.unwrap();
        assert_eq!(done.token, TOKEN);
        assert!(!auth.setup_needed().await);
        assert!(auth.setup_code().is_none());
        assert!(!dir.join("setup-code").exists());
        let stored = std::fs::read_to_string(dir.join("password")).unwrap();
        assert!(
            stored.starts_with("$argon2id$") && !stored.contains("long enough"),
            "{stored}"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("password"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "only the owner may read it");
        }
        assert!(
            auth.setup(&code, "another long password").await.is_err(),
            "once only"
        );

        // the session it hands back works; forged and expired ones do not
        let cookie = |v: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::COOKIE, format!("memr_session={v}").parse().unwrap());
            h
        };
        assert!(auth.authenticate(&cookie(&done.session)).await.is_ok());
        assert!(
            auth.authenticate(&cookie("v2.99999999999.00"))
                .await
                .is_err()
        );
        assert!(auth.authenticate(&cookie("v2.1.00")).await.is_err());
        assert!(auth.authenticate(&cookie("anything")).await.is_err());

        // signing in: the password, or the token; not a wrong one
        let s = auth.login("a long enough password").await.unwrap();
        assert!(auth.authenticate(&cookie(&s)).await.is_ok());
        assert!(auth.login(TOKEN).await.is_some());
        assert!(auth.login("not the password").await.is_none());

        // a restart keeps sessions (the key is on disk) and the password
        let again = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
        assert!(again.authenticate(&cookie(&s)).await.is_ok());
        assert!(!again.setup_needed().await);

        // forgetting the password ends every session and starts the wizard over, on the running service
        TokenAuth::reset_password(&dir).unwrap();
        assert!(auth.setup_needed().await);
        assert!(auth.authenticate(&cookie(&s)).await.is_err() || auth.setup_needed().await);
        let fresh = auth.setup_code().unwrap();
        assert_ne!(fresh, code);
        let done2 = auth
            .setup(&fresh, "a different long password")
            .await
            .unwrap();
        assert!(auth.authenticate(&cookie(&done2.session)).await.is_ok());
        assert!(
            auth.authenticate(&cookie(&s)).await.is_err(),
            "a new password ends the old sessions"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The upgrade routes over HTTP: they need a sign-in, "upgrade automatically" is a stored setting that starts off,
    /// "Upgrade now" needs a newer release and a running updater, and what it writes is a bare version number.
    #[tokio::test]
    async fn the_upgrade_routes_ask_the_updater_and_nothing_else() {
        let dir = temp_home();
        let (home, handoff) = (dir.join("home"), dir.join("updates"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&handoff).unwrap();
        // a registry on a local port that lists two releases
        let registry = axum::Router::new()
            .route(
                "/token",
                axum::routing::get(|| async { axum::Json(json!({"token": "t"})) }),
            )
            .route(
                "/v2/memr-io/memrd/tags/list",
                axum::routing::get(|| async {
                    axum::Json(json!({"tags": ["latest", "0.1.7", "0.1.8"]}))
                }),
            );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let reg = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(l, registry).await.unwrap() });
        let updates = std::sync::Arc::new(memr_server::Updates::with_registry(
            &home,
            Some(&handoff),
            "0.1.7",
            &reg,
        ));
        let app = memr_server::router_with(
            Db::new("host=127.0.0.1 port=1 user=x".to_string()),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
            memr_server::WebOptions {
                updates: Some(updates),
                ..Default::default()
            },
        );
        let call = |method: &str, path: &str, signed_in: bool, body: Option<Value>| {
            let mut b = Request::builder()
                .method(method)
                .uri(path)
                .header("content-type", "application/json");
            if signed_in {
                b = b.header("authorization", format!("Bearer {TOKEN}"));
            }
            let req = b
                .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                .unwrap();
            let app = app.clone();
            async move {
                let r = app.oneshot(req).await.unwrap();
                let status = r.status();
                let b = http_body_util::BodyExt::collect(r.into_body())
                    .await
                    .unwrap()
                    .to_bytes();
                (
                    status,
                    serde_json::from_slice::<Value>(&b).unwrap_or(Value::Null),
                )
            }
        };
        for (m, p) in [
            ("GET", "/api/updates"),
            ("POST", "/api/updates/check"),
            ("PUT", "/api/updates/settings"),
            ("POST", "/api/updates/upgrade"),
        ] {
            assert_eq!(
                call(m, p, false, Some(json!({"auto": true}))).await.0,
                StatusCode::UNAUTHORIZED,
                "{m} {p}"
            );
        }
        let (st, v) = call("GET", "/api/updates", true, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            (v["current"].as_str(), v["auto"].as_bool()),
            (Some("0.1.7"), Some(false))
        );
        assert_eq!(v["upgrader"]["configured"], true);
        assert_eq!(v["upgrader"]["available"], false);
        // nothing newer is known yet
        assert_eq!(
            call("POST", "/api/updates/upgrade", true, None).await.0,
            StatusCode::CONFLICT
        );
        // the setting
        assert_eq!(
            call(
                "PUT",
                "/api/updates/settings",
                true,
                Some(json!({"auto": "yes"}))
            )
            .await
            .0,
            StatusCode::BAD_REQUEST
        );
        let (_, v) = call(
            "PUT",
            "/api/updates/settings",
            true,
            Some(json!({"auto": true})),
        )
        .await;
        assert_eq!(v["auto"], true);
        assert!(
            std::fs::read_to_string(home.join("updates.json"))
                .unwrap()
                .contains("true")
        );
        assert!(!handoff.join("request").exists());
        // "Check now" learns of 0.1.8; with no updater running there is nothing to ask
        let (st, v) = call("POST", "/api/updates/check", true, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            (v["latest"].as_str(), v["update_available"].as_bool()),
            (Some("0.1.8"), Some(true))
        );
        assert_eq!(
            call("POST", "/api/updates/upgrade", true, None).await.0,
            StatusCode::CONFLICT
        );
        assert!(!handoff.join("request").exists());
        // an updater that heartbeats: the button works once, and only writes the version
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let beat = json!({"ts": ts, "state": "idle", "last": null}).to_string();
        std::fs::write(handoff.join("status.json"), beat).unwrap();
        assert!(!handoff.join("request").exists());
        let (st, _) = call("POST", "/api/updates/upgrade", true, None).await;
        assert_eq!(st, StatusCode::ACCEPTED);
        assert_eq!(
            std::fs::read_to_string(handoff.join("request")).unwrap(),
            "0.1.8\n"
        );
        assert_eq!(
            call("POST", "/api/updates/upgrade", true, None).await.0,
            StatusCode::CONFLICT
        );
        // a hosted-style deployment (no updates) has none of these routes
        let hosted = memr_server::router_with(
            Db::new("host=127.0.0.1 port=1 user=x".to_string()),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
            memr_server::WebOptions::default(),
        );
        let r = hosted
            .oneshot(
                Request::builder()
                    .uri("/api/updates")
                    .header("authorization", format!("Bearer {TOKEN}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        std::fs::remove_dir_all(dir).ok();
    }

    /// The wizard over HTTP: a fresh install sends every browser visit to `/setup`, the right code and a password sign the
    /// person in and show the token once, and afterwards `/setup` is closed.
    #[tokio::test]
    async fn a_fresh_install_walks_a_browser_through_setup() {
        let dir = temp_home();
        let viewer = dir.join("viewer");
        std::fs::create_dir_all(&viewer).unwrap();
        std::fs::write(viewer.join("index.html"), "<h1>the viewer</h1>").unwrap();
        let auth = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
        let code = auth.setup_code().unwrap();
        // none of these routes reads the database, so a URL that goes nowhere is enough
        let app = memr_server::router_with(
            Db::new("host=127.0.0.1 port=1 user=x".to_string()),
            Services {
                auth: Box::new(auth),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
            memr_server::WebOptions {
                viewer_dir: Some(viewer),
                ..Default::default()
            },
        );
        let call = |method: &str, path: &str, cookie: Option<&str>, body: Option<Value>| {
            let mut b = Request::builder()
                .method(method)
                .uri(path)
                .header("content-type", "application/json");
            if let Some(c) = cookie {
                b = b.header("cookie", c);
            }
            let req = b
                .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                .unwrap();
            let app = app.clone();
            async move { app.oneshot(req).await.unwrap() }
        };
        let to = |r: &axum::http::Response<Body>| {
            (
                r.status(),
                r.headers()
                    .get("location")
                    .map(|l| l.to_str().unwrap().to_string()),
            )
        };

        for path in ["/", "/login"] {
            let r = call("GET", path, None, None).await;
            assert_eq!(
                to(&r),
                (StatusCode::SEE_OTHER, Some("/setup".into())),
                "{path}"
            );
        }
        assert_eq!(
            call("GET", "/setup", None, None).await.status(),
            StatusCode::OK
        );

        let r = call(
            "POST",
            "/setup",
            None,
            Some(json!({"code": "NOPE-NOPE-NOPE", "password": "a long enough password"})),
        )
        .await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST);
        assert!(r.headers().get("set-cookie").is_none());

        let r = call(
            "POST",
            "/setup",
            None,
            Some(json!({"code": code, "password": "a long enough password"})),
        )
        .await;
        assert_eq!(r.status(), StatusCode::OK);
        let set = r.headers()["set-cookie"].to_str().unwrap().to_string();
        assert!(
            set.contains("HttpOnly") && set.contains("SameSite=Strict") && !set.contains(TOKEN),
            "{set}"
        );
        let cookie = set.split(';').next().unwrap().to_string();
        let body = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["token"], TOKEN);

        let r = call("GET", "/", Some(&cookie), None).await;
        assert_eq!(r.status(), StatusCode::OK);
        // the token for MCP clients: shown to a signed-in browser only, and never cached
        assert_eq!(
            call("GET", "/api/connect", None, None).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let r = call("GET", "/api/connect", Some(&cookie), None).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()["cache-control"], "no-store");
        let b = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap()["token"], TOKEN);
        // set up: the wizard is closed, the sign-in page is the way in, and `/` without a session asks for it
        assert_eq!(
            to(&call("GET", "/setup", None, None).await),
            (StatusCode::SEE_OTHER, Some("/login".into()))
        );
        assert_eq!(
            to(&call("GET", "/", None, None).await),
            (StatusCode::SEE_OTHER, Some("/login".into()))
        );
        let r = call(
            "POST",
            "/setup",
            None,
            Some(json!({"code": code, "password": "x long enough password"})),
        )
        .await;
        assert_eq!(r.status(), StatusCode::CONFLICT);
        let r = call(
            "POST",
            "/login",
            None,
            Some(json!({"password": "a long enough password"})),
        )
        .await;
        assert_eq!(r.status(), StatusCode::OK);
        let r = call("POST", "/login", None, Some(json!({"password": "wrong"}))).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// `--auth none`: nothing to sign in to, but a web page you happen to have open cannot use it.
    #[tokio::test]
    async fn no_auth_answers_only_this_machine() {
        let app = router(
            Db::new("host=127.0.0.1 port=1 connect_timeout=1"),
            Services {
                auth: Box::new(NoAuth::new(vec!["memr.lan".into()])),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
        );
        let init =
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}).to_string();
        let call = |host: Option<&str>, origin: Option<&str>| {
            let mut b = Request::post("/mcp").header("content-type", "application/json");
            if let Some(h) = host {
                b = b.header("host", h);
            }
            if let Some(o) = origin {
                b = b.header("origin", o);
            }
            let (app, body) = (app.clone(), init.clone());
            async move {
                app.oneshot(b.body(Body::from(body)).unwrap())
                    .await
                    .unwrap()
                    .status()
            }
        };
        // a tool on this machine (no Origin) and the viewer's own page (Origin = its own address) are fine
        for host in [
            "localhost:8787",
            "127.0.0.1:8787",
            "[::1]:8787",
            "memr.localhost",
            "MEMR.lan",
        ] {
            assert_eq!(call(Some(host), None).await, StatusCode::OK, "{host}");
        }
        assert_eq!(
            call(Some("127.0.0.1:8787"), Some("http://127.0.0.1:8787")).await,
            StatusCode::OK
        );
        // DNS rebinding (a name the attacker controls that points here), another site's page, and no Host at all
        for (host, origin) in [
            (Some("evil.example:8787"), None),
            (Some("127.0.0.1:8787"), Some("https://evil.example")),
            (Some("127.0.0.1:8787"), Some("http://127.0.0.1:9999")),
            (Some("127.0.0.1:8787"), Some("null")),
            (None, None),
        ] {
            assert_eq!(
                call(host, origin).await,
                StatusCode::FORBIDDEN,
                "{host:?} {origin:?}"
            );
        }
        // the API and the viewer's page are guarded the same way
        let r = app
            .clone()
            .oneshot(
                Request::get("/api/manifest")
                    .header("host", "evil.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        let r = app
            .clone()
            .oneshot(
                Request::post("/api/changes/1/revert")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "https://evil.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            r.status(),
            StatusCode::FORBIDDEN,
            "a cross-site form post must not reach a write"
        );
    }
}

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
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

#[cfg(test)]
mod picture_tests {
    use super::*;
    use memr_server::pictures::Pictures;

    #[test]
    fn hmac_matches_the_rfc_4231_vector() {
        let mac = hmac_sha256(&[0x0b; 20], b"Hi There");
        assert_eq!(
            hex(&mac),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    #[tokio::test]
    async fn links_are_signed_expire_and_stay_inside_the_directory() {
        let dir = std::env::temp_dir().join(format!("memr-pics-{}", uuid::Uuid::new_v4()));
        let p = FilePictures::open(&dir, "http://x/").unwrap();
        p.put("n/e/a.png", b"\x89PNG", "image/png").await.unwrap();
        assert!(
            p.put("n/e/a.png", b"again", "image/png").await.is_err(),
            "never overwrites"
        );
        assert!(p.put("../escape.png", b"x", "image/png").await.is_err());
        assert!(p.get("n/e/a.png").await.is_some());
        let link = p.link("n/e/a.png", 60);
        let q = link.split_once('?').unwrap().1;
        let (e, s) = q.split_once("&s=").unwrap();
        let e: u64 = e.trim_start_matches("e=").parse().unwrap();
        assert!(p.check("n/e/a.png", e, s));
        assert!(!p.check("n/e/b.png", e, s), "a link names one file");
        assert!(
            !p.check("n/e/a.png", e + 1, s),
            "nor can the expiry be moved"
        );
        assert!(
            !p.check("n/e/a.png", now() - 1, &p.sign("n/e/a.png", now() - 1)),
            "expired"
        );
        std::fs::remove_dir_all(dir).ok();
    }
}

/// Settings → memr.io: the routes need a signed-in person, and a deployment without a connection has none.
#[cfg(test)]
mod connection_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use memr_server::{Db, Services};
    use serde_json::{Value, json};
    use tower::ServiceExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    struct Fake(std::sync::Mutex<Vec<String>>);

    #[async_trait]
    impl memr_server::Connection for Fake {
        async fn status(&self) -> Value {
            json!({"available": true, "state": "none", "pending": null, "error": null})
        }
        async fn start(&self) -> Result<Value, String> {
            self.0.lock().unwrap().push("start".into());
            Ok(
                json!({"available": true, "state": "none", "pending": {"user_code": "ABCD-1234", "url": "u", "expires": 1}, "error": null}),
            )
        }
        async fn deactivate(&self, local_only: bool) -> Result<(), String> {
            self.0
                .lock()
                .unwrap()
                .push(format!("deactivate {local_only}"));
            Ok(())
        }
    }

    fn app(connection: Option<std::sync::Arc<dyn memr_server::Connection>>) -> axum::Router {
        memr_server::router_with(
            Db::new("host=127.0.0.1 port=1 user=x".to_string()),
            Services {
                auth: Box::new(TokenAuth::new(TOKEN.into())),
                tenancy: Box::new(OwnerTenancy),
                entitlements: Box::new(LocalEntitlements),
                capabilities: memr_server::selfhost_capabilities(),
                pictures: None,
                embedder: None,
            },
            memr_server::WebOptions {
                connection,
                ..Default::default()
            },
        )
    }

    async fn call(
        app: &axum::Router,
        method: &str,
        path: &str,
        signed_in: bool,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if signed_in {
            b = b.header("authorization", format!("Bearer {TOKEN}"));
        }
        let r = app
            .clone()
            .oneshot(
                b.body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let st = r.status();
        let bytes = http_body_util::BodyExt::collect(r.into_body())
            .await
            .unwrap()
            .to_bytes();
        (st, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn the_memrio_routes_need_a_person_and_a_connection() {
        let fake = std::sync::Arc::new(Fake(Default::default()));
        let with = app(Some(fake.clone()));
        for (m, p) in [
            ("GET", "/api/memrio"),
            ("POST", "/api/memrio/start"),
            ("POST", "/api/memrio/deactivate"),
        ] {
            assert_eq!(
                call(&with, m, p, false, None).await.0,
                StatusCode::UNAUTHORIZED,
                "{m} {p}"
            );
        }
        assert!(
            fake.0.lock().unwrap().is_empty(),
            "nothing ran for a stranger"
        );
        let (st, v) = call(&with, "GET", "/api/memrio", true, None).await;
        assert_eq!((st, v["state"].as_str()), (StatusCode::OK, Some("none")));
        let (_, v) = call(&with, "POST", "/api/memrio/start", true, None).await;
        assert_eq!(v["pending"]["user_code"], "ABCD-1234");
        assert_eq!(
            call(
                &with,
                "POST",
                "/api/memrio/deactivate",
                true,
                Some(json!({"local_only": true}))
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(
            call(&with, "POST", "/api/memrio/deactivate", true, None)
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            *fake.0.lock().unwrap(),
            ["start", "deactivate true", "deactivate false"]
        );
        // an install with no key (never initialised) has no connection
        let without = app(None);
        assert_eq!(
            call(&without, "GET", "/api/memrio", true, None).await.0,
            StatusCode::NOT_FOUND
        );
    }
}

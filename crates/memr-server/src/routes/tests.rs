use super::*;
use crate::{
    Auth, AuthError, Entitlement, Entitlements, Identity, Principal, Tenancy, selfhost_capabilities,
};
use async_trait::async_trait;
use axum::body::Body;
use axum::http::Request;
use memr_pg::Pg;
use tower::ServiceExt;

struct Pass;
#[async_trait]
impl Auth for Pass {
    async fn authenticate(&self, h: &HeaderMap) -> Result<Identity, AuthError> {
        match h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            None => Err(AuthError::Missing),
            Some("Bearer ok") => Ok(Identity::default()),
            Some("Bearer later") => Err(AuthError::Unavailable("try again".into())),
            Some(_) => Err(AuthError::Invalid),
        }
    }
}
struct Nobody;
#[async_trait]
impl Tenancy for Nobody {
    async fn resolve(
        &self,
        _: &mut Pg,
        _: &Identity,
        _: Option<uuid::Uuid>,
    ) -> Result<Principal, String> {
        Err("no one".into())
    }
}
struct Anything;
#[async_trait]
impl Entitlements for Anything {
    async fn entitlement(&self, _: &Principal) -> Entitlement {
        Entitlement {
            plan: "t".into(),
            writes: true,
        }
    }
}

/// A router whose database does not exist: everything that needs none must still work.
fn app() -> Router {
    router(
        Db::new("host=127.0.0.1 port=1 user=x connect_timeout=1"),
        Services {
            auth: Box::new(Pass),
            tenancy: Box::new(Nobody),
            entitlements: Box::new(Anything),
            capabilities: selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    )
}

async fn send(req: Request<Body>) -> (StatusCode, Value) {
    let r = app().oneshot(req).await.unwrap();
    let status = r.status();
    let bytes = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// Credentials that could not be checked are not called wrong: a client told 401 would throw away a good sign-in.
#[tokio::test]
async fn a_sign_in_that_cannot_be_checked_answers_503_everywhere() {
    for (method, path, body) in [
        ("POST", "/mcp", "{}"),
        ("GET", "/api/entities", ""),
        ("GET", "/api/stream", ""),
        ("GET", "/api/memrio", ""),
        ("GET", "/api/connect", ""),
        ("PUT", "/api/install/name", "{}"),
        ("GET", "/", ""),
        ("GET", "/todos", ""),
        ("GET", "/pages/project:x", ""),
    ] {
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", "Bearer later")
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        let services = Services {
            auth: Box::new(Pass),
            tenancy: Box::new(Nobody),
            entitlements: Box::new(Anything),
            capabilities: selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        };
        let web = crate::WebOptions {
            viewer_dir: Some(".".into()),
            ..Default::default()
        };
        let res = router_with(Db::new("host=127.0.0.1 port=1"), services, web)
            .oneshot(req)
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE, "{path}");
        assert!(res.headers().get("www-authenticate").is_none(), "{path}");
    }
}

fn post(body: &str, token: Option<&str>) -> Request<Body> {
    let mut r = Request::post("/mcp").header(header::CONTENT_TYPE, "application/json");
    if let Some(t) = token {
        r = r.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    r.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn config_says_selfhost_and_needs_no_login() {
    let (s, v) = send(Request::get("/api/config").body(Body::empty()).unwrap()).await;
    assert_eq!(s, StatusCode::OK);
    let mut want = selfhost_capabilities();
    want["sign_in"] = json!(false); // this Auth has no access token to show, so no browser sign-in
    assert_eq!(v, want);
}

#[tokio::test]
async fn healthz_is_503_while_the_database_is_down() {
    let (s, v) = send(Request::get("/healthz").body(Body::empty()).unwrap()).await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(v["status"], "database unavailable");
}

#[tokio::test]
async fn mcp_needs_the_token() {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let r = app().oneshot(post(body, None)).await.unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(r.headers()[header::WWW_AUTHENTICATE], "Bearer");
    let (s, _) = send(post(body, Some("wrong"))).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _) = send(Request::get("/mcp").body(Body::empty()).unwrap()).await;
    assert_eq!(s, StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn handshake_and_tool_list_work_without_a_database() {
    let (s, v) = send(post(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#, Some("ok"))).await;
    assert_eq!(
        (s, v["result"]["serverInfo"]["name"].as_str()),
        (StatusCode::OK, Some("memr.io"))
    );
    let (_, v) = send(post(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        Some("ok"),
    ))
    .await;
    assert!(v["result"]["tools"].as_array().unwrap().len() >= 7);
    let (s, _) = send(post(
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        Some("ok"),
    ))
    .await;
    assert_eq!(s, StatusCode::ACCEPTED);
    // a batch answers each request, and says nothing for notifications
    let (_, v) = send(post(r#"[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"}]"#, Some("ok"))).await;
    assert_eq!(v.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_client_that_connects_is_given_its_own_session_id() {
    let connect = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#;
    let ping = r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#;
    let given = async |body: &str, sent: Option<&str>| {
        let mut req = post(body, Some("ok"));
        if let Some(id) = sent {
            req.headers_mut()
                .insert("mcp-session-id", id.parse().unwrap());
        }
        let r = app().oneshot(req).await.unwrap();
        assert_eq!(r.status(), StatusCode::OK);
        r.headers()
            .get("mcp-session-id")
            .map(|v| v.to_str().unwrap().to_string())
    };
    let (one, two) = (given(connect, None).await, given(connect, None).await);
    assert!(
        one.is_some() && two.is_some() && one != two,
        "{one:?} {two:?}"
    );
    // only on connecting, and not over an id the client already has; any id is taken, so a restart ends no session
    assert_eq!(given(ping, None).await, None);
    assert_eq!(given(ping, one.as_deref()).await, None);
    assert_eq!(given(connect, Some("mine")).await, None);
}

#[tokio::test]
async fn a_tool_call_says_why_when_it_cannot_run() {
    let call = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search","arguments":{}}}"#;
    let (s, v) = send(post(call, Some("ok"))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(
        v["error"]["message"]
            .as_str()
            .unwrap()
            .contains("database is unavailable"),
        "{v}"
    );
    let (s, v) = send(post("not json", Some("ok"))).await;
    assert_eq!(
        (s, v["error"]["code"].as_i64()),
        (StatusCode::BAD_REQUEST, Some(-32700))
    );
}

/// One person with two namespaces, in a deployment that offers both (`one: false`) or has only ever one (`one: true`).
struct Two {
    user: uuid::Uuid,
    home: uuid::Uuid,
    other: uuid::Uuid,
    one: bool,
}
#[async_trait]
impl Tenancy for Two {
    async fn resolve(
        &self,
        _: &mut Pg,
        _: &Identity,
        namespace: Option<uuid::Uuid>,
    ) -> Result<Principal, String> {
        let ns = namespace.unwrap_or(self.home);
        if ns != self.home && ns != self.other {
            return Err(format!("not found: namespace {ns}"));
        }
        let user = self.user;
        Ok(Principal { user, ns })
    }
    fn one_namespace(&self) -> bool {
        self.one
    }
}

fn app_of(url: &str, tenancy: Two) -> Router {
    app_with(url, Box::new(Pass), tenancy)
}

fn app_with(url: &str, auth: Box<dyn Auth>, tenancy: Two) -> Router {
    router(
        Db::new(url),
        Services {
            auth,
            tenancy: Box::new(tenancy),
            entitlements: Box::new(Anything),
            capabilities: selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    )
}

/// The owner, their namespace, and a second one they belong to.
async fn two_namespaces(pg: &mut Pg) -> (uuid::Uuid, uuid::Uuid, uuid::Uuid) {
    let (user, home) = pg
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let other = uuid::Uuid::new_v4();
    pg.exec_service(
        "insert into public.namespaces (id, name, kind, owner_user_id, plan, billing_owner, created_by) values ($1, 'Second', 'shared', $2, 'personal', $2, $2)",
        &[&other, &user],
    )
    .await
    .unwrap();
    pg.exec_service(
        "insert into public.namespace_members (namespace_id, user_id, role) values ($1, $2, 'owner')",
        &[&other, &user],
    )
    .await
    .unwrap();
    (user, home, other)
}

/// The app's calls name a namespace by header or by query; only a deployment with more than one listens.
#[tokio::test]
async fn an_api_call_acts_in_the_namespace_it_names() {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        return;
    };
    let mut pg = Pg::connect(&url).await.unwrap();
    let (user, home, other) = two_namespaces(&mut pg).await;
    let mut ids = vec![];
    for ns in [home, other] {
        let new = memr_core::NewEntry {
            kind: "person".into(),
            title: format!("Visitor {}", uuid::Uuid::new_v4()),
            ..Default::default()
        };
        ids.push(pg.add(user, ns, &new, None).await.unwrap().id);
    }
    let get = async |one: bool, id: &str, query: &str, header: Option<String>| {
        let mut req = Request::get(format!("/api/entities/{id}{query}"))
            .header(header::AUTHORIZATION, "Bearer ok");
        if let Some(h) = header {
            req = req.header("x-memr-namespace", h);
        }
        let tenancy = Two {
            user,
            home,
            other,
            one,
        };
        let r = app_of(&url, tenancy).oneshot(req.body(Body::empty()).unwrap());
        r.await.unwrap().status().as_u16()
    };
    let (here, there) = (ids[0].as_str(), ids[1].as_str());
    let (in_home, in_other) = (format!("?namespace={home}"), format!("?namespace={other}"));
    let named = Some(other.to_string());
    // naming none is home; naming the other one, either way, is there and only there
    assert_eq!(get(false, here, "", None).await, 200);
    assert_eq!(get(false, there, "", None).await, 404);
    assert_eq!(get(false, there, &in_other, None).await, 200);
    assert_eq!(get(false, here, &in_other, None).await, 404);
    assert_eq!(get(false, there, "", named.clone()).await, 200);
    // the header wins over the query
    assert_eq!(get(false, there, &in_home, named.clone()).await, 200);
    // one that is not theirs is not found, and one that is no id is a bad request
    let stranger = format!("?namespace={}", uuid::Uuid::new_v4());
    assert_eq!(get(false, here, &stranger, None).await, 404);
    assert_eq!(get(false, here, "?namespace=second", None).await, 400);
    // a deployment with one namespace takes no notice, whatever is asked
    for query in [&in_other, &stranger, "?namespace=second"] {
        assert_eq!(get(true, here, query, None).await, 200, "{query}");
    }
    assert_eq!(get(true, here, "", named.clone()).await, 200);
    assert_eq!(get(true, there, "", named).await, 404);
}

/// Signed in with a token that expires at this time (seconds since 1970).
struct Until(uuid::Uuid, Option<u64>);
#[async_trait]
impl Auth for Until {
    async fn authenticate(&self, _: &HeaderMap) -> Result<Identity, AuthError> {
        let mut claims = json!({"sub": self.0, "role": "authenticated"});
        if let Some(exp) = self.1 {
            claims["exp"] = json!(exp);
        }
        Ok(Identity {
            user: Some(self.0),
            claims: Some(claims),
        })
    }
}

/// Live updates stop when the sign-in they were opened with runs out, and go on while it has not.
#[tokio::test]
async fn the_change_stream_ends_when_the_token_does() {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        return;
    };
    let mut pg = Pg::connect(&url).await.unwrap();
    let (user, home, other) = two_namespaces(&mut pg).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let ends = async |exp: Option<u64>| {
        let tenancy = Two {
            user,
            home,
            other,
            one: false,
        };
        let app = app_with(&url, Box::new(Until(user, exp)), tenancy);
        let req = Request::get("/api/stream").body(Body::empty()).unwrap();
        let r = app.oneshot(req).await.unwrap();
        assert_eq!(r.status(), StatusCode::OK);
        let whole = axum::body::to_bytes(r.into_body(), 1 << 20);
        tokio::time::timeout(std::time::Duration::from_secs(6), whole)
            .await
            .is_ok()
    };
    let (soon, later, never) = tokio::join!(ends(Some(now + 2)), ends(Some(now + 600)), ends(None));
    assert_eq!((soon, later, never), (true, false, false));
}

/// A to-do inside an event names that event as an event in its trail, so the app links it to the event page; an event's
/// type is its lane, and the trail once linked "Christmas" as an entry that "no longer exists".
#[tokio::test]
async fn a_to_dos_trail_names_its_event_as_an_event() {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        return;
    };
    let mut pg = Pg::connect(&url).await.unwrap();
    let (user, home, other) = two_namespaces(&mut pg).await;
    let title = format!("Christmas {}", uuid::Uuid::new_v4());
    let event = memr_core::NewEntry {
        kind: "event".into(),
        title: title.clone(),
        start: Some("2026-12-25".into()),
        lane: Some("life".into()),
        source: Some("from-sam".into()),
        confidence: Some("confirmed".into()),
        ..Default::default()
    };
    let event = pg.add(user, home, &event, None).await.unwrap().id;
    let todo = memr_core::NewEntry {
        kind: "todo".into(),
        title: format!("Wrap presents {}", uuid::Uuid::new_v4()),
        parent_id: Some(event.clone()),
        ..Default::default()
    };
    let todo = pg.add(user, home, &todo, None).await.unwrap().id;
    let tenancy = Two {
        user,
        home,
        other,
        one: false,
    };
    let req = Request::get(format!("/api/tree/{}", todo.replace(':', "%3A")))
        .header(header::AUTHORIZATION, "Bearer ok")
        .body(Body::empty())
        .unwrap();
    let r = app_of(&url, tenancy).oneshot(req).await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
    let v: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        v["ancestors"],
        json!([{"id": event, "kind": "event", "name": title}])
    );
}

/// One stored photo of 800 by 400 pixels, whatever is asked for.
struct OnePhoto;
#[async_trait]
impl crate::pictures::Pictures for OnePhoto {
    async fn put(&self, _: &str, _: &[u8], _: &str) -> Result<(), String> {
        Ok(())
    }
    async fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        if path.ends_with("odd.png") {
            return Some((b"not a picture".to_vec(), "image/png".into()));
        }
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(800, 400)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        Some((png.into_inner(), "image/png".into()))
    }
    fn link(&self, path: &str, _: u64) -> String {
        path.into()
    }
    fn check(&self, _: &str, _: u64, signature: &str) -> bool {
        signature == "good"
    }
}

#[tokio::test]
async fn a_picture_file_comes_whole_or_small_and_only_by_its_link() {
    let get = async |uri: &str| {
        let services = Services {
            auth: Box::new(Pass),
            tenancy: Box::new(Nobody),
            entitlements: Box::new(Anything),
            capabilities: selfhost_capabilities(),
            pictures: Some(Box::new(OnePhoto)),
            embedder: None,
            extras: None,
        };
        let r = router(Db::new("host=127.0.0.1 port=1"), services)
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let (status, mime) = (r.status(), r.headers().get(header::CONTENT_TYPE).cloned());
        let bytes = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        (
            status,
            mime.unwrap_or_else(|| "none".parse().unwrap()),
            bytes,
        )
    };
    let width = |b: &[u8]| image::load_from_memory(b).unwrap().width();
    let (_, mime, whole) = get("/api/pictures/n/e/a.png?e=1&s=good").await;
    assert_eq!((mime.to_str().unwrap(), width(&whole)), ("image/png", 800));
    let (_, mime, small) = get("/api/pictures/n/e/a.png?e=1&s=good&size=small").await;
    assert_eq!((mime.to_str().unwrap(), width(&small)), ("image/jpeg", 240));
    // what cannot be made smaller comes as it is
    let (status, _, odd) = get("/api/pictures/n/e/odd.png?e=1&s=good&size=small").await;
    assert_eq!((status, &odd[..]), (StatusCode::OK, &b"not a picture"[..]));
    let (status, ..) = get("/api/pictures/n/e/a.png?e=1&s=bad&size=small").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

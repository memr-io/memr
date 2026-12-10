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
    assert_eq!(v, selfhost_capabilities());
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

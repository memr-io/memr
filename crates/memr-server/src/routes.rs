use crate::{AuthError, Shared, State, mcp};
use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::State as St;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use std::sync::Arc;

use crate::{Db, Services};

pub fn router(db: Db, services: Services) -> Router {
    router_with(db, services, crate::WebOptions::default())
}

/// [`router`], plus a browser's needs: sign-in, live updates and (if `viewer_dir` is set) the viewer's files.
pub fn router_with(db: Db, services: Services, web: crate::WebOptions) -> Router {
    build(db, services, web).0
}

/// What answers MCP messages that did not arrive over HTTP: the tunnel hands the relay's request frames to this, so a
/// message from Claude through the relay is answered by the same code as one to `POST /mcp`. The tunnel is already
/// authenticated by the relay and the install's key, so the caller is the install's one owner (`Identity::default()`).
#[derive(Clone)]
pub struct McpHandle(State);

impl McpHandle {
    /// A JSON-RPC message or batch in, the answer out (`Null` for a notification: nothing to say).
    pub async fn call(&self, msg: &Value) -> Value {
        let who = crate::Identity::default();
        match msg {
            Value::Array(batch) => {
                let mut out = Vec::new();
                for m in batch {
                    let a = answer(&self.0, &who, None, m).await;
                    if !a.is_null() {
                        out.push(a);
                    }
                }
                if out.is_empty() {
                    Value::Null
                } else {
                    Value::Array(out)
                }
            }
            m => answer(&self.0, &who, None, m).await,
        }
    }
}

/// [`router_with`], and a handle that answers MCP messages without HTTP (for the tunnel).
pub fn build(db: Db, services: Services, web: crate::WebOptions) -> (Router, McpHandle) {
    let state: State = Arc::new(Shared {
        db,
        svc: services,
        web: web.clone(),
    });
    let handle = McpHandle(state.clone());
    let router = Router::new()
        .route("/healthz", get(healthz))
        .route("/api/config", get(config))
        .route("/mcp", post(mcp_post).get(mcp_get))
        .merge(crate::api::routes())
        .merge(crate::api_write::routes())
        .merge(crate::update::routes())
        .merge(crate::connection::routes())
        .route("/api/pictures/{*path}", get(picture_file))
        .layer(axum::extract::DefaultBodyLimit::max(10 << 20))
        .merge(crate::web::routes(web))
        .layer(axum::middleware::from_fn(crate::api::namespace_param))
        .with_state(state);
    (router, handle)
}

/// A picture file, by a signed link (the link is the credential: it expires, and names one file).
async fn picture_file(
    St(s): St<State>,
    axum::extract::Path(path): axum::extract::Path<String>,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Response {
    let Some(store) = s.svc.pictures.as_deref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let expires = q.get("e").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    if path.contains("..") || !store.check(&path, expires, q.get("s").map_or("", String::as_str)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match store.get(&path).await {
        Some((bytes, mime)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=3600".to_string()),
                (
                    header::HeaderName::from_static("x-content-type-options"),
                    "nosniff".to_string(),
                ),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; sandbox".to_string(),
                ),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn healthz(St(s): St<State>) -> Response {
    let up = match s.db.lock().await {
        Ok(mut pg) => pg.ping().await.is_ok(),
        Err(_) => false,
    };
    if up {
        Json(json!({"status": "ok"})).into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"status": "database unavailable"})),
        )
            .into_response()
    }
}

async fn config(St(s): St<State>) -> Json<Value> {
    Json(s.svc.capabilities.clone())
}

/// MCP's optional server-to-client stream is not offered: answers come back as JSON on the POST.
async fn mcp_get() -> Response {
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")]).into_response()
}

fn rpc_error(code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": null, "error": {"code": code, "message": message}})
}

async fn mcp_post(St(s): St<State>, headers: HeaderMap, body: Bytes) -> Response {
    let who = match s.svc.auth.authenticate(&headers).await {
        Ok(w) => w,
        Err(e) => {
            let msg = match e {
                AuthError::Missing => "a bearer token is required".to_string(),
                AuthError::Invalid => "the bearer token is not valid".to_string(),
                AuthError::Rejected(why) => return (StatusCode::FORBIDDEN, why).into_response(),
            };
            return (
                StatusCode::UNAUTHORIZED,
                [(header::WWW_AUTHENTICATE, "Bearer")],
                msg,
            )
                .into_response();
        }
    };
    // the client's own session id, if it sends one (this service keeps no sessions): it only groups the usage log
    let session = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .map(str::to_string);
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(rpc_error(-32700, "parse error")),
        )
            .into_response();
    };
    let answer = match msg {
        Value::Array(batch) => {
            let mut out = Vec::new();
            for m in &batch {
                let a = answer(&s, &who, session.as_deref(), m).await;
                if !a.is_null() {
                    out.push(a);
                }
            }
            if out.is_empty() {
                Value::Null
            } else {
                Value::Array(out)
            }
        }
        m => answer(&s, &who, session.as_deref(), &m).await,
    };
    if answer.is_null() {
        return StatusCode::ACCEPTED.into_response(); // a notification: nothing to say
    }
    Json(answer).into_response()
}

/// One JSON-RPC message. Only a real tool call touches the database.
async fn answer(s: &Shared, who: &crate::Identity, session: Option<&str>, req: &Value) -> Value {
    if let Some(v) = mcp::handle_static(req) {
        return v;
    }
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let fail = |msg: String| json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": msg}});
    let listing = req.get("method").and_then(Value::as_str) == Some("tools/list");
    let mut pg = match s.db.lock().await {
        Ok(pg) => pg,
        // Which tools are listed depends on the plan, but a client that connects while the database is still coming up
        // should see the tools, not an error.
        Err(_) if listing => {
            return json!({"jsonrpc": "2.0", "id": id, "result": {"tools": mcp::all_tools()}});
        }
        Err(e) => return fail(format!("the database is unavailable: {e}")),
    };
    pg.set_claims(who.claims.clone());
    let p = match s.svc.tenancy.resolve(&mut pg, who, None).await {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    let ent = s.svc.entitlements.entitlement(&p).await;
    let mut cx = mcp::Ctx {
        pg: &mut pg,
        user: p.user,
        ns: p.ns,
        writes: ent.writes,
        pictures: s.svc.pictures.as_deref(),
        embedder: s.svc.embedder.as_deref(),
        resolver: Some(mcp::Resolver {
            tenancy: s.svc.tenancy.as_ref(),
            entitlements: s.svc.entitlements.as_ref(),
            who,
        }),
        session: session.map(str::to_string),
    };
    mcp::handle(&mut cx, req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Auth, AuthError, Entitlement, Entitlements, Identity, Principal, Tenancy,
        selfhost_capabilities,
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
}

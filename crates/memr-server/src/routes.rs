use crate::{AuthError, Shared, State, diag, mcp};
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
        .merge(crate::install::routes())
        .route("/api/pictures/{*path}", get(picture_file))
        .layer(axum::extract::DefaultBodyLimit::max(10 << 20))
        .merge(crate::web::routes(web))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            diag::api_log,
        ))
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
    let mut file = store.get(&path).await;
    // a small one for a card; one that cannot be made smaller is sent as it is
    if q.get("size").is_some_and(|v| v == "small")
        && let Some((bytes, _)) = &file
        && let Some((small, mime)) = crate::shrink::small(bytes.clone()).await
    {
        file = Some((small, mime.to_string()));
    }
    match file {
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
    let mut caps = crate::install::with_name(&s, s.svc.capabilities.clone());
    // whether a browser signs in here (the app then offers Sign out): an install whose scheme has an access token to show
    let sign_in = s.svc.auth.connect_token().await.is_some();
    if let Some(obj) = caps.as_object_mut() {
        obj.insert("sign_in".into(), json!(sign_in));
    }
    Json(caps)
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
                AuthError::Unavailable(why) => {
                    return (StatusCode::SERVICE_UNAVAILABLE, why).into_response();
                }
            };
            return (
                StatusCode::UNAUTHORIZED,
                [(header::WWW_AUTHENTICATE, "Bearer")],
                msg,
            )
                .into_response();
        }
    };
    // The session id this client was given when it connected (below), if it sends it back. This service keeps no
    // sessions, so any id is taken: it only groups the usage log.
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
    // A client that connects gets an id to send with its later calls, so chats that run at once stay apart in the usage
    // log. It starts with the client's name (cursor.<uuid>): claim_task names whoever claims after it.
    let new_session =
        (msg["method"] == "initialize" && session.is_none()).then(|| mcp::session_for(&msg));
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
    if let Some(id) = new_session {
        return ([("mcp-session-id", id)], Json(answer)).into_response();
    }
    Json(answer).into_response()
}

/// One JSON-RPC message. Only a real tool call touches the database; each one is logged (see [`crate::diag`]).
async fn answer(s: &Shared, who: &crate::Identity, session: Option<&str>, req: &Value) -> Value {
    if let Some(v) = mcp::handle_static(req) {
        return v;
    }
    let call = diag::Call::for_mcp(req, session);
    let watch = diag::Watch {
        call: call.clone(),
        db: &s.db,
    };
    let out = diag::run(call.clone(), answer_db(s, who, session, req)).await;
    call.finish(&diag::mcp_outcome(&out), watch.db);
    out
}

async fn answer_db(s: &Shared, who: &crate::Identity, session: Option<&str>, req: &Value) -> Value {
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
    let resolved = diag::timed("resolve", async {
        let p = s.svc.tenancy.resolve(&mut pg, who, None).await?;
        Ok::<_, String>((p, s.svc.entitlements.entitlement(&p).await))
    })
    .await;
    let (p, ent) = match resolved {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    let mut cx = mcp::Ctx {
        pg: &mut pg,
        user: p.user,
        ns: p.ns,
        writes: ent.writes,
        pictures: s.svc.pictures.as_deref(),
        embedder: s.svc.embedder.as_deref(),
        extras: s.svc.extras.as_deref(),
        resolver: Some(mcp::Resolver {
            tenancy: s.svc.tenancy.as_ref(),
            entitlements: s.svc.entitlements.as_ref(),
            who,
        }),
        session: session.map(str::to_string),
    };
    diag::timed("handle", mcp::handle(&mut cx, req)).await
}

#[cfg(test)]
mod tests;

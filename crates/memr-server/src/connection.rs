//! The install's connection to memr.io (activation), for Settings → memr.io. The server only routes and guards; what a
//! connection is (keys, licenses, the sign-in at memr.io) is the deployment's: see [`Connection`].
//!
//! * `GET /api/memrio` — the state (see [`Connection::status`]).
//! * `POST /api/memrio/start` — begin connecting: answers with the code and the page to approve it on.
//! * `POST /api/memrio/deactivate` `{"local_only": bool}` — tell memr.io this install is gone and forget the license.
//!
//! All three need a signed-in person; a deployment without a connection answers 404.

use crate::State;
use crate::api::ApiErr;
use async_trait::async_trait;
use axum::Json;
use axum::Router;
use axum::extract::State as St;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use serde_json::{Value, json};
use std::sync::Arc;

#[async_trait]
pub trait Connection: Send + Sync {
    /// `{available, state: none|active|grace|read_only|invalid, plan, tunnel, expires, pending: {user_code, url,
    /// expires} | null, error}` — what Settings shows.
    async fn status(&self) -> Value;
    /// Begin connecting (the same as `memrd activate`, but the person approves from this page). The answer is the new
    /// [`status`](Self::status).
    async fn start(&self) -> Result<Value, String>;
    async fn deactivate(&self, local_only: bool) -> Result<(), String>;
}

pub(crate) fn routes() -> Router<State> {
    Router::new()
        .route("/api/memrio", get(status))
        .route("/api/memrio/start", post(start))
        .route("/api/memrio/deactivate", post(deactivate))
}

async fn guard(s: &State, h: &HeaderMap) -> Result<Arc<dyn Connection>, ApiErr> {
    s.svc.auth.authenticate(h).await.map_err(|e| match e {
        crate::AuthError::Rejected(why) => ApiErr::one(StatusCode::FORBIDDEN, why),
        crate::AuthError::Missing => ApiErr::one(StatusCode::UNAUTHORIZED, "sign in first"),
        crate::AuthError::Invalid => {
            ApiErr::one(StatusCode::UNAUTHORIZED, "the credentials are not valid")
        }
    })?;
    s.web.connection.clone().ok_or_else(|| {
        ApiErr::one(
            StatusCode::NOT_FOUND,
            "this deployment has no connection to memr.io",
        )
    })
}

async fn status(St(s): St<State>, h: HeaderMap) -> Result<Json<Value>, ApiErr> {
    Ok(Json(guard(&s, &h).await?.status().await))
}

async fn start(St(s): St<State>, h: HeaderMap) -> Result<Json<Value>, ApiErr> {
    let c = guard(&s, &h).await?;
    c.start()
        .await
        .map(Json)
        .map_err(|e| ApiErr::one(StatusCode::BAD_GATEWAY, e))
}

async fn deactivate(
    St(s): St<State>,
    h: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<Value>, ApiErr> {
    // Signed in first; the body (optional) is read after, so a stranger learns nothing from how it is parsed.
    let c = guard(&s, &h).await?;
    let local = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|b| b["local_only"].as_bool())
        .unwrap_or(false);
    c.deactivate(local)
        .await
        .map_err(|e| ApiErr::one(StatusCode::BAD_GATEWAY, e))?;
    Ok(Json(json!(c.status().await)))
}

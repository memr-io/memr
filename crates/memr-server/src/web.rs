//! What a browser needs beyond the JSON API: a sign-in, the live-update stream, and the viewer's files.
//!
//! * `GET /login` (a small page), `POST /login {"token": "..."}` sets the session cookie, `POST /logout` clears it. The
//!   cookie is HttpOnly and SameSite=Strict, so other sites cannot make the browser send it; what it holds is up to
//!   [`Auth::login`].
//! * `GET /api/stream`: server-sent events. A `change` event whenever the latest change number moves (the viewer then
//!   re-reads), so a second tab or Claude's own writes show up without a reload.
//! * `GET /` and the viewer's assets, from a directory (the viewer's non-hosted build). The page itself needs a session;
//!   without one it redirects to `/login`. The assets hold nothing private.

use crate::State;
use axum::Json;
use axum::Router;
use axum::extract::State as St;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use futures_util::stream;
use serde_json::{Value, json};
use std::convert::Infallible;
use std::path::PathBuf;
use std::time::Duration;
use tower_http::services::ServeDir;

pub const COOKIE: &str = "memr_session";
const LOGIN_PAGE: &str = include_str!("login.html");

/// Optional extras for a deployment that serves the viewer itself.
#[derive(Default, Clone)]
pub struct WebOptions {
    /// The viewer's built files (`index.html`, `app.js`, ...). Without it only the API is served.
    pub viewer_dir: Option<PathBuf>,
}

pub(crate) fn routes(opts: WebOptions) -> Router<State> {
    let mut r = Router::new()
        .route("/login", get(login_page).post(login))
        .route("/logout", post(logout))
        .route("/api/stream", get(stream_changes));
    if let Some(dir) = opts.viewer_dir {
        // The page needs a session; the files beside it (script, styles, logo) do not.
        r = r
            .route("/", get(index_page))
            .route("/index.html", get(index_page))
            .fallback_service(ServeDir::new(dir));
    }
    r
}

async fn login_page() -> Html<&'static str> {
    Html(LOGIN_PAGE)
}

async fn login(St(s): St<State>, Json(body): Json<Value>) -> Response {
    let secret = body["token"].as_str().unwrap_or("");
    match s.svc.auth.login(secret).await {
        Some(value) => {
            let cookie =
                format!("{COOKIE}={value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000");
            ([(header::SET_COOKIE, cookie)], Json(json!({"ok": true}))).into_response()
        }
        None => {
            tokio::time::sleep(Duration::from_millis(500)).await; // slows guessing; the token is 256 bits anyway
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"problems": ["That token is not right."]})),
            )
                .into_response()
        }
    }
}

async fn logout() -> Response {
    let cookie = format!("{COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    ([(header::SET_COOKIE, cookie)], Json(json!({"ok": true}))).into_response()
}

/// The viewer's page, for someone who is signed in.
async fn index_page(St(s): St<State>, headers: HeaderMap) -> Response {
    match s.svc.auth.authenticate(&headers).await {
        Ok(_) => {}
        Err(crate::AuthError::Rejected(why)) => {
            return (StatusCode::FORBIDDEN, why).into_response();
        }
        Err(_) => return Redirect::to("/login").into_response(),
    }
    let Some(dir) = s.web.viewer_dir.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match tokio::fs::read(dir.join("index.html")).await {
        Ok(b) => {
            let mut r = Html(b).into_response();
            r.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            r
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Server-sent events: `change` whenever the newest change number moves. Polls the database every two seconds.
async fn stream_changes(St(s): St<State>, headers: HeaderMap) -> Response {
    let who = match crate::api::who(&s, &headers).await {
        Ok((_, u, ns)) => (u, ns),
        Err(e) => return e.into_response(),
    };
    let events = stream::unfold(
        (s, who, None::<i64>, true),
        |(s, who, last, first)| async move {
            if !first {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            let now = match s.db.lock().await {
                Ok(mut pg) => pg
                    .recent_changes(who.0, who.1, 1, None, None)
                    .await
                    .ok()
                    .and_then(|v| v[0]["change"].as_i64()),
                Err(_) => None,
            };
            let event = match (last, now) {
                (Some(a), Some(b)) if a != b => {
                    Some(Event::default().event("change").data(b.to_string()))
                }
                _ => None,
            };
            let last = now.or(last);
            Some((event, (s, who, last, false)))
        },
    );
    // Polls that found nothing new say nothing (the keep-alive covers the silence).
    let events = futures_util::StreamExt::filter_map(events, |e| {
        std::future::ready(e.map(Ok::<Event, Infallible>))
    });
    let sse = Sse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)));
    sse.into_response()
}

//! What a browser needs beyond the JSON API: a sign-in, the live-update stream, and the viewer's files.
//!
//! * `GET /setup` (the first-run wizard, only while [`Auth::setup_needed`]) and `POST /setup {"code", "password"}`.
//! * `GET /api/connect` (signed in only): the bearer token for MCP clients, for Settings → Connect.
//! * `GET /login` (a small page), `POST /login {"token": "..."}` sets the session cookie, `POST /logout` clears it. The
//!   cookie is HttpOnly and SameSite=Strict, so other sites cannot make the browser send it; what it holds is up to
//!   [`Auth::login`].
//! * `GET /api/stream`: server-sent events. A `change` event whenever the latest change number moves (the viewer then
//!   re-reads), so a second tab or Claude's own writes show up without a reload.
//! * `GET /` and the viewer's assets, from a directory (the viewer's non-hosted build). The page itself needs a session;
//!   without one it redirects to `/login`. The assets hold nothing private.
//! * `GET /next/...`: the new app (`app/`, React Native for the web) while it replaces the viewer, from `next/` in the same
//!   directory. Its page needs a session like `/`; any address under `/next/` without a file extension is a screen of
//!   that app, so it gets `next/index.html` and the app's router takes it from there.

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
const SETUP_PAGE: &str = include_str!("setup.html");

/// Optional extras for a deployment that serves the viewer itself.
#[derive(Default, Clone)]
pub struct WebOptions {
    /// The viewer's built files (`index.html`, `app.js`, ...). Without it only the API is served.
    pub viewer_dir: Option<PathBuf>,
    /// Looks for newer releases and asks the updater for them (self-hosted only; see `update.rs`). Without it the
    /// `/api/updates` routes answer 404.
    pub updates: Option<std::sync::Arc<crate::update::Updates>>,
    /// The install's connection to memr.io (activation), for Settings. Without it the `/api/memrio` routes answer 404.
    pub connection: Option<std::sync::Arc<dyn crate::Connection>>,
    /// The install's name, shown as the app's title (self-hosted only; see `install.rs`). Without it `/api/config` has no
    /// `name` and `PUT /api/install/name` answers 404.
    pub install: Option<std::sync::Arc<crate::InstallName>>,
}

pub(crate) fn routes(opts: WebOptions) -> Router<State> {
    let mut r = Router::new()
        .route("/setup", get(setup_page).post(setup))
        .route("/login", get(login_page).post(login))
        .route("/logout", post(logout))
        .route("/api/connect", get(connect))
        .route("/api/stream", get(stream_changes));
    if let Some(dir) = opts.viewer_dir {
        // The page needs a session; the files beside it (script, styles, logo) do not.
        r = r
            .route("/", get(index_page))
            .route("/index.html", get(index_page))
            .route("/next", get(|| async { Redirect::permanent("/next/") }))
            .route("/next/", get(next_page))
            .route("/next/{*rest}", get(next_page))
            .fallback_service(ServeDir::new(dir));
    }
    r
}

async fn login_page(St(s): St<State>) -> Response {
    if s.svc.auth.setup_needed().await {
        return Redirect::to("/setup").into_response();
    }
    Html(LOGIN_PAGE).into_response()
}

fn session_cookie(value: &str) -> String {
    format!("{COOKIE}={value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000")
}

/// The wizard, while the install has no password yet; afterwards the way in is the sign-in page.
async fn setup_page(St(s): St<State>) -> Response {
    if !s.svc.auth.setup_needed().await {
        return Redirect::to("/login").into_response();
    }
    Html(SETUP_PAGE).into_response()
}

async fn setup(St(s): St<State>, Json(body): Json<Value>) -> Response {
    if !s.svc.auth.setup_needed().await {
        return (
            StatusCode::CONFLICT,
            Json(json!({"problems": ["This install is already set up. Sign in instead."]})),
        )
            .into_response();
    }
    let code = body["code"].as_str().unwrap_or("");
    let password = body["password"].as_str().unwrap_or("");
    match s.svc.auth.setup(code, password).await {
        Ok(done) => (
            [(header::SET_COOKIE, session_cookie(&done.session))],
            Json(json!({"ok": true, "token": done.token})),
        )
            .into_response(),
        Err(why) => {
            tokio::time::sleep(Duration::from_millis(500)).await; // slows guessing the code
            (StatusCode::BAD_REQUEST, Json(json!({"problems": [why]}))).into_response()
        }
    }
}

async fn login(St(s): St<State>, Json(body): Json<Value>) -> Response {
    let secret = body["password"]
        .as_str()
        .or_else(|| body["token"].as_str())
        .unwrap_or("");
    match s.svc.auth.login(secret).await {
        Some(value) => (
            [(header::SET_COOKIE, session_cookie(&value))],
            Json(json!({"ok": true})),
        )
            .into_response(),
        None => {
            tokio::time::sleep(Duration::from_millis(500)).await; // slows guessing; the token is 256 bits anyway
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"problems": ["That is not right."]})),
            )
                .into_response()
        }
    }
}

/// What a person needs to point an MCP client at this install: its bearer token (the address the browser already knows).
/// Only for someone signed in; never cached.
async fn connect(St(s): St<State>, headers: HeaderMap) -> Response {
    if let Err(e) = s.svc.auth.authenticate(&headers).await {
        return match e {
            crate::AuthError::Rejected(why) => (StatusCode::FORBIDDEN, why).into_response(),
            crate::AuthError::Unavailable(why) => {
                (StatusCode::SERVICE_UNAVAILABLE, why).into_response()
            }
            _ => StatusCode::UNAUTHORIZED.into_response(),
        };
    }
    let Some(token) = s.svc.auth.connect_token().await else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"problems": ["This install has no access token to show."]})),
        )
            .into_response();
    };
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"token": token})),
    )
        .into_response()
}

async fn logout() -> Response {
    let cookie = format!("{COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    ([(header::SET_COOKIE, cookie)], Json(json!({"ok": true}))).into_response()
}

/// The viewer's page, for someone who is signed in.
async fn index_page(St(s): St<State>, headers: HeaderMap) -> Response {
    signed_in_page(&s, &headers, "index.html").await
}

/// The new app under `/next/`: a file (a name with an extension: scripts, images, the favicon) comes from `next/` like any
/// asset; every other address is one of the app's screens and gets its page.
async fn next_page(St(s): St<State>, headers: HeaderMap, req: axum::extract::Request) -> Response {
    let rest = req.uri().path().trim_start_matches("/next/").to_string();
    if !is_next_asset(&rest) {
        return signed_in_page(&s, &headers, "next/index.html").await;
    }
    let Some(dir) = s.web.viewer_dir.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let (mut parts, body) = req.into_parts();
    let Ok(uri) = format!("/{rest}").parse() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    parts.uri = uri;
    let req = axum::extract::Request::from_parts(parts, body);
    match ServeDir::new(dir.join("next")).try_call(req).await {
        Ok(r) => r.map(axum::body::Body::new),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Whether a path under `/next/` names a file of the app rather than one of its screens: its last segment has an extension
/// (`_expo/static/js/web/entry-ab12.js`, `favicon.ico`). The app's addresses never do, and `index.html` is the page itself.
pub(crate) fn is_next_asset(rest: &str) -> bool {
    let last = rest.rsplit('/').next().unwrap_or("");
    last != "index.html" && last.rfind('.').is_some_and(|i| i > 0 && i + 1 < last.len())
}

/// A page of the viewer (`file`, relative to its directory), for someone who is signed in.
async fn signed_in_page(s: &State, headers: &HeaderMap, file: &str) -> Response {
    match s.svc.auth.authenticate(headers).await {
        Ok(_) => {}
        Err(crate::AuthError::Rejected(why)) => {
            return (StatusCode::FORBIDDEN, why).into_response();
        }
        // A sign-in page would not help: the person may well be signed in.
        Err(crate::AuthError::Unavailable(why)) => {
            return (StatusCode::SERVICE_UNAVAILABLE, why).into_response();
        }
        Err(_) => {
            let to = if s.svc.auth.setup_needed().await {
                "/setup"
            } else {
                "/login"
            };
            return Redirect::to(to).into_response();
        }
    }
    let Some(dir) = s.web.viewer_dir.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match tokio::fs::read(dir.join(file)).await {
        Ok(b) => {
            let mut r = Html(b).into_response();
            r.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            r
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Whether the token these claims came from is past its `exp`. Claims with none (or no claims at all) do not expire.
fn expired(claims: Option<&Value>, now: f64) -> bool {
    claims
        .and_then(|c| c["exp"].as_f64())
        .is_some_and(|exp| exp <= now)
}

fn unix_now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64())
}

/// Server-sent events: `change` whenever the newest change number moves. Polls the database every two seconds.
/// The stream ends when the sign-in it was opened with does, and the browser, reconnecting, has to show a current one.
async fn stream_changes(St(s): St<State>, headers: HeaderMap) -> Response {
    let who = match crate::api::who(&s, &headers).await {
        Ok((pg, u, ns)) => (u, ns, pg.claims().cloned()),
        Err(e) => return e.into_response(),
    };
    let events = stream::unfold(
        (s, who, None::<i64>, true),
        |(s, who, last, first)| async move {
            if !first {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            if expired(who.2.as_ref(), unix_now()) {
                return None;
            }
            let now = match s.db.lock().await {
                Ok(mut pg) => {
                    pg.set_claims(who.2.clone());
                    pg.recent_changes(who.0, who.1, 1, None, None)
                        .await
                        .ok()
                        .and_then(|v| v[0]["change"].as_i64())
                }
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

#[cfg(test)]
mod tests {
    use super::is_next_asset;

    #[test]
    fn next_asset_or_screen() {
        for asset in [
            "_expo/static/js/web/entry-ab12.js",
            "favicon.ico",
            "assets/node_modules/expo-router/assets/file.19ee.png",
            "metadata.json",
        ] {
            assert!(is_next_asset(asset), "{asset}");
        }
        for screen in [
            "",
            "tasks",
            "notes/project:phone-app",
            "index.html",
            ".hidden",
            "trailing.",
        ] {
            assert!(!is_next_asset(screen), "{screen}");
        }
    }
}

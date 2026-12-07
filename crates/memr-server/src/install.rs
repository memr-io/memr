//! The name a self-hosted install goes by: shown as the app's title (the header and the browser tab) instead of the
//! default. Unset, the app says "memr".
//!
//! It lives in `install.json` in the home directory (beside `updates.json`, on the same volume as the install key), so it
//! survives restarts and upgrades and needs nothing from the database. The service keeps it as plain text: the app puts it
//! on the page as text, never as markup.
//!
//! `GET /api/config` carries it as `name` (null when unset). `PUT /api/install/name {"name": "..."}` sets it (sign-in
//! needed; an empty name goes back to the default) and answers `{"name": ...}`. Without an [`InstallName`] (hosted) the
//! config has no `name` and the route answers 404.

use crate::State;
use crate::api::ApiErr;
use axum::Json;
use axum::Router;
use axum::extract::State as St;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::put;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The longest name, in characters. Long enough for "Kyle's notes on the home server", short enough for a header.
pub const MAX_CHARS: usize = 60;
const FILE: &str = "install.json";

/// Where the install's name is kept.
pub struct InstallName {
    home: PathBuf,
}

impl InstallName {
    /// `home`: the service's home directory (where `install.json` lives).
    pub fn new(home: &Path) -> Self {
        Self {
            home: home.to_path_buf(),
        }
    }

    /// The name, or `None` when none was given (or the file is unreadable: the default is always safe to show).
    pub fn get(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.home.join(FILE)).ok()?;
        let v: Value = serde_json::from_str(&text).ok()?;
        clean(v["name"].as_str()?).ok().flatten()
    }

    /// Check and store a name; an empty one clears it. Answers what is now stored.
    pub fn set(&self, raw: &str) -> Result<Option<String>, String> {
        let name = clean(raw)?;
        let path = self.home.join(FILE);
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, json!({ "name": name }).to_string())
            .and_then(|_| std::fs::rename(&tmp, &path))
            .map_err(|e| format!("could not save the name: {e}"))?;
        Ok(name)
    }
}

/// The rules for a name: surrounding space is dropped and every run of whitespace inside becomes one space; control and
/// formatting characters (bidi overrides, zero-width marks) are refused, as are names over [`MAX_CHARS`]. Empty means
/// "no name". Anything else is kept as typed, `<` and `&` included: escaping is the job of whoever renders it.
pub fn clean(raw: &str) -> Result<Option<String>, String> {
    let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Ok(None);
    }
    if name.chars().any(invisible) {
        return Err("The name can't contain control or invisible characters.".into());
    }
    if name.chars().count() > MAX_CHARS {
        return Err(format!("The name can be at most {MAX_CHARS} characters."));
    }
    Ok(Some(name))
}

/// Control characters, and the format characters that can hide or reorder text (Unicode category Cf, the common ones).
fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{00AD}' | '\u{061C}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}')
}

/// `/api/config`, with the install's name added when this deployment has one to give.
pub(crate) fn with_name(s: &State, mut config: Value) -> Value {
    if let (Some(n), Some(obj)) = (s.web.install.as_ref(), config.as_object_mut()) {
        obj.insert("name".into(), json!(n.get()));
    }
    config
}

pub(crate) fn routes() -> Router<State> {
    Router::new().route("/api/install/name", put(set_name))
}

async fn set_name(
    St(s): St<State>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiErr> {
    s.svc.auth.authenticate(&h).await.map_err(|e| match e {
        crate::AuthError::Rejected(why) => ApiErr::one(StatusCode::FORBIDDEN, why),
        crate::AuthError::Missing => ApiErr::one(StatusCode::UNAUTHORIZED, "sign in first"),
        crate::AuthError::Invalid => {
            ApiErr::one(StatusCode::UNAUTHORIZED, "the credentials are not valid")
        }
    })?;
    let n =
        s.web.install.as_ref().ok_or_else(|| {
            ApiErr::one(StatusCode::NOT_FOUND, "this deployment has no install name")
        })?;
    let raw = match &body["name"] {
        Value::String(t) => t.as_str(),
        Value::Null => "",
        _ => {
            return Err(ApiErr::one(
                StatusCode::BAD_REQUEST,
                "say {\"name\": \"...\"} (empty for the default)",
            ));
        }
    };
    clean(raw).map_err(|e| ApiErr::one(StatusCode::BAD_REQUEST, e))?;
    let name = n
        .set(raw)
        .map_err(|e| ApiErr::one(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(json!({ "name": name })))
}

#[cfg(test)]
mod tests;

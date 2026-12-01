//! "Is there a newer release?" Only when a person presses the button in Settings → About (`POST /api/update-check`): the
//! service never looks by itself. It asks the public image registry (ghcr.io) which version tags `memr-io/memrd` has, and
//! says whether the newest is newer than this build. Nothing about the install is sent: an anonymous registry token, then
//! the tag list. The service cannot replace itself; the answer tells the person the commands.

use crate::State;
use crate::api::{ApiErr, who};
use axum::Json;
use axum::Router;
use axum::extract::State as St;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use serde_json::{Value, json};
use std::time::Duration;

const REGISTRY: &str = "https://ghcr.io";
const IMAGE: &str = "memr-io/memrd";

pub(crate) fn routes() -> Router<State> {
    Router::new().route("/api/update-check", post(check))
}

/// `1.2.3` as numbers; anything else (`latest`, `dev`, `1.2.3-rc1`) is not a release.
fn release(tag: &str) -> Option<(u64, u64, u64)> {
    let mut p = tag.split('.');
    let v = (
        p.next()?.parse().ok()?,
        p.next()?.parse().ok()?,
        p.next()?.parse().ok()?,
    );
    p.next().is_none().then_some(v)
}

/// The newest release among a registry's tags.
pub(crate) fn newest(tags: &[String]) -> Option<String> {
    tags.iter()
        .filter_map(|t| release(t).map(|v| (v, t)))
        .max()
        .map(|(_, t)| t.clone())
}

pub(crate) fn is_newer(latest: &str, current: &str) -> bool {
    matches!((release(latest), release(current)), (Some(l), Some(c)) if l > c)
}

fn fetch_tags(registry: &str) -> Result<Vec<String>, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .build()
        .into();
    let token: Value = agent
        .get(&format!("{registry}/token?scope=repository:{IMAGE}:pull"))
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    let token = token["token"]
        .as_str()
        .ok_or("the registry gave no token")?;
    let list: Value = agent
        .get(&format!("{registry}/v2/{IMAGE}/tags/list"))
        .header("Authorization", &format!("Bearer {token}"))
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    Ok(list["tags"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|t| t.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default())
}

async fn check(St(s): St<State>, h: HeaderMap) -> Result<Json<Value>, ApiErr> {
    who(&s, &h).await?; // signed in, like everything under /api
    let tags = tokio::task::spawn_blocking(|| fetch_tags(REGISTRY))
        .await
        .map_err(|e| ApiErr::one(StatusCode::BAD_GATEWAY, e.to_string()))?
        .map_err(|e| {
            ApiErr::one(
                StatusCode::BAD_GATEWAY,
                format!("Couldn't reach the registry: {e}"),
            )
        })?;
    let current = env!("CARGO_PKG_VERSION");
    let latest = newest(&tags);
    let update = latest.as_deref().is_some_and(|l| is_newer(l, current));
    Ok(Json(
        json!({"current": current, "latest": latest, "update_available": update}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(t: &[&str]) -> Vec<String> {
        t.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn newest_is_numeric_and_ignores_non_releases() {
        assert_eq!(
            newest(&tags(&[
                "latest",
                "0.1.2",
                "0.1.10",
                "0.1.9",
                "dev",
                "0.2.0-rc1"
            ])),
            Some("0.1.10".into())
        );
        assert_eq!(newest(&tags(&["latest"])), None);
    }

    #[test]
    fn only_a_higher_release_is_an_update() {
        assert!(is_newer("0.1.4", "0.1.3"));
        assert!(!is_newer("0.1.3", "0.1.3"));
        assert!(!is_newer("0.1.2", "0.1.3"));
        assert!(!is_newer("latest", "0.1.3"));
    }
}

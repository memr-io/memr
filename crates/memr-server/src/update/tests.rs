// Tests read best as one story each, so they may be long.
#![allow(clippy::too_many_lines, clippy::cognitive_complexity)]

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

/// A directory standing in for the home directory and the one shared with the updater.
fn dirs(tag: &str) -> (PathBuf, PathBuf) {
    let base =
        std::env::temp_dir().join(format!("memr-upd-{tag}-{}-{}", std::process::id(), now()));
    let (home, handoff) = (base.join("home"), base.join("updates"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&handoff).unwrap();
    (home, handoff)
}

fn beat(handoff: &Path, ts: u64, state: &str, last: Option<(&str, &str)>) {
    let last = last.map_or(
        Value::Null,
        |(r, v)| json!({"result": r, "version": v, "message": "m", "at": ts}),
    );
    std::fs::write(
        handoff.join("status.json"),
        json!({"ts": ts, "state": state, "last": last}).to_string(),
    )
    .unwrap();
}

fn knows(u: &Updates, latest: &str) {
    u.inner.lock().unwrap().latest = Some(latest.into());
}

#[test]
fn auto_is_off_until_asked_and_survives_a_restart() {
    let (home, handoff) = dirs("auto");
    let u = Updates::new(&home, Some(&handoff), "0.1.7");
    assert!(!u.auto());
    u.set_auto(true).unwrap();
    assert!(Updates::new(&home, Some(&handoff), "0.1.7").auto());
    u.set_auto(false).unwrap();
    assert!(!Updates::new(&home, Some(&handoff), "0.1.7").auto());
}

#[test]
fn auto_upgrade_asks_once_and_only_when_it_can() {
    let (home, handoff) = dirs("ask");
    let u = Updates::new(&home, Some(&handoff), "0.1.7");
    knows(&u, "0.1.8");
    beat(&handoff, 1000, "idle", None);
    // off by default: nothing happens even though everything else is ready
    assert_eq!(u.auto_upgrade(1010), None);
    u.set_auto(true).unwrap();
    // no updater heartbeat for a long time: not running
    assert_eq!(u.auto_upgrade(1000 + HEARTBEAT_FRESH + 1), None);
    assert!(!handoff.join("request").exists());
    // running: asks, once
    assert_eq!(u.auto_upgrade(1010), Some("0.1.8".into()));
    assert_eq!(
        std::fs::read_to_string(handoff.join("request")).unwrap(),
        "0.1.8\n"
    );
    assert_eq!(u.auto_upgrade(1011), None, "a request is already waiting");
    // the updater picks it up and works; no second request while it does
    std::fs::remove_file(handoff.join("request")).unwrap();
    beat(&handoff, 1020, "upgrading", None);
    assert_eq!(u.auto_upgrade(1021), None);
}

#[test]
fn nothing_to_ask_for_when_up_to_date() {
    let (home, handoff) = dirs("uptodate");
    let u = Updates::new(&home, Some(&handoff), "0.1.8");
    u.set_auto(true).unwrap();
    beat(&handoff, 1000, "idle", None);
    knows(&u, "0.1.8");
    assert_eq!(u.auto_upgrade(1001), None);
    knows(&u, "0.1.7");
    assert_eq!(u.auto_upgrade(1001), None);
}

#[test]
fn a_failed_upgrade_is_not_retried_automatically_until_a_newer_release() {
    let (home, handoff) = dirs("failed");
    let u = Updates::new(&home, Some(&handoff), "0.1.7");
    u.set_auto(true).unwrap();
    knows(&u, "0.1.8");
    beat(&handoff, 1000, "idle", Some(("rolled_back", "0.1.8")));
    assert_eq!(u.auto_upgrade(1001), None);
    // a newer release is a new try
    knows(&u, "0.1.9");
    assert_eq!(u.auto_upgrade(1001), Some("0.1.9".into()));
}

/// A heartbeat that also reports the versions of the updater and the database image.
fn beat_versions(handoff: &Path, ts: u64, updater: &str, db: &str, last: Option<(&str, &str)>) {
    let last = last.map_or(
        Value::Null,
        |(r, v)| json!({"result": r, "version": v, "message": "", "at": ts}),
    );
    std::fs::write(
        handoff.join("status.json"),
        json!({"ts": ts, "state": "idle", "updater": updater, "db": db, "last": last}).to_string(),
    )
    .unwrap();
}

#[test]
fn an_updater_or_database_behind_the_service_asks_for_the_running_version() {
    let (home, handoff) = dirs("behind");
    let u = Updates::new(&home, Some(&handoff), "0.1.15");
    u.set_auto(true).unwrap();
    knows(&u, "0.1.15");
    // everything on the same version, or versions not known: nothing to do
    beat_versions(&handoff, 1000, "0.1.15", "0.1.15", None);
    assert_eq!(u.auto_upgrade(1001), None);
    beat_versions(&handoff, 1000, "unknown", "", None);
    assert_eq!(u.auto_upgrade(1001), None);
    assert_eq!(u.view(1001)["stack_behind"], false);
    // the updater (or the database image) is older: ask for the running version, once
    beat_versions(&handoff, 1000, "0.1.13", "0.1.13", None);
    assert_eq!(u.view(1001)["stack_behind"], true);
    assert_eq!(u.view(1001)["versions"]["updater"], "0.1.13");
    assert_eq!(u.auto_upgrade(1001), Some("0.1.15".into()));
    assert_eq!(u.auto_upgrade(1002), None, "a request is already waiting");
    // a try that failed is not repeated by itself
    std::fs::remove_file(handoff.join("request")).unwrap();
    beat_versions(
        &handoff,
        1010,
        "0.1.13",
        "0.1.15",
        Some(("failed", "0.1.15")),
    );
    assert_eq!(u.auto_upgrade(1011), None);
    // and a newer release goes first
    knows(&u, "0.1.16");
    assert_eq!(u.auto_upgrade(1011), Some("0.1.16".into()));
}

#[test]
fn upgrade_now_also_catches_the_updater_up() {
    let (home, handoff) = dirs("catchup");
    let u = Updates::new(&home, Some(&handoff), "0.1.15");
    knows(&u, "0.1.15");
    beat_versions(&handoff, 1000, "0.1.13", "0.1.15", None);
    assert_eq!(u.wanted().as_deref(), Some("0.1.15"));
    beat_versions(&handoff, 1000, "0.1.15", "0.1.15", None);
    assert_eq!(u.wanted(), None);
}

#[test]
fn view_says_what_the_app_needs() {
    let (home, handoff) = dirs("view");
    let u = Updates::new(&home, Some(&handoff), "0.1.7");
    let v = u.view(1000);
    assert_eq!(v["update_available"], false);
    assert_eq!(v["auto"], false);
    assert_eq!(v["upgrader"]["configured"], true);
    assert_eq!(v["upgrader"]["available"], false, "no heartbeat yet");
    knows(&u, "0.1.8");
    beat(&handoff, 1000, "idle", Some(("done", "0.1.7")));
    let v = u.view(1010);
    assert_eq!(v["latest"], "0.1.8");
    assert_eq!(v["update_available"], true);
    assert_eq!(v["upgrader"]["available"], true);
    assert_eq!(v["upgrader"]["busy"], false);
    assert_eq!(v["upgrader"]["last"]["result"], "done");
    beat(&handoff, 1000, "upgrading", None);
    let v = u.view(1100);
    assert_eq!(v["upgrader"]["busy"], true);
    assert_eq!(v["upgrader"]["compose_missing"], Value::Null);
    std::fs::write(
        handoff.join("status.json"),
        json!({"ts": 1000, "state": "idle", "compose_missing": "SSL_CERT_DIR"}).to_string(),
    )
    .unwrap();
    assert_eq!(u.view(1010)["upgrader"]["compose_missing"], "SSL_CERT_DIR");
    // not configured at all: a clone, `cargo run`, hosted
    let none = Updates::new(&home, Some(&handoff.join("nope")), "0.1.7");
    assert_eq!(none.view(1000)["upgrader"]["configured"], false);
    assert_eq!(none.view(1000)["upgrader"]["available"], false);
}

#[test]
fn only_a_release_number_can_be_requested() {
    let (home, handoff) = dirs("req");
    let u = Updates::new(&home, Some(&handoff), "0.1.7");
    assert!(u.request("0.1.8; rm -rf /").is_err());
    assert!(u.request("latest").is_err());
    assert!(!handoff.join("request").exists());
    assert!(u.request("0.1.8").is_ok());
}

/// A tiny registry on a local port: the token request, then the tag list.
async fn fake_registry(tags: &'static [&'static str]) -> String {
    let app = Router::new()
        .route("/token", get(|| async { Json(json!({"token": "t"})) }))
        .route(
            "/v2/memr-io/memrd/tags/list",
            get(move |h: HeaderMap| async move {
                if h.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer t") {
                    return (StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                (
                    StatusCode::OK,
                    Json(json!({"name": "memr-io/memrd", "tags": tags})),
                )
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    format!("http://{addr}")
}

#[tokio::test(flavor = "multi_thread")]
async fn looking_remembers_the_newest_release_and_the_tick_asks_for_it() {
    let (home, handoff) = dirs("look");
    let reg = fake_registry(&["latest", "0.1.7", "0.1.9", "0.1.8", "dev"]).await;
    let u = Updates::with_registry(&home, Some(&handoff), "0.1.7", &reg);
    u.set_auto(true).unwrap();
    beat(&handoff, now(), "idle", None);
    u.tick(now()).await; // next_check is 0: a look is due
    let v = u.view(now());
    assert_eq!(v["latest"], "0.1.9");
    assert_eq!(v["update_available"], true);
    assert!(v["checked_at"].as_u64().is_some());
    assert_eq!(
        std::fs::read_to_string(handoff.join("request")).unwrap(),
        "0.1.9\n"
    );
    // the next look is hours away
    assert!(u.inner.lock().unwrap().next_check >= now() + EVERY);
}

/// ghcr.io lists a hundred tags at a time, oldest first, and links to the next page: the newest release is on the last one.
#[tokio::test(flavor = "multi_thread")]
async fn the_newest_release_is_found_on_a_later_page() {
    let (home, handoff) = dirs("pages");
    let app = Router::new()
        .route("/token", get(|| async { Json(json!({"token": "t"})) }))
        .route(
            "/v2/memr-io/memrd/tags/list",
            get(|h: HeaderMap, uri: axum::http::Uri| async move {
                assert_eq!(h["authorization"], "Bearer t");
                let q = uri.query().unwrap_or_default();
                let (tags, next) = if q.contains("last=0.3.6") {
                    (json!(["0.3.7"]), None)
                } else if q.contains("last=0.3.5") {
                    (json!(["0.3.6"]), Some("0.3.6"))
                } else {
                    (json!(["latest", "0.3.4", "0.3.5"]), Some("0.3.5"))
                };
                let mut out = HeaderMap::new();
                if let Some(last) = next {
                    let link =
                        format!("</v2/memr-io/memrd/tags/list?last={last}&n=100>; rel=\"next\"");
                    out.insert("link", link.parse().unwrap());
                }
                (out, Json(json!({"tags": tags})))
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let reg = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let u = Updates::with_registry(&home, Some(&handoff), "0.3.5", &reg);
    u.look(now()).await.unwrap();
    assert_eq!(u.view(now())["latest"], "0.3.7");
    assert_eq!(u.view(now())["update_available"], true);
}

#[test]
fn only_this_registrys_tag_list_is_followed() {
    let list = "/v2/memr-io/memrd/tags/list?last=a&n=100";
    let next = |url: &str, rel: &str| next_page(&format!("<{url}>; rel={rel}"), REGISTRY);
    assert_eq!(next(list, "\"next\"").as_deref(), Some(list));
    assert_eq!(
        next(&format!("{REGISTRY}{list}"), "next").as_deref(),
        Some(list)
    );
    assert_eq!(next(list, "\"prev\""), None);
    assert_eq!(next(&format!("https://example.com{list}"), "next"), None);
    assert_eq!(next("/v2/other/image/tags/list?n=1", "next"), None);
    assert_eq!(next_page("nonsense", REGISTRY), None);
}

/// Against the real registry (needs the network): `cargo test -p memr-server real_registry -- --ignored --nocapture`.
#[test]
#[ignore = "needs the network"]
fn the_real_registry_lists_past_its_first_page() {
    let tags = fetch_tags(REGISTRY).unwrap();
    println!("{} tags, newest {:?}", tags.len(), newest(&tags));
    assert!(tags.len() > PAGE);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mirror_without_a_token_endpoint_works() {
    let (home, handoff) = dirs("mirror");
    let app = Router::new().route(
        "/v2/memr-io/memrd/tags/list",
        get(|| async { Json(json!({"tags": ["0.2.0", "0.1.7"]})) }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let reg = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let u = Updates::with_registry(&home, Some(&handoff), "0.1.7", &reg);
    u.look(now()).await.unwrap();
    assert_eq!(u.view(now())["latest"], "0.2.0");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unreachable_registry_is_reported_and_retried_sooner() {
    let (home, handoff) = dirs("down");
    let u = Updates::with_registry(&home, Some(&handoff), "0.1.7", "http://127.0.0.1:1");
    assert!(u.look(5000).await.is_err());
    let v = u.view(5000);
    assert!(v["check_error"].as_str().unwrap().contains("registry"));
    assert_eq!(v["latest"], Value::Null);
    assert_eq!(u.inner.lock().unwrap().next_check, 5000 + RETRY);
}

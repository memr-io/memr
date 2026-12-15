use super::*;
use crate::{
    Auth, AuthError, Db, Entitlement, Entitlements, Identity, Principal, Services, Tenancy,
    WebOptions, router_with, selfhost_capabilities,
};
use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, header};
use memr_pg::Pg;
use std::sync::Arc;
use tower::ServiceExt;

fn home(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let d = std::env::temp_dir().join(format!("memr-name-{tag}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn clean_trims_collapses_and_keeps_markup_as_text() {
    assert_eq!(
        clean("  Home   notes \t").unwrap(),
        Some("Home notes".into())
    );
    assert_eq!(clean("").unwrap(), None);
    assert_eq!(clean(" \n ").unwrap(), None);
    // escaping is the renderer's job: the text is kept as typed
    assert_eq!(
        clean("<b>Kyle</b> & co").unwrap(),
        Some("<b>Kyle</b> & co".into())
    );
    assert_eq!(clean("Café 日記").unwrap(), Some("Café 日記".into()));
}

#[test]
fn clean_refuses_hidden_characters_and_long_names() {
    assert!(clean("a\u{0007}b").is_err());
    assert!(clean("abc\u{202E}def").is_err()); // right-to-left override
    assert!(clean("a\u{200B}b").is_err()); // zero-width space
    assert!(clean(&"x".repeat(MAX_CHARS)).is_ok());
    assert!(clean(&"x".repeat(MAX_CHARS + 1)).is_err());
    // characters, not bytes
    assert!(clean(&"é".repeat(MAX_CHARS)).is_ok());
}

#[test]
fn set_survives_a_new_instance_and_empty_clears() {
    let h = home("persist");
    assert_eq!(InstallName::new(&h).get(), None);
    assert_eq!(
        InstallName::new(&h).set(" Basement  box ").unwrap(),
        Some("Basement box".into())
    );
    // a restart reads the file again
    assert_eq!(InstallName::new(&h).get(), Some("Basement box".into()));
    assert!(InstallName::new(&h).set("bad\u{0000}").is_err());
    assert_eq!(InstallName::new(&h).get(), Some("Basement box".into()));
    assert_eq!(InstallName::new(&h).set("").unwrap(), None);
    assert_eq!(InstallName::new(&h).get(), None);
}

#[test]
fn a_broken_or_hand_edited_file_falls_back_to_the_default() {
    let h = home("broken");
    std::fs::write(h.join(FILE), "not json").unwrap();
    assert_eq!(InstallName::new(&h).get(), None);
    std::fs::write(
        h.join(FILE),
        json!({"name": "evil\u{202E}name"}).to_string(),
    )
    .unwrap();
    assert_eq!(InstallName::new(&h).get(), None);
    std::fs::write(h.join(FILE), r#"{"name": "  Fine  "}"#).unwrap();
    assert_eq!(InstallName::new(&h).get(), Some("Fine".into()));
}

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
    async fn connect_token(&self) -> Option<String> {
        Some("ok".into())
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

/// A router with no database; `home` set means a self-hosted install with a name file there.
fn app(home: Option<&Path>) -> Router {
    router_with(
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
        WebOptions {
            install: home.map(|h| Arc::new(InstallName::new(h))),
            ..Default::default()
        },
    )
}

async fn send(app: Router, req: Request<Body>) -> (StatusCode, Value) {
    let r = app.oneshot(req).await.unwrap();
    let status = r.status();
    let bytes = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn config() -> Request<Body> {
    Request::get("/api/config").body(Body::empty()).unwrap()
}

fn put_name(body: Value, token: Option<&str>) -> Request<Body> {
    let mut r = Request::put("/api/install/name").header(header::CONTENT_TYPE, "application/json");
    if let Some(t) = token {
        r = r.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    r.body(Body::from(body.to_string())).unwrap()
}

#[tokio::test]
async fn config_carries_the_name_and_put_sets_it() {
    let h = home("route");
    let (s, v) = send(app(Some(&h)), config()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["mode"], "selfhost");
    assert!(v.as_object().unwrap().contains_key("name"));
    assert_eq!(v["name"], Value::Null);

    let (s, v) = send(
        app(Some(&h)),
        put_name(json!({"name": "  Kyle's <memr> "}), Some("ok")),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["name"], "Kyle's <memr>");

    // a new router (a restart) still has it
    let (_, v) = send(app(Some(&h)), config()).await;
    assert_eq!(v["name"], "Kyle's <memr>");

    let (s, v) = send(app(Some(&h)), put_name(json!({"name": null}), Some("ok"))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["name"], Value::Null);
    let (_, v) = send(app(Some(&h)), config()).await;
    assert_eq!(v["name"], Value::Null);
}

#[tokio::test]
async fn put_needs_a_sign_in_and_a_good_name() {
    let h = home("guard");
    let (s, _) = send(app(Some(&h)), put_name(json!({"name": "x"}), None)).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _) = send(app(Some(&h)), put_name(json!({"name": "x"}), Some("bad"))).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, v) = send(
        app(Some(&h)),
        put_name(json!({"name": "x".repeat(MAX_CHARS + 1)}), Some("ok")),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["problems"][0].as_str().unwrap().contains("at most"));
    let (s, _) = send(app(Some(&h)), put_name(json!({"name": 5}), Some("ok"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(InstallName::new(&h).get(), None);
}

#[tokio::test]
async fn without_an_install_name_config_is_unchanged_and_put_is_404() {
    let (_, v) = send(app(None), config()).await;
    let mut want = selfhost_capabilities();
    want["sign_in"] = json!(true); // this Auth has an access token, so a browser signs in
    assert_eq!(v, want);
    let (s, _) = send(app(None), put_name(json!({"name": "x"}), Some("ok"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

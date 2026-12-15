use super::*;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use memr_server::{Db, Services};
use serde_json::{Value, json};
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct Fake(std::sync::Mutex<Vec<String>>);

#[async_trait]
impl memr_server::Connection for Fake {
    async fn status(&self) -> Value {
        json!({"available": true, "state": "none", "pending": null, "error": null})
    }
    async fn start(&self) -> Result<Value, String> {
        self.0.lock().unwrap().push("start".into());
        Ok(
            json!({"available": true, "state": "none", "pending": {"user_code": "ABCD-1234", "url": "u", "expires": 1}, "error": null}),
        )
    }
    async fn deactivate(&self, local_only: bool) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .push(format!("deactivate {local_only}"));
        Ok(())
    }
}

fn app(connection: Option<std::sync::Arc<dyn memr_server::Connection>>) -> axum::Router {
    memr_server::router_with(
        Db::new("host=127.0.0.1 port=1 user=x".to_string()),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
        memr_server::WebOptions {
            connection,
            ..Default::default()
        },
    )
}

async fn call(
    app: &axum::Router,
    method: &str,
    path: &str,
    signed_in: bool,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut b = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if signed_in {
        b = b.header("authorization", format!("Bearer {TOKEN}"));
    }
    let r = app
        .clone()
        .oneshot(
            b.body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                .unwrap(),
        )
        .await
        .unwrap();
    let st = r.status();
    let bytes = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    (st, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn the_memrio_routes_need_a_person_and_a_connection() {
    let fake = std::sync::Arc::new(Fake(Default::default()));
    let with = app(Some(fake.clone()));
    for (m, p) in [
        ("GET", "/api/memrio"),
        ("POST", "/api/memrio/start"),
        ("POST", "/api/memrio/deactivate"),
    ] {
        assert_eq!(
            call(&with, m, p, false, None).await.0,
            StatusCode::UNAUTHORIZED,
            "{m} {p}"
        );
    }
    assert!(
        fake.0.lock().unwrap().is_empty(),
        "nothing ran for a stranger"
    );
    let (st, v) = call(&with, "GET", "/api/memrio", true, None).await;
    assert_eq!((st, v["state"].as_str()), (StatusCode::OK, Some("none")));
    let (_, v) = call(&with, "POST", "/api/memrio/start", true, None).await;
    assert_eq!(v["pending"]["user_code"], "ABCD-1234");
    assert_eq!(
        call(
            &with,
            "POST",
            "/api/memrio/deactivate",
            true,
            Some(json!({"local_only": true}))
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&with, "POST", "/api/memrio/deactivate", true, None)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        *fake.0.lock().unwrap(),
        ["start", "deactivate true", "deactivate false"]
    );
    // an install with no key (never initialised) has no connection
    let without = app(None);
    assert_eq!(
        call(&without, "GET", "/api/memrio", true, None).await.0,
        StatusCode::NOT_FOUND
    );
}

use super::*;
use crate::mcp::{Ctx, handle};
use memr_pg::Pg;
use serde_json::{Value, json};

/// A stand-in model: a bag of words in 384 buckets, with "physician" meaning "doctor", so a query can match an entry by
/// meaning without sharing a keyword with it.
struct Fake;
impl Embeds for Fake {
    fn model(&self) -> &str {
        "gte-small"
    }
    fn embed(&self, text: &str) -> Result<String, String> {
        let mut v = [0f32; 384];
        for w in text
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
        {
            let w = if w == "physician" { "doctor" } else { w };
            let h = w
                .bytes()
                .fold(7u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64));
            v[(h % 384) as usize] += 1.0;
        }
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        Ok(format!(
            "[{}]",
            v.iter()
                .map(|x| (x / n).to_string())
                .collect::<Vec<_>>()
                .join(",")
        ))
    }
}

async fn call(cx: &mut Ctx<'_>, name: &str, args: Value) -> Value {
    let r = handle(cx, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}})).await;
    assert_ne!(r["result"]["isError"], true, "{r}");
    serde_json::from_str(r["result"]["content"][0]["text"].as_str().unwrap_or("null"))
        .unwrap_or(Value::Null)
}

#[test]
fn no_model_or_empty_query_means_keyword_only() {
    assert!(query_vector(None, "anything").is_none());
    assert!(query_vector(Some(&Fake), "   ").is_none());
    assert!(
        query_vector(Some(&Fake), "doctor")
            .unwrap()
            .starts_with('[')
    );
}

/// The worker, as the service's low-privilege role, embeds what the database queued, and search then finds an entry by
/// meaning. Skipped without MEMR_TEST_PG and MEMR_TEST_PG_APP (db/test.sh sets both).
#[tokio::test]
async fn worker_embeds_and_search_finds_by_meaning() {
    let (Ok(admin), Ok(app)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    let (user, ns) = pg
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let tag = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: Some(&Fake),
        extras: None,
        resolver: None,
        session: None,
    };
    let added = call(
        &mut cx,
        "add",
        json!({"kind": "note", "name": format!("Doctor visit {tag}"), "detail": "annual checkup"}),
    )
    .await;
    let id = added["id"].as_str().unwrap().to_string();

    // Before the worker runs there is no vector: the keyword leg alone cannot see "physician".
    let q = format!("physician visit {tag} annual checkup note");
    let before = call(&mut cx, "search", json!({"query": q})).await;
    assert!(
        before["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["id"] != id.as_str()),
        "{before}"
    );

    let worker: Arc<dyn Embeds> = Arc::new(Fake);
    let db = Db::new(app);
    let mut queued = false;
    let mut stored = 0;
    for _ in 0..100 {
        stored += step(&db, &worker, &mut queued).await.unwrap();
        let now = call(&mut cx, "search", json!({"query": q})).await;
        if now["results"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == id.as_str())
        {
            break;
        }
    }
    assert!(stored >= 1, "the worker stored nothing");

    let after = call(&mut cx, "search", json!({"query": q})).await;
    let hit = after["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id.as_str());
    assert!(hit.is_some(), "not found by meaning: {after}");
}

//! Search by meaning. Hosted memr.io turns each entry's text into a 384-number vector (the gte-small model) and stores it
//! in `public.embedding`; a search embeds the query the same way and asks `search_entries` for keyword and meaning matches
//! fused. This module is the self-hosted side of that contract.
//!
//! * [`Embeds`]: the seam. The binary supplies a model (`memrd` uses `memr-embed`); tests supply a fake.
//! * [`query_vector`]: the query as Postgres vector text, or none (keyword-only search) when no model is ready.
//! * [`run_worker`]: drains the `embedding_jobs` queue the database fills on every write (`embedding_claim`, then
//!   `embedding_store`), as hosted's embed function does, and queues entries that have no current vector.

use crate::Db;
use std::sync::Arc;
use std::time::Duration;

/// Something that turns text into a vector, as Postgres `vector` text (`[0.1,0.2,...]`).
pub trait Embeds: Send + Sync {
    /// The model's name, stored with each vector (`embedding.model`; hosted's is `gte-small`).
    fn model(&self) -> &str;
    /// Blocking and CPU-bound. `Err` when there is no model yet (still downloading) or it failed on this text.
    fn embed(&self, text: &str) -> Result<String, String>;
}

/// The query's vector for `search_entries(.., p_query_vec)`; none means keyword-only (no model yet, or an empty query).
pub fn query_vector(e: Option<&dyn Embeds>, q: &str) -> Option<String> {
    let q = q.trim();
    if q.is_empty() {
        return None;
    }
    e?.embed(q).ok()
}

struct Job {
    msg_id: i64,
    ns: uuid::Uuid,
    entry: String,
    model: String,
    hash: String,
    content: String,
}

/// How long the worker waits when the queue is empty, or when it cannot do anything (no model, no database).
const IDLE: Duration = Duration::from_secs(5);

/// Drains the embedding queue until the process ends. `url` is the same database the service uses (through the `selfhost.embedding_*` functions: the
/// service's role is not hosted's service role). Failures are logged and retried: a job a claim handed out
/// reappears after `embedding.claim_seconds`, and is archived after `embedding.max_attempts`.
pub async fn run_worker(url: String, embedder: Arc<dyn Embeds>) {
    let db = Db::new(url);
    let mut queued = false;
    loop {
        match step(&db, &embedder, &mut queued).await {
            Ok(0) => tokio::time::sleep(IDLE).await,
            Ok(_) => {}
            Err(e) => {
                eprintln!("embeddings: {e}");
                tokio::time::sleep(IDLE).await;
            }
        }
    }
}

/// One batch. Returns how many entries it stored.
async fn step(db: &Db, embedder: &Arc<dyn Embeds>, queued: &mut bool) -> Result<usize, String> {
    // Entries written before the model was ready (or before this worker existed) have no job: queue them once per start.
    if !*queued {
        let mut pg = db.lock().await.map_err(|e| e.to_string())?;
        let n: Vec<serde_json::Value> = pg
            .json_rows_service("select to_jsonb(selfhost.embedding_enqueue_missing())", &[])
            .await
            .map_err(|e| e.to_string())?;
        if let Some(n) = n.first().and_then(|v| v.as_i64()).filter(|n| *n > 0) {
            eprintln!("embeddings: {n} entries queued");
        }
        *queued = true;
    }
    // `embedding_claim` drops jobs that need nothing (the entry is gone, or already has this text's vector) and may return
    // none although more wait behind them: keep asking before calling the queue empty.
    let mut jobs = Vec::new();
    for _ in 0..50 {
        let mut pg = db.lock().await.map_err(|e| e.to_string())?;
        let rows = pg
            .json_rows_service("select to_jsonb(r) from selfhost.embedding_claim() r", &[])
            .await
            .map_err(|e| e.to_string())?;
        jobs = rows
            .iter()
            .filter_map(|r| {
                Some(Job {
                    msg_id: r["msg_id"].as_i64()?,
                    ns: r["namespace_id"].as_str()?.parse().ok()?,
                    entry: r["entry_id"].as_str()?.to_string(),
                    model: r["model"].as_str()?.to_string(),
                    hash: r["text_hash"].as_str()?.to_string(),
                    content: r["content"].as_str()?.to_string(),
                })
            })
            .collect::<Vec<_>>();
        if !jobs.is_empty() {
            break;
        }
    }
    let mut stored = 0;
    for j in jobs {
        if j.model != embedder.model() {
            eprintln!(
                "embeddings: {} wants model {}, this install has {}",
                j.entry,
                j.model,
                embedder.model()
            );
            continue;
        }
        let e = embedder.clone();
        let text = j.content.clone();
        let vec = match tokio::task::spawn_blocking(move || e.embed(&text)).await {
            Ok(Ok(v)) => v,
            Ok(Err(e)) => return Err(format!("{}: {e}", j.entry)),
            Err(e) => return Err(format!("{}: {e}", j.entry)),
        };
        let mut pg = db.lock().await.map_err(|e| e.to_string())?;
        pg.exec_service(
            "select selfhost.embedding_store($1::bigint, $2::uuid, $3::text, $4::text, $5::text, $6::text)",
            &[&j.msg_id, &j.ns, &j.entry, &j.model, &j.hash, &vec],
        )
        .await
        .map_err(|e| e.to_string())?;
        stored += 1;
    }
    Ok(stored)
}

#[cfg(test)]
mod tests {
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
            resolver: None,
            session: None,
        };
        let added = call(&mut cx, "add", json!({"kind": "note", "name": format!("Doctor visit {tag}"), "detail": "annual checkup"})).await;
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
}

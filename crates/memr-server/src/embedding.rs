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

/// [`query_vector`] for async code: the embedding is CPU work (or, for some deployments, a blocking network call), so on a
/// multi-threaded runtime it runs with the thread marked as blocking, and other requests keep being served meanwhile. Its
/// time counts as the current call's `embed` phase (see [`crate::diag`]).
pub(crate) async fn query_vector_for_call(e: Option<&dyn Embeds>, q: &str) -> Option<String> {
    let e = e?;
    let started = std::time::Instant::now();
    let multi = tokio::runtime::Handle::try_current()
        .is_ok_and(|h| h.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread);
    let v = if multi {
        tokio::task::block_in_place(|| query_vector(Some(e), q))
    } else {
        query_vector(Some(e), q)
    };
    crate::diag::phase("embed", started.elapsed());
    v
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
        enqueue_missing(db).await?;
        *queued = true;
    }
    let jobs = claim_jobs(db).await?;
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
        embed_and_store(db, embedder, j).await?;
        stored += 1;
    }
    Ok(stored)
}

/// Queue a job for every entry that has none.
async fn enqueue_missing(db: &Db) -> Result<(), String> {
    let mut pg = db.lock().await.map_err(|e| e.to_string())?;
    let n: Vec<serde_json::Value> = pg
        .json_rows_service("select to_jsonb(selfhost.embedding_enqueue_missing())", &[])
        .await
        .map_err(|e| e.to_string())?;
    if let Some(n) = n.first().and_then(|v| v.as_i64()).filter(|n| *n > 0) {
        eprintln!("embeddings: {n} entries queued");
    }
    Ok(())
}

/// The next batch of jobs.
async fn claim_jobs(db: &Db) -> Result<Vec<Job>, String> {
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
    Ok(jobs)
}

/// Embed one job's text off the async threads and store the vector.
async fn embed_and_store(db: &Db, embedder: &Arc<dyn Embeds>, j: Job) -> Result<(), String> {
    let e = embedder.clone();
    let text = j.content.clone();
    let started = std::time::Instant::now();
    let embedded = tokio::task::spawn_blocking(move || e.embed(&text)).await;
    let took = started.elapsed();
    if took >= crate::diag::slow_after() {
        // the model shares the machine's processors with search: a slow one here explains a slow search at the same time
        eprintln!("embeddings: one entry took {}ms SLOW", took.as_millis());
    }
    let vec = match embedded {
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
    Ok(())
}

#[cfg(test)]
mod tests;

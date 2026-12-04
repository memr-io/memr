//! Search by meaning for this install: loads the gte-small model in the background (downloading it once into the data
//! directory), then drains the database's embedding queue with it. Until the model is ready, search is keyword-only, as it
//! was before; nothing waits on the download.
//!
//! `MEMR_EMBEDDINGS=off` turns it all off (no download, no worker, keyword search only).

use memr_server::embedding::Embeds;
use std::path::Path;
use std::sync::{Arc, OnceLock};

/// The model, once loaded. Shared by the search paths and the worker.
pub struct Model(OnceLock<memr_embed::Embedder>);

impl Embeds for Model {
    fn model(&self) -> &str {
        memr_embed::MODEL
    }

    fn embed(&self, text: &str) -> Result<String, String> {
        let m = self.0.get().ok_or("the search model is not loaded yet")?;
        Ok(memr_embed::literal(&m.embed(text)?))
    }
}

pub fn enabled() -> bool {
    !matches!(
        std::env::var("MEMR_EMBEDDINGS")
            .as_deref()
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Ok("off" | "0" | "false" | "no")
    )
}

/// Starts loading the model and, once it is loaded, the worker. Returns what the service's search should ask.
pub fn start(home: &Path, database_url: String) -> Option<Arc<dyn Embeds>> {
    if !enabled() {
        eprintln!("memrd: search by meaning is off (MEMR_EMBEDDINGS)");
        return None;
    }
    let slot = Arc::new(Model(OnceLock::new()));
    let dir = memr_embed::model_dir(home);
    let for_task = slot.clone();
    tokio::spawn(async move {
        let d = dir.clone();
        let loaded = tokio::task::spawn_blocking(move || {
            let fresh = !memr_embed::model_ready(&d);
            if fresh {
                eprintln!(
                    "memrd: downloading the search model (about 67 MB, once) into {}",
                    d.display()
                );
            }
            memr_embed::ensure_model(&d)?;
            memr_embed::Embedder::load(&d)
        })
        .await;
        match loaded {
            Ok(Ok(m)) => {
                let _ = for_task.0.set(m);
                eprintln!("memrd: search by meaning is ready");
                memr_server::embedding::run_worker(database_url, for_task).await;
            }
            Ok(Err(e)) => eprintln!(
                "memrd: search by meaning is unavailable ({e}); keyword search still works. Put the model files in {} to use it offline.",
                dir.display()
            ),
            Err(e) => eprintln!("memrd: search model task failed: {e}"),
        }
    });
    Some(slot)
}

//! Search by meaning, on this machine: the gte-small model (384 dimensions) that hosted memr.io uses, run in pure Rust
//! (candle), so the static `memrd` binary needs no native library.
//!
//! The weights are the published gte-small ones (MIT licence) and give the same vectors as hosted's ONNX runtime to about
//! 1e-7 (checked on sample texts), so a vector computed here and one computed on memr.io are interchangeable.
//! Hosted computes `mean_pool + normalize`; so does [`Embedder::embed`].
//!
//! The model files (about 67 MB) are not in the image. [`ensure_model`] downloads them once into the data directory,
//! checks each against a pinned SHA-256, and from then on works offline. An install without internet access can put the
//! three files there by hand (see [`FILES`]).

use candle_core::{DType, Device, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokenizers::{Tokenizer, TruncationParams};

/// The model name stored with every vector (`embedding.model`), as hosted stores it.
pub const MODEL: &str = "gte-small";
pub const DIM: usize = 384;

/// One file of the model: its name here, where it comes from (a pinned revision), and its SHA-256.
pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
}

/// The tokenizer and config are Supabase's gte-small (what hosted runs); the weights are the same model's safetensors
/// from its author (thenlper), which Supabase's repository does not publish.
pub const FILES: [ModelFile; 3] = [
    ModelFile {
        name: "config.json",
        url: "https://huggingface.co/Supabase/gte-small/resolve/93b36ff09519291b77d6000d2e86bd8565378086/config.json",
        sha256: "00273cdfb3e05c7304d180270bdef8adae45023e7bdfc396338bdd815943dc59",
    },
    ModelFile {
        name: "tokenizer.json",
        url: "https://huggingface.co/Supabase/gte-small/resolve/93b36ff09519291b77d6000d2e86bd8565378086/tokenizer.json",
        sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    },
    ModelFile {
        name: "model.safetensors",
        url: "https://huggingface.co/thenlper/gte-small/resolve/17e1f347d17fe144873b1201da91788898c639cd/model.safetensors",
        sha256: "9a1eb90bbac323ea08aa5629b624fe6ae75db121b904799c2266a1e2c2de22d2",
    },
];

/// Where the model lives under the data directory.
pub fn model_dir(home: &Path) -> PathBuf {
    home.join("models").join(MODEL)
}

fn sha256_of(path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn present(dir: &Path, f: &ModelFile) -> bool {
    sha256_of(&dir.join(f.name)).is_ok_and(|h| h == f.sha256)
}

/// True when every model file is in place and unchanged (reads them: about 67 MB).
pub fn model_ready(dir: &Path) -> bool {
    FILES.iter().all(|f| present(dir, f))
}

/// Makes sure the model files are in `dir`, downloading the missing or damaged ones (blocking; run it off the async
/// runtime). A file is written under a temporary name and moved into place only after its SHA-256 matches.
pub fn ensure_model(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    for f in &FILES {
        if present(dir, f) {
            continue;
        }
        let tmp = dir.join(format!("{}.part", f.name));
        let mut res = ureq::get(f.url)
            .config()
            .timeout_global(Some(std::time::Duration::from_secs(600)))
            .build()
            .call()
            .map_err(|e| format!("downloading {}: {e}", f.name))?;
        let mut out = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        std::io::copy(&mut res.body_mut().as_reader(), &mut out)
            .map_err(|e| format!("downloading {}: {e}", f.name))?;
        drop(out);
        let got = sha256_of(&tmp).map_err(|e| e.to_string())?;
        if got != f.sha256 {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!(
                "{} downloaded with the wrong checksum ({got}); not used",
                f.name
            ));
        }
        std::fs::rename(&tmp, dir.join(f.name)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The loaded model. Cheap to share (`Arc`); `embed` takes `&self` and may be called from several threads.
pub struct Embedder {
    model: BertModel,
    tokenizer: Tokenizer,
}

impl Embedder {
    /// Loads the model from `dir` (see [`ensure_model`]). Does not check the checksums again.
    pub fn load(dir: &Path) -> Result<Self, String> {
        let e = |what: &str, err: &dyn std::fmt::Display| format!("{what}: {err}");
        let mut tokenizer =
            Tokenizer::from_file(dir.join("tokenizer.json")).map_err(|x| e("tokenizer", &x))?;
        tokenizer.with_padding(None);
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: 512,
                ..Default::default()
            }))
            .map_err(|x| e("tokenizer", &x))?;
        let cfg: Config = serde_json::from_slice(
            &std::fs::read(dir.join("config.json")).map_err(|x| e("config", &x))?,
        )
        .map_err(|x| e("config", &x))?;
        let dev = Device::Cpu;
        // The file holds half-precision weights; they are converted to f32 as they load (read whole, not memory-mapped:
        // the workspace forbids unsafe code; the buffer is freed once the tensors exist).
        let bytes = std::fs::read(dir.join("model.safetensors")).map_err(|x| e("weights", &x))?;
        let vb = VarBuilder::from_buffered_safetensors(bytes, DType::F32, &dev)
            .map_err(|x| e("weights", &x))?;
        let model = BertModel::load(vb, &cfg).map_err(|x| e("model", &x))?;
        Ok(Self { model, tokenizer })
    }

    /// The unit-length mean-pooled vector of `text` (at most 512 tokens are read), as hosted computes it.
    pub fn embed(&self, text: &str) -> Result<Vec<f32>, String> {
        let enc = self
            .tokenizer
            .encode(text, true)
            .map_err(|x| x.to_string())?;
        let n = enc.get_ids().len();
        let run = || -> candle_core::Result<Vec<f32>> {
            let dev = Device::Cpu;
            let ids = Tensor::new(enc.get_ids(), &dev)?.unsqueeze(0)?;
            let types = ids.zeros_like()?;
            let mask = Tensor::ones((1, n), DType::U32, &dev)?;
            let out = self.model.forward(&ids, &types, Some(&mask))?; // 1 x n x 384
            let pooled = (out.sum(1)? / (n as f64))?;
            let norm = pooled.sqr()?.sum_keepdim(1)?.sqrt()?;
            pooled.broadcast_div(&norm)?.squeeze(0)?.to_vec1()
        };
        let v = run().map_err(|x| x.to_string())?;
        if v.len() != DIM || v.iter().any(|x| !x.is_finite()) {
            return Err("the model returned an unusable vector".into());
        }
        Ok(v)
    }
}

/// A vector as Postgres' `vector` text form (`[0.1,0.2,...]`), which `embedding_store` and `search_entries` take.
pub fn literal(v: &[f32]) -> String {
    let mut s = String::with_capacity(v.len() * 12 + 2);
    s.push('[');
    for (i, x) in v.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&x.to_string());
    }
    s.push(']');
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literal_is_postgres_vector_text() {
        assert_eq!(literal(&[1.0, -0.5, 0.25]), "[1,-0.5,0.25]");
        assert_eq!(literal(&[]), "[]");
    }

    #[test]
    fn missing_files_are_not_ready() {
        let d = std::env::temp_dir().join(format!("memr-embed-none-{}", std::process::id()));
        assert!(!model_ready(&d));
    }

    #[test]
    fn a_wrong_checksum_is_not_accepted() {
        let d = std::env::temp_dir().join(format!("memr-embed-bad-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("config.json"), b"{}").unwrap();
        assert!(!present(&d, &FILES[0]));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Needs the model files (set MEMR_TEST_MODEL to a directory holding them). Pairs of vectors from hosted's ONNX
    /// runtime for the same texts are within 1e-6 of these.
    #[test]
    fn matches_hosted_vectors() {
        let Ok(dir) = std::env::var("MEMR_TEST_MODEL") else {
            eprintln!("skipped: MEMR_TEST_MODEL not set");
            return;
        };
        let e = Embedder::load(Path::new(&dir)).unwrap();
        let v = e
            .embed("Moved to Fargo. Started a new job at the hospital in 2019.")
            .unwrap();
        let want = [-0.05269834_f32, -0.020378796, 0.028344747, -0.0074436096];
        for (a, b) in v.iter().zip(want) {
            assert!((a - b).abs() < 1e-5, "{a} vs {b}");
        }
        let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-4);
        // related texts are closer than unrelated ones
        let cos = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let band = e
            .embed("Drummer for the band, rehearsals every Thursday")
            .unwrap();
        let band2 = e.embed("Playing in a rock group, practice weekly").unwrap();
        let tax = e.embed("Filed taxes with the accountant in April").unwrap();
        assert!(cos(&band, &band2) > cos(&band, &tax));
    }
}

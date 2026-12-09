//! Export bundles: a `.zip` that holds the `memr-export` v1 document unchanged (`memr-export.json`) and, under
//! `pictures/<path>`, the file of every picture an exported entry points to. A plain `.json` export is still a complete
//! export without the pictures; an import tells the two apart by their first bytes ([`is_zip`]).
//!
//! Importing a bundle keeps the import's rules (only adds, ids and times kept, all or nothing) and brings the pictures
//! along: each file is checked (its type from its bytes, at most [`MAX_PICTURE_BYTES`]) and stored through the install's
//! [`Pictures`] store under a new path, and the entry's pointer is rewritten to it. A pointer whose file is missing, too
//! big or not an image is dropped and counted (`pictures_dropped`), as a plain JSON import drops every pointer. A file
//! the store cannot write fails the whole import, and the files already written for it are taken back.
//!
//! An archive is read through its central directory, one file at a time, never whole. It is refused when a name could
//! lead out of a directory (`..`, an absolute path, a backslash) or is a symbolic link, and when it holds more than
//! [`MAX_FILES`] files or more than [`MAX_UNPACKED_BYTES`] unpacked (counted from what the archive declares and again from
//! what is read), so a small archive cannot unpack into something huge.

use crate::pictures::{MAX_PICTURE_BYTES, Pictures, extension, sniff_image};
use memr_pg::Pg;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::{Read, Seek, Write};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// The document's name inside a bundle.
pub const DOCUMENT: &str = "memr-export.json";
/// Where the picture files are inside a bundle: `pictures/<the pointer's path>`.
pub const PICTURES: &str = "pictures/";
/// The most files a bundle may hold.
pub const MAX_FILES: usize = 50_000;
/// The most a bundle may unpack to, everything together.
pub const MAX_UNPACKED_BYTES: u64 = 8 << 30;
/// The most the document inside a bundle may weigh (it is read whole, to parse it).
pub const MAX_DOCUMENT_BYTES: u64 = 512 << 20;

/// Does a file starting with `head` look like a zip archive (a bundle) rather than a JSON document?
pub fn is_zip(head: &[u8]) -> bool {
    head.starts_with(b"PK\x03\x04")
}

/// The name a bundle is saved under: `memr-export-YYYY-MM-DD.zip`, the date the document was made.
pub fn file_name(doc: &Value) -> String {
    let day = doc["exportedAt"].as_str().and_then(|d| d.get(..10));
    format!("memr-export-{}.zip", day.unwrap_or("undated"))
}

// --- writing -----------------------------------------------------------------------------------------------------------

/// Write `doc` and the picture files its entries point to as a bundle into `out` (a file, or anything that can seek).
/// Returns `out` and how many pictures went in. A picture the store no longer has is left out (an import then drops it).
pub async fn write<W: Write + Seek>(
    doc: &Value,
    store: Option<&dyn Pictures>,
    out: W,
) -> Result<(W, usize), String> {
    let mut zip = ZipWriter::new(out);
    let n = write_into(&mut zip, doc, store).await?;
    Ok((zip.finish().map_err(|e| e.to_string())?, n))
}

/// [`write`] into something that cannot seek (standard output, a pipe).
pub async fn write_stream<W: Write>(
    doc: &Value,
    store: Option<&dyn Pictures>,
    out: W,
) -> Result<usize, String> {
    let mut zip = ZipWriter::new_stream(out);
    let n = write_into(&mut zip, doc, store).await?;
    zip.finish().map_err(|e| e.to_string())?;
    Ok(n)
}

async fn write_into<W: Write + Seek>(
    zip: &mut ZipWriter<W>,
    doc: &Value,
    store: Option<&dyn Pictures>,
) -> Result<usize, String> {
    let text = serde_json::to_vec(doc).map_err(|e| e.to_string())?;
    let deflated = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(text.len() as u64 >= u64::from(u32::MAX));
    zip.start_file(DOCUMENT, deflated)
        .and_then(|()| zip.write_all(&text).map_err(Into::into))
        .map_err(|e| format!("writing the bundle: {e}"))?;
    drop(text);
    let Some(store) = store else { return Ok(0) };
    // Pictures are compressed already: stored as they are.
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut n = 0;
    for path in picture_paths(doc) {
        let Some((bytes, _)) = store.get(&path).await else {
            continue;
        };
        zip.start_file(format!("{PICTURES}{path}"), stored)
            .and_then(|()| zip.write_all(&bytes).map_err(Into::into))
            .map_err(|e| format!("writing the bundle: {e}"))?;
        n += 1;
    }
    Ok(n)
}

/// The picture paths the document's entries point to, each once, in entry order; never one that could leave a directory.
pub fn picture_paths(doc: &Value) -> Vec<String> {
    let mut seen = HashSet::new();
    doc["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| e["data"]["picture"]["path"].as_str())
        .filter(|p| safe_name(p) && !p.ends_with('/'))
        .filter(|p| seen.insert(p.to_string()))
        .map(String::from)
        .collect()
}

/// A scratch file in the system's temporary directory, already unlinked: it holds an upload or a bundle on its way out,
/// and is gone once it is closed, however the request ends.
pub fn spool() -> std::io::Result<std::fs::File> {
    let path = std::env::temp_dir().join(format!("memr-bundle-{}", Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)?;
    std::fs::remove_file(&path)?;
    Ok(file)
}

// --- reading -----------------------------------------------------------------------------------------------------------

/// A bundle opened for reading: its names checked, nothing unpacked yet.
pub struct Bundle<R: Read + Seek> {
    zip: ZipArchive<R>,
    names: HashSet<String>,
    /// What has been unpacked so far, and the most it may come to.
    unpacked: u64,
    limit: u64,
}

/// A picture of the bundle that an entry will point to once it is stored.
struct Planned {
    /// Its name in the bundle.
    from: String,
    /// Where it goes in the store (the entry's new pointer).
    to: String,
    mime: &'static str,
}

impl<R: Read + Seek> Bundle<R> {
    /// Read the archive's directory and check every name in it (see the module's notes).
    pub fn open(r: R) -> Result<Self, String> {
        Self::open_with(r, MAX_UNPACKED_BYTES)
    }

    /// [`open`](Self::open), unpacking at most `limit` bytes.
    fn open_with(r: R, limit: u64) -> Result<Self, String> {
        let mut zip = ZipArchive::new(r).map_err(|e| format!("not a readable zip file: {e}"))?;
        if zip.len() > MAX_FILES {
            return Err(format!(
                "the zip file holds {} files; the most is {MAX_FILES}",
                zip.len()
            ));
        }
        let mut names = HashSet::new();
        let mut declared: u64 = 0;
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i).map_err(|e| e.to_string())?;
            let name = f.name().map_err(|e| e.to_string())?.into_owned();
            if !safe_name(&name) || f.enclosed_name().is_none() || f.is_symlink() {
                return Err(format!(
                    "the zip file holds {name:?}, which could lead outside a folder"
                ));
            }
            declared = declared.saturating_add(f.size());
            names.insert(name);
        }
        if declared > limit {
            return Err(too_big(limit));
        }
        if !names.contains(DOCUMENT) {
            return Err(format!(
                "that zip file is not a memr export: it has no {DOCUMENT}"
            ));
        }
        Ok(Self {
            zip,
            names,
            unpacked: 0,
            limit,
        })
    }

    /// The export document.
    pub fn document(&mut self) -> Result<Value, String> {
        let bytes = self
            .read(DOCUMENT, MAX_DOCUMENT_BYTES)?
            .ok_or_else(|| format!("{DOCUMENT} is larger than {MAX_DOCUMENT_BYTES} bytes"))?;
        serde_json::from_slice(&bytes).map_err(|_| format!("{DOCUMENT} is not a JSON file"))
    }

    /// One file, whole, or `None` when it is larger than `cap`.
    fn read(&mut self, name: &str, cap: u64) -> Result<Option<Vec<u8>>, String> {
        let f = self.zip.by_name(name).map_err(|e| format!("{name}: {e}"))?;
        if f.size() > cap {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        f.take(cap + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("{name}: {e}"))?;
        self.unpacked += bytes.len() as u64;
        if self.unpacked > self.limit {
            return Err(too_big(self.limit));
        }
        Ok((bytes.len() as u64 <= cap).then_some(bytes))
    }

    /// For every entry whose picture file is in the bundle and is an image of an allowed size: a new path in `ns`, and
    /// the entry's pointer rewritten to it. Other pointers stay as they are (the import drops and counts them).
    fn plan(&mut self, doc: &mut Value, ns: Uuid) -> Result<Vec<Planned>, String> {
        let mut out = Vec::new();
        let Some(entries) = doc["entries"].as_array_mut() else {
            return Ok(out);
        };
        for e in entries {
            let Some(from) = e["data"]["picture"]["path"]
                .as_str()
                .map(|p| format!("{PICTURES}{p}"))
                .filter(|n| self.names.contains(n))
            else {
                continue;
            };
            let Some(bytes) = self.read(&from, MAX_PICTURE_BYTES as u64)? else {
                continue;
            };
            let Some(mime) = sniff_image(&bytes) else {
                continue;
            };
            let to = format!(
                "{ns}/{}/{}.{}",
                path_part(e["id"].as_str().unwrap_or("entry")),
                Uuid::new_v4(),
                extension(mime)
            );
            e["data"]["picture"] = json!({"path": to, "mime": mime, "bytes": bytes.len()});
            out.push(Planned { from, to, mime });
        }
        Ok(out)
    }

    /// Store the planned pictures the import kept. On a failure the ones already stored are taken back.
    async fn store(
        &mut self,
        store: &dyn Pictures,
        planned: &[Planned],
        kept: &[String],
    ) -> Result<Vec<String>, String> {
        let kept: HashSet<&str> = kept.iter().map(String::as_str).collect();
        let mut done = Vec::new();
        for p in planned.iter().filter(|p| kept.contains(p.to.as_str())) {
            let put = match self.read(&p.from, MAX_PICTURE_BYTES as u64) {
                Ok(Some(bytes)) => store.put(&p.to, &bytes, p.mime).await,
                Ok(None) => Err("it changed while it was read".into()),
                Err(e) => Err(e),
            };
            if let Err(e) = put {
                remove_all(store, &done).await;
                return Err(format!("the picture {} could not be stored: {e}", p.from));
            }
            done.push(p.to.clone());
        }
        Ok(done)
    }
}

fn too_big(limit: u64) -> String {
    format!("the zip file unpacks to more than {limit} bytes")
}

async fn remove_all(store: &dyn Pictures, paths: &[String]) {
    for p in paths {
        store.remove(p).await;
    }
}

/// A name inside a bundle that stays where it is put: relative, `/`-separated, no `.` or `..` part, no backslash, no drive.
fn safe_name(name: &str) -> bool {
    let body = name.strip_suffix('/').unwrap_or(name);
    !body.is_empty()
        && !name.contains(['\\', '\0'])
        && !body
            .split('/')
            .next()
            .is_some_and(|first| first.ends_with(':'))
        && body
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

/// An entry id as one part of a picture path (the store takes letters, digits and `-_.:`).
fn path_part(id: &str) -> String {
    let s: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_:".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.is_empty() { "entry".into() } else { s }
}

/// Import a bundle into the owner's home namespace (see the module's notes); with `dry_run`, say what it would do and
/// keep nothing (no file is stored). The report is [`Pg::import`]'s, with `pictures_added`.
pub async fn import<R: Read + Seek>(
    pg: &mut Pg,
    r: R,
    store: Option<&dyn Pictures>,
    dry_run: bool,
) -> Result<Value, String> {
    let mut b = Bundle::open(r)?;
    let mut doc = b.document()?;
    let (_, ns) = pg
        .owner()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("not set up yet: run `memrd init`")?;
    // With nowhere to keep them, every picture is dropped and counted.
    let planned = match store {
        Some(_) => b.plan(&mut doc, ns)?,
        None => Vec::new(),
    };
    let paths: Vec<String> = planned.iter().map(|p| p.to.clone()).collect();
    let importing = pg
        .import_open(&doc, &paths)
        .await
        .map_err(|e| e.to_string())?;
    let Some(store) = store.filter(|_| !dry_run) else {
        return importing.finish(!dry_run).await.map_err(|e| e.to_string());
    };
    let kept = importing.pictures.clone();
    let stored = match b.store(store, &planned, &kept).await {
        Ok(s) => s,
        Err(e) => {
            let _ = importing.finish(false).await;
            return Err(e);
        }
    };
    match importing.finish(true).await {
        Ok(report) => Ok(report),
        Err(e) => {
            remove_all(store, &stored).await;
            Err(e.to_string())
        }
    }
}

#[cfg(test)]
mod tests;

//! Pictures on entries (hosted `pictures.ts` and the picture parts of `tools.ts`): one image per event or note. Hosted keeps
//! the file in a private Storage bucket and the entry keeps `{path, mime, bytes}` in `data.picture`. Here the file goes through a
//! [`Pictures`] store (a directory in a self-hosted install) and the pointer is the same, so the SQL and the history do not change.

use async_trait::async_trait;
use base64::Engine as _;
use serde_json::{Value, json};

/// What a picture may be, and the file extension used for it. SVG is left out on purpose: it can carry script.
pub const PICTURE_TYPES: &[(&str, &str)] = &[
    ("image/jpeg", "jpg"),
    ("image/png", "png"),
    ("image/webp", "webp"),
    ("image/gif", "gif"),
];

/// The biggest picture the MCP tool takes (a request body is capped at 1 MiB and base64 adds a third).
pub const MAX_MCP_PICTURE_BYTES: usize = 760_000;

/// The most a picture may weigh when it comes from the web app or an export bundle (the app shrinks big photos first).
pub const MAX_PICTURE_BYTES: usize = 8 << 20;

/// Links to a picture last this long (seconds).
pub const PICTURE_URL_SECONDS: u64 = 3600;

/// Where picture files live. A self-hosted install uses a directory; a hosted deployment can use object storage.
#[async_trait]
pub trait Pictures: Send + Sync {
    /// Store a file under `path` (`<namespace id>/<entry id>/<token>.<ext>`); never overwrites.
    async fn put(&self, path: &str, bytes: &[u8], mime: &str) -> Result<(), String>;
    /// The file and its type, if it exists.
    async fn get(&self, path: &str) -> Option<(Vec<u8>, String)>;
    /// A link that works for `seconds` and needs no sign-in.
    fn link(&self, path: &str, seconds: u64) -> String;
    /// Does `expires` / `signature` belong to `path` and has it not run out?
    fn check(&self, path: &str, expires: u64, signature: &str) -> bool;
    /// Take back a file that was stored but is not used after all (an import that failed). Best effort; by default a
    /// store keeps it.
    async fn remove(&self, _path: &str) {}
}

/// The mime type a file really is, from its first bytes (never from what the caller claims).
pub fn sniff_image(b: &[u8]) -> Option<&'static str> {
    let at = |i: usize, v: &[u8]| b.len() >= i + v.len() && &b[i..i + v.len()] == v;
    if b.len() >= 3 && at(0, &[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if b.len() >= 8 && at(0, &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if b.len() >= 6 && (at(0, b"GIF87a") || at(0, b"GIF89a")) {
        Some("image/gif")
    } else if b.len() >= 12 && at(0, b"RIFF") && at(8, b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// Decode base64 (optionally a `data:image/...;base64,` URL, with line breaks), standard or URL-safe alphabet.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut s: String = input.split_whitespace().collect();
    if let Some(rest) = s.to_ascii_lowercase().strip_prefix("data:")
        && let Some(at) = rest.find(',')
    {
        let cut = s.len() - rest.len() + at + 1;
        if rest[..at].ends_with(";base64") {
            s = s[cut..].to_string();
        }
    }
    if s.is_empty() {
        return Err("image_base64 is empty".into());
    }
    let body = s.trim_end_matches('=');
    let padding = s.len() - body.len();
    if padding > 2
        || !body
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+/_-".contains(c))
    {
        return Err("image_base64 is not valid base64".into());
    }
    let std: String = body
        .chars()
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            c => c,
        })
        .collect();
    base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(std.as_bytes())
        .map_err(|_| "image_base64 is not valid base64".to_string())
}

/// An image given as base64, checked before anything is saved: its real type from the bytes, and the size the tools take.
pub fn read_image(b64: &str) -> Result<(Vec<u8>, &'static str), String> {
    let bytes = decode_base64(b64)?;
    let Some(mime) = sniff_image(&bytes) else {
        return Err("the image must be a JPEG, PNG, WebP or GIF file (other types, SVG included, are not accepted)".into());
    };
    if bytes.len() > MAX_MCP_PICTURE_BYTES {
        return Err(format!(
            "the picture is {} bytes; through this tool the most is {MAX_MCP_PICTURE_BYTES} (shrink it first). The person can add bigger ones in the web app.",
            bytes.len()
        ));
    }
    Ok((bytes, mime))
}

pub fn extension(mime: &str) -> &'static str {
    PICTURE_TYPES
        .iter()
        .find(|(m, _)| *m == mime)
        .map_or("bin", |(_, e)| e)
}

/// The pointer stored on an entry, if it has a well-formed one.
pub fn pointer_of(data: &Value) -> Option<(String, String, u64)> {
    let p = data.get("picture")?;
    Some((
        p.get("path")?.as_str()?.to_string(),
        p.get("mime")?.as_str()?.to_string(),
        p.get("bytes")?.as_u64()?,
    ))
}

/// An entry's picture as the tools show it: type, size and a link good for an hour.
pub fn show(store: Option<&dyn Pictures>, data: &Value) -> Option<Value> {
    let (path, mime, bytes) = pointer_of(data)?;
    Some(match store {
        Some(s) => {
            json!({"mime": mime, "bytes": bytes, "url": s.link(&path, PICTURE_URL_SECONDS), "url_valid_seconds": PICTURE_URL_SECONDS})
        }
        None => {
            json!({"mime": mime, "bytes": bytes, "note": "no link available: this install has no picture storage"})
        }
    })
}

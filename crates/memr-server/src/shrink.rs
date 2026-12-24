//! Pictures drawn smaller: once as they arrive, so that storage holds no more than a screen can show, and again for the small
//! ones on the graph's cards. The apps shrink a photo before they send it; this holds for whoever does not.

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use std::io::Cursor;
use tokio::sync::Semaphore;

/// The most pixels a stored picture has on its long side (the apps use the same).
const MAX_SIDE: u32 = 1600;
/// A picture of that size or less is stored as it came, unless it weighs more than this.
const LIGHT_BYTES: usize = 600_000;
/// The long side of a small one.
const SMALL_SIDE: u32 = 240;
/// The most memory one opened picture may take: 32 million pixels in color.
const MAX_OPEN_BYTES: u64 = 96 << 20;

/// One picture at a time, as an open one takes a good part of a small machine's memory.
static ONE: Semaphore = Semaphore::const_new(1);

#[derive(Debug)]
enum Problem {
    TooManyPixels,
    Unreadable,
}

/// A picture, turned the way the camera was held (that note is lost when it is drawn again).
fn open(bytes: &[u8]) -> Result<DynamicImage, Problem> {
    let unreadable = |_| Problem::Unreadable;
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| Problem::Unreadable)?;
    let mut decoder = reader.into_decoder().map_err(unreadable)?;
    if decoder.total_bytes() > MAX_OPEN_BYTES {
        return Err(Problem::TooManyPixels);
    }
    let turned = decoder.orientation().map_err(unreadable)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(unreadable)?;
    img.apply_orientation(turned);
    Ok(img)
}

/// A JPEG, or a PNG for a picture one can see through.
fn write(img: &DynamicImage, quality: u8) -> Option<(Vec<u8>, &'static str)> {
    let mut out = Vec::new();
    if img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 255) {
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .ok()?;
        return Some((out, "image/png"));
    }
    img.to_rgb8()
        .write_with_encoder(JpegEncoder::new_with_quality(&mut out, quality))
        .ok()?;
    Some((out, "image/jpeg"))
}

fn fit(img: DynamicImage, side: u32) -> DynamicImage {
    if img.width().max(img.height()) > side {
        img.resize(side, side, FilterType::Triangle)
    } else {
        img
    }
}

fn stored(bytes: Vec<u8>, mime: &'static str) -> Result<(Vec<u8>, &'static str), String> {
    // a GIF may move, and drawing it again would keep only its first frame
    if mime == "image/gif" {
        return Ok((bytes, mime));
    }
    let size = ImageReader::new(Cursor::new(&bytes))
        .with_guessed_format()
        .ok()
        .and_then(|r| r.into_dimensions().ok());
    let Some((w, h)) = size else {
        return Ok((bytes, mime));
    };
    let big = w.max(h) > MAX_SIDE;
    if !big && bytes.len() <= LIGHT_BYTES {
        return Ok((bytes, mime));
    }
    match open(&bytes) {
        Err(Problem::TooManyPixels) => Err(format!(
            "the picture is {w} by {h} pixels, which is too many to open; shrink it first"
        )),
        Err(Problem::Unreadable) => Ok((bytes, mime)),
        Ok(img) => Ok(write(&fit(img, MAX_SIDE), 82)
            .filter(|(out, _)| big || out.len() < bytes.len())
            .unwrap_or((bytes, mime))),
    }
}

/// The picture to store for one that arrived: as it is when it is small and light, else drawn at [`MAX_SIDE`] at most.
/// One that cannot be read is left as it is.
pub(crate) async fn for_storage(
    bytes: Vec<u8>,
    mime: &'static str,
) -> Result<(Vec<u8>, &'static str), String> {
    let failed = "the picture could not be shrunk, try again";
    let _turn = ONE.acquire().await.map_err(|_| failed)?;
    tokio::task::spawn_blocking(move || stored(bytes, mime))
        .await
        .map_err(|_| failed.to_string())?
}

/// A small one of a stored picture, or None when it cannot be made.
pub(crate) async fn small(bytes: Vec<u8>) -> Option<(Vec<u8>, &'static str)> {
    let _turn = ONE.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || write(&fit(open(&bytes).ok()?, SMALL_SIDE), 75))
        .await
        .ok()?
}

#[cfg(test)]
#[path = "shrink/tests.rs"]
mod tests;

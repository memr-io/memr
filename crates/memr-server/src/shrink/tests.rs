use super::*;
use image::{Rgb, RgbImage, Rgba, RgbaImage};

/// A picture with detail in it, so that it weighs something: its left half red, its right half blue.
fn photo(w: u32, h: u32) -> DynamicImage {
    RgbImage::from_fn(w, h, |x, y| {
        let n = (x.wrapping_mul(7919) ^ y.wrapping_mul(104_729)) as u8 / 4;
        if x < w / 2 {
            Rgb([190 + n, n, n])
        } else {
            Rgb([n, n, 190 + n])
        }
    })
    .into()
}

fn as_file(img: &DynamicImage, f: ImageFormat) -> Vec<u8> {
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), f).unwrap();
    out
}

fn size(b: &[u8]) -> (u32, u32) {
    let img = open(b).unwrap();
    (img.width(), img.height())
}

/// The JPEG with a note that the camera was held on its side (EXIF orientation 6).
fn on_its_side(jpeg: &[u8]) -> Vec<u8> {
    let mut exif =
        b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    let len = u16::try_from(exif.len() + 2).unwrap().to_be_bytes();
    let mut out = vec![0xff, 0xd8, 0xff, 0xe1, len[0], len[1]];
    out.append(&mut exif);
    out.extend(&jpeg[2..]);
    out
}

#[tokio::test]
async fn a_big_photo_is_stored_smaller() {
    let sent = as_file(&photo(3200, 2400), ImageFormat::Jpeg);
    let (kept, mime) = for_storage(sent.clone(), "image/jpeg").await.unwrap();
    assert_eq!((size(&kept), mime), ((1600, 1200), "image/jpeg"));
    assert!(kept.len() < sent.len() / 2);
}

#[tokio::test]
async fn a_photo_taken_on_its_side_stays_upright_and_loses_the_cameras_notes() {
    let sent = on_its_side(&as_file(&photo(2400, 1800), ImageFormat::Jpeg));
    let (kept, _) = for_storage(sent, "image/jpeg").await.unwrap();
    assert_eq!(size(&kept), (1200, 1600));
    assert!(!kept.windows(4).any(|w| w == b"Exif"));
    // turned a quarter to the right, what was left is on top
    let img = open(&kept).unwrap().to_rgb8();
    let (top, bottom) = (img.get_pixel(600, 200), img.get_pixel(600, 1400));
    assert!(top[0] > top[2] && bottom[2] > bottom[0]);
}

#[tokio::test]
async fn a_small_light_one_is_kept_as_it_came() {
    let sent = as_file(&photo(300, 200), ImageFormat::Png);
    let kept = for_storage(sent.clone(), "image/png").await.unwrap();
    assert_eq!(kept, (sent, "image/png"));
    // so is what cannot be read, and a GIF
    for (b, mime) in [
        (&b"\x89PNG\r\n\x1a\nrubbish"[..], "image/png"),
        (&[b'G'; 700_000][..], "image/gif"),
    ] {
        assert_eq!(for_storage(b.to_vec(), mime).await.unwrap().0, b);
    }
}

#[tokio::test]
async fn a_heavy_screenshot_becomes_a_jpeg_and_one_seen_through_stays_a_png() {
    let sent = as_file(&photo(1500, 1200), ImageFormat::Png);
    assert!(sent.len() > LIGHT_BYTES);
    let (kept, mime) = for_storage(sent.clone(), "image/png").await.unwrap();
    assert_eq!((size(&kept), mime), ((1500, 1200), "image/jpeg"));
    assert!(kept.len() < sent.len());
    let clear: DynamicImage =
        RgbaImage::from_fn(2000, 100, |x, _| Rgba([200, 30, 30, (x % 256) as u8])).into();
    let (kept, mime) = for_storage(as_file(&clear, ImageFormat::Png), "image/png")
        .await
        .unwrap();
    assert_eq!((size(&kept), mime), ((1600, 80), "image/png"));
}

#[tokio::test]
async fn one_with_too_many_pixels_is_refused() {
    let huge: DynamicImage = image::GrayImage::new(12_000, 9_000).into();
    let sent = as_file(&huge, ImageFormat::Png);
    let e = for_storage(sent, "image/png").await.unwrap_err();
    assert!(e.contains("12000 by 9000"), "{e}");
}

#[tokio::test]
async fn a_small_one_for_a_card() {
    let (b, mime) = small(as_file(&photo(1600, 1200), ImageFormat::Jpeg))
        .await
        .unwrap();
    assert_eq!((size(&b), mime), ((240, 180), "image/jpeg"));
    assert!(b.len() < 40_000, "{}", b.len());
    assert!(small(b"nothing".to_vec()).await.is_none());
}

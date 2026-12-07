use super::*;
use memr_server::pictures::Pictures;

#[test]
fn hmac_matches_the_rfc_4231_vector() {
    let mac = hmac_sha256(&[0x0b; 20], b"Hi There");
    assert_eq!(
        hex(&mac),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
}

#[tokio::test]
async fn links_are_signed_expire_and_stay_inside_the_directory() {
    let dir = std::env::temp_dir().join(format!("memr-pics-{}", uuid::Uuid::new_v4()));
    let p = FilePictures::open(&dir, "http://x/").unwrap();
    p.put("n/e/a.png", b"\x89PNG", "image/png").await.unwrap();
    assert!(
        p.put("n/e/a.png", b"again", "image/png").await.is_err(),
        "never overwrites"
    );
    assert!(p.put("../escape.png", b"x", "image/png").await.is_err());
    assert!(p.get("n/e/a.png").await.is_some());
    let link = p.link("n/e/a.png", 60);
    let q = link.split_once('?').unwrap().1;
    let (e, s) = q.split_once("&s=").unwrap();
    let e: u64 = e.trim_start_matches("e=").parse().unwrap();
    assert!(p.check("n/e/a.png", e, s));
    assert!(!p.check("n/e/b.png", e, s), "a link names one file");
    assert!(
        !p.check("n/e/a.png", e + 1, s),
        "nor can the expiry be moved"
    );
    assert!(
        !p.check("n/e/a.png", now() - 1, &p.sign("n/e/a.png", now() - 1)),
        "expired"
    );
    std::fs::remove_dir_all(dir).ok();
}

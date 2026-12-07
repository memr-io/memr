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

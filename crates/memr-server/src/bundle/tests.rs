// Tests read best as one story each, so they may be long.
#![allow(clippy::too_many_lines, clippy::cognitive_complexity)]

use super::*;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Mutex;

/// Picture files kept in memory. `fail_after`: the put after that many succeeds fails (a full disk).
#[derive(Default)]
struct MemPictures {
    files: Mutex<HashMap<String, (Vec<u8>, String)>>,
    fail_after: Option<usize>,
    puts: Mutex<usize>,
}

#[async_trait::async_trait]
impl Pictures for MemPictures {
    async fn put(&self, path: &str, bytes: &[u8], mime: &str) -> Result<(), String> {
        let mut puts = self.puts.lock().unwrap();
        if self.fail_after.is_some_and(|n| *puts >= n) {
            return Err("disk full".into());
        }
        *puts += 1;
        let mut files = self.files.lock().unwrap();
        if files.contains_key(path) {
            return Err("already there".into());
        }
        files.insert(path.into(), (bytes.to_vec(), mime.into()));
        Ok(())
    }
    async fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        self.files.lock().unwrap().get(path).cloned()
    }
    fn link(&self, path: &str, _: u64) -> String {
        format!("http://test/{path}")
    }
    fn check(&self, _: &str, _: u64, _: &str) -> bool {
        true
    }
    async fn remove(&self, path: &str) {
        self.files.lock().unwrap().remove(path);
    }
}

impl MemPictures {
    fn with(files: &[(&str, &[u8])]) -> Self {
        let s = Self::default();
        for (p, b) in files {
            s.files
                .lock()
                .unwrap()
                .insert((*p).into(), (b.to_vec(), "image/png".into()));
        }
        s
    }
    fn len(&self) -> usize {
        self.files.lock().unwrap().len()
    }
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n0000IHDR a small png";
const JPEG: &[u8] = b"\xff\xd8\xff\xe0 a small jpeg";

/// A zip file of these names and contents (stored), as some other program might make one.
fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        z.start_file(*name, SimpleFileOptions::default()).unwrap();
        z.write_all(bytes).unwrap();
    }
    z.finish().unwrap().into_inner()
}

fn doc_with(entries: Value) -> Value {
    json!({"format": "memr-export", "version": 1, "exportedAt": "2026-12-08T10:00:00.000Z", "entries": entries,
        "links": [], "history": []})
}

fn open(bytes: Vec<u8>) -> Result<Bundle<Cursor<Vec<u8>>>, String> {
    Bundle::open(Cursor::new(bytes))
}

#[test]
fn a_zip_is_told_from_json_by_its_first_bytes() {
    assert!(is_zip(&zip_of(&[(DOCUMENT, b"{}")])));
    assert!(!is_zip(b"{\"format\": \"memr-export\"}"));
    assert!(!is_zip(b"PK"));
    assert_eq!(
        file_name(&doc_with(json!([]))),
        "memr-export-2026-12-08.zip"
    );
}

#[test]
fn names_that_could_leave_a_folder_are_refused() {
    for bad in [
        "../evil.png",
        "pictures/../../evil.png",
        "/etc/passwd",
        "pictures\\..\\evil.png",
        "C:/evil.png",
        "pictures/./a.png",
        "pictures//a.png",
    ] {
        let err = open(zip_of(&[(DOCUMENT, b"{}"), (bad, PNG)]))
            .err()
            .unwrap_or_else(|| panic!("{bad} was let in"));
        assert!(err.contains("outside a folder"), "{bad}: {err}");
    }
    // a symbolic link, whatever it points at
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    z.start_file(DOCUMENT, SimpleFileOptions::default())
        .unwrap();
    z.write_all(b"{}").unwrap();
    z.add_symlink(
        "pictures/a.png",
        "/etc/passwd",
        SimpleFileOptions::default(),
    )
    .unwrap();
    let err = open(z.finish().unwrap().into_inner()).err().unwrap();
    assert!(err.contains("outside a folder"), "{err}");
    // ordinary names are fine, folders and entry ids with a colon included
    let ok = open(zip_of(&[
        (DOCUMENT, b"{}"),
        ("pictures/", b""),
        ("pictures/ns/todo:a/b.png", PNG),
        ("__MACOSX/._x", b""),
    ]));
    assert!(ok.is_ok(), "{:?}", ok.err());
}

#[test]
fn a_zip_without_the_document_or_not_a_zip_is_refused() {
    let err = open(zip_of(&[("pictures/a.png", PNG)])).err().unwrap();
    assert!(err.contains("not a memr export"), "{err}");
    let err = open(b"PK\x03\x04 and then nonsense".to_vec())
        .err()
        .unwrap();
    assert!(err.contains("not a readable zip file"), "{err}");
    let mut b = open(zip_of(&[(DOCUMENT, b"not json")])).unwrap();
    assert!(b.document().unwrap_err().contains("not a JSON file"));
}

#[test]
fn too_many_files_or_too_much_unpacked_is_refused() {
    let names: Vec<String> = (0..=MAX_FILES).map(|i| format!("f{i}")).collect();
    let mut files: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
    files.push((DOCUMENT, b"{}"));
    let err = open(zip_of(&files)).err().unwrap();
    assert!(err.contains("holds 50002 files"), "{err}");

    // A small zip that unpacks to a lot: refused from what it declares, before anything is unpacked.
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    z.start_file(DOCUMENT, deflate).unwrap();
    z.write_all(&vec![b' '; 4 << 20]).unwrap();
    let small = z.finish().unwrap().into_inner();
    assert!(small.len() < 64 << 10, "{}", small.len());
    let err = Bundle::open_with(Cursor::new(small.clone()), 1 << 20)
        .err()
        .unwrap();
    assert!(err.contains("unpacks to more than"), "{err}");
    // ...and what is read counts too
    let mut b = Bundle::open_with(Cursor::new(small), 5 << 20).unwrap();
    b.limit = 1 << 20;
    assert!(b.document().unwrap_err().contains("unpacks to more than"));
}

#[test]
fn only_pictures_that_are_images_of_an_allowed_size_are_planned() {
    let big = [PNG, &vec![0u8; MAX_PICTURE_BYTES]].concat();
    let doc = doc_with(json!([
        {"id": "note:png", "data": {"picture": {"path": "old/note:png/a.png", "mime": "image/gif", "bytes": 1}}},
        {"id": "note:jpeg odd id/x", "data": {"picture": {"path": "old/j/b.jpg", "mime": "image/jpeg", "bytes": 1}}},
        {"id": "note:svg", "data": {"picture": {"path": "old/s/c.svg", "mime": "image/svg+xml", "bytes": 1}}},
        {"id": "note:big", "data": {"picture": {"path": "old/b/d.png", "mime": "image/png", "bytes": 1}}},
        {"id": "note:gone", "data": {"picture": {"path": "old/g/e.png", "mime": "image/png", "bytes": 1}}},
        {"id": "note:plain", "data": {}},
    ]));
    let mut b = open(zip_of(&[
        (DOCUMENT, doc.to_string().as_bytes()),
        ("pictures/old/note:png/a.png", PNG),
        ("pictures/old/j/b.jpg", JPEG),
        ("pictures/old/s/c.svg", b"<svg onload=alert(1)>"),
        ("pictures/old/b/d.png", &big),
    ]))
    .unwrap();
    let mut doc = b.document().unwrap();
    let ns = Uuid::new_v4();
    let planned = b.plan(&mut doc, ns).unwrap();
    assert_eq!(planned.len(), 2);
    let p0 = &doc["entries"][0]["data"]["picture"];
    // the type comes from the bytes, not from the pointer; the path is new, in this namespace
    assert_eq!(
        (p0["mime"].as_str(), p0["bytes"].as_u64()),
        (Some("image/png"), Some(PNG.len() as u64))
    );
    let path = p0["path"].as_str().unwrap();
    assert!(
        path.starts_with(&format!("{ns}/note:png/")) && path.ends_with(".png"),
        "{path}"
    );
    let p1 = doc["entries"][1]["data"]["picture"]["path"]
        .as_str()
        .unwrap();
    assert!(
        p1.starts_with(&format!("{ns}/note:jpeg_odd_id_x/")) && p1.ends_with(".jpg"),
        "{p1}"
    );
    // the others keep their old pointers, for the import to drop and count
    for i in 2..5 {
        assert!(
            doc["entries"][i]["data"]["picture"]["path"]
                .as_str()
                .unwrap()
                .starts_with("old/")
        );
    }
}

#[tokio::test]
async fn a_written_bundle_holds_the_document_unchanged_and_each_picture_once() {
    let doc = doc_with(json!([
        {"id": "a", "data": {"picture": {"path": "ns/a/1.png", "mime": "image/png", "bytes": 3}}},
        {"id": "b", "data": {"picture": {"path": "ns/a/1.png", "mime": "image/png", "bytes": 3}}},
        {"id": "c", "data": {"picture": {"path": "ns/c/missing.png", "mime": "image/png", "bytes": 3}}},
        {"id": "d", "data": {"picture": {"path": "../../etc/passwd", "mime": "image/png", "bytes": 3}}},
    ]));
    let store = MemPictures::with(&[("ns/a/1.png", PNG), ("../../etc/passwd", b"secret")]);
    let (out, n) = write(&doc, Some(&store), Cursor::new(Vec::new()))
        .await
        .unwrap();
    assert_eq!(n, 1);
    let mut b = open(out.into_inner()).unwrap();
    assert_eq!(b.document().unwrap(), doc);
    let mut names: Vec<&String> = b.names.iter().collect();
    names.sort();
    assert_eq!(names, [DOCUMENT, "pictures/ns/a/1.png"]);
    assert_eq!(b.read("pictures/ns/a/1.png", 100).unwrap().unwrap(), PNG);

    // the same through a writer that cannot seek
    let mut piped = Vec::new();
    assert_eq!(
        write_stream(&doc, Some(&store), &mut piped).await.unwrap(),
        1
    );
    assert_eq!(open(piped).unwrap().document().unwrap(), doc);
}

// --- against a database (db/test.sh sets it up; skipped otherwise) ----------------------------------------------------

async fn pg() -> Option<(Pg, Uuid, Uuid)> {
    let (Ok(admin), Ok(app)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return None;
    };
    let (user, ns) = Pg::connect(&admin)
        .await
        .unwrap()
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    // The import runs as the service's own role, as memrd does.
    Some((Pg::connect(&app).await.unwrap(), user, ns))
}

/// Three entries from another install and its picture store: two have their picture file there, one does not.
fn foreign() -> (Value, MemPictures, [String; 3]) {
    let tag = &Uuid::new_v4().simple().to_string()[..8];
    let other = Uuid::new_v4();
    let ids = [
        format!("note:pic-{tag}"),
        format!("event:pic-{tag}"),
        format!("note:nofile-{tag}"),
    ];
    let pic = |id: &str, ext: &str| json!({"picture": {"path": format!("{other}/{id}/p.{ext}"), "mime": "image/png", "bytes": 9}});
    let doc = doc_with(json!([
        {"id": ids[0], "kind": "note", "type": "note", "title": format!("Pic {tag}"), "data": pic(&ids[0], "png")},
        {"id": ids[1], "kind": "event", "type": "event", "title": format!("Event {tag}"), "lane": "life",
         "start_date": "2024", "start_prec": "year", "source": "from-test", "data": pic(&ids[1], "jpg")},
        {"id": ids[2], "kind": "note", "type": "note", "title": format!("No file {tag}"), "data": pic(&ids[2], "png")},
    ]));
    let (png, jpg) = (
        format!("{other}/{}/p.png", ids[0]),
        format!("{other}/{}/p.jpg", ids[1]),
    );
    let theirs = MemPictures::with(&[(png.as_str(), PNG), (jpg.as_str(), JPEG)]);
    (doc, theirs, ids)
}

fn picture_of(export: &Value, id: &str) -> Option<Value> {
    export["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .map(|e| e["data"]["picture"].clone())
}

#[tokio::test]
async fn a_bundle_round_trips_its_pictures_into_another_install() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let (doc, theirs, ids) = foreign();
    let (bundle, n) = write(&doc, Some(&theirs), Cursor::new(Vec::new()))
        .await
        .unwrap();
    assert_eq!(n, 2);
    let bundle = bundle.into_inner();
    let ours = MemPictures::default();

    // a dry run stores nothing and keeps nothing
    let dry = import(&mut pg, Cursor::new(bundle.clone()), Some(&ours), true)
        .await
        .unwrap();
    assert_eq!(
        (
            dry["added"].as_i64(),
            dry["pictures_added"].as_i64(),
            dry["pictures_dropped"].as_i64()
        ),
        (Some(3), Some(2), Some(1))
    );
    assert_eq!(ours.len(), 0);
    assert!(picture_of(&pg.export(user, ns).await.unwrap(), &ids[0]).is_none());

    let r = import(&mut pg, Cursor::new(bundle.clone()), Some(&ours), false)
        .await
        .unwrap();
    assert_eq!(
        (
            r["added"].as_i64(),
            r["pictures_added"].as_i64(),
            r["pictures_dropped"].as_i64()
        ),
        (Some(3), Some(2), Some(1))
    );
    assert_eq!(ours.len(), 2);

    // The install's own export, with pictures, has the same files, under this install's paths.
    let export = pg.export(user, ns).await.unwrap();
    for (id, bytes, mime) in [(&ids[0], PNG, "image/png"), (&ids[1], JPEG, "image/jpeg")] {
        let p = picture_of(&export, id).unwrap();
        let path = p["path"].as_str().unwrap();
        assert!(path.starts_with(&format!("{ns}/{id}/")), "{path}");
        assert_eq!(
            (p["mime"].as_str(), p["bytes"].as_u64()),
            (Some(mime), Some(bytes.len() as u64))
        );
        assert_eq!(ours.get(path).await.unwrap().0, bytes);
    }
    assert_eq!(
        picture_of(&export, &ids[2]).unwrap(),
        Value::Null,
        "a pointer with no file is dropped"
    );
    let (again, _) = write(&export, Some(&ours), Cursor::new(Vec::new()))
        .await
        .unwrap();
    let mut again = open(again.into_inner()).unwrap();
    let path = picture_of(&export, &ids[1]).unwrap()["path"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        again
            .read(&format!("{PICTURES}{path}"), 1 << 20)
            .unwrap()
            .unwrap(),
        JPEG
    );

    // Importing it again adds nothing and stores no second copy.
    let twice = import(&mut pg, Cursor::new(bundle), Some(&ours), false)
        .await
        .unwrap();
    assert_eq!(
        (
            twice["added"].as_i64(),
            twice["already_here"].as_i64(),
            twice["pictures_added"].as_i64()
        ),
        (Some(0), Some(3), Some(0))
    );
    assert_eq!(ours.len(), 2);
}

#[tokio::test]
async fn a_picture_the_store_cannot_keep_fails_the_whole_import() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let (doc, theirs, ids) = foreign();
    let (bundle, _) = write(&doc, Some(&theirs), Cursor::new(Vec::new()))
        .await
        .unwrap();
    let full = MemPictures {
        fail_after: Some(1),
        ..Default::default()
    };
    let err = import(
        &mut pg,
        Cursor::new(bundle.into_inner()),
        Some(&full),
        false,
    )
    .await
    .unwrap_err();
    assert!(err.contains("could not be stored: disk full"), "{err}");
    assert_eq!(
        full.len(),
        0,
        "the file stored before the failure is taken back"
    );
    let export = pg.export(user, ns).await.unwrap();
    assert!(
        ids.iter().all(|id| picture_of(&export, id).is_none()),
        "nothing is imported"
    );
}

#[tokio::test]
async fn a_plain_json_export_still_imports_and_drops_its_pictures() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let (doc, _, ids) = foreign();
    let r = pg.import(&doc, false).await.unwrap();
    assert_eq!(
        (
            r["added"].as_i64(),
            r["pictures_added"].as_i64(),
            r["pictures_dropped"].as_i64()
        ),
        (Some(3), Some(0), Some(3))
    );
    let export = pg.export(user, ns).await.unwrap();
    assert!(
        ids.iter()
            .all(|id| picture_of(&export, id) == Some(Value::Null))
    );
    // and a bundle without a picture store keeps the entries, without their pictures
    let (doc, theirs, ids) = foreign();
    let (bundle, _) = write(&doc, Some(&theirs), Cursor::new(Vec::new()))
        .await
        .unwrap();
    let r = import(&mut pg, Cursor::new(bundle.into_inner()), None, false)
        .await
        .unwrap();
    assert_eq!(
        (r["added"].as_i64(), r["pictures_dropped"].as_i64()),
        (Some(3), Some(3))
    );
    assert!(picture_of(&pg.export(user, ns).await.unwrap(), &ids[0]) == Some(Value::Null));
}

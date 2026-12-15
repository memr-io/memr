//! Export and import against a real database (db/test.sh sets it up). Import runs as the service's own role, as `memrd`
//! does, so the grants and the triggers' trust in that role are tested too. Skipped when the variables are not set.

use memr_pg::Pg;
use serde_json::{Value, json};
use uuid::Uuid;

async fn pg() -> Option<(Pg, Uuid, Uuid)> {
    let (Ok(admin), Ok(app)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        eprintln!("skipped: MEMR_TEST_PG and MEMR_TEST_PG_APP not set (run db/test.sh)");
        return None;
    };
    let (user, ns) = Pg::connect(&admin)
        .await
        .expect("connect")
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .expect("bootstrap");
    Some((
        Pg::connect(&app).await.expect("connect as memr_app"),
        user,
        ns,
    ))
}

/// A document as the hosted app downloads it: another namespace's id on every row, a child listed before its parent.
struct Sample {
    doc: Value,
    parent: String,
    child: String,
    event: String,
    lane: String,
}

fn sample() -> Sample {
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    let (parent, child, event) = (
        format!("project:garden-{tag}"),
        format!("todo:seeds-{tag}"),
        format!("event:fair-{tag}"),
    );
    let lane = format!("allotment-{tag}");
    let other = Uuid::new_v4().to_string();
    let then = "2025-03-04T05:06:07+00:00";
    let entry = |id: &str, kind: &str, ty: &str, extra: Value| {
        let mut e = json!({"namespace_id": other, "id": id, "kind": kind, "type": ty, "title": format!("Title {id}"),
            "created_at": then, "updated_at": then, "created_by": Uuid::new_v4(), "private_to": null, "deleted": false});
        for (k, v) in extra.as_object().unwrap() {
            e[k] = v.clone();
        }
        e
    };
    let doc = json!({"format": "memr-export", "version": 1,
        "entries": [
            entry(&child, "note", "todo", json!({"parent_id": parent, "data": {"status": "open"}})),
            entry(&parent, "note", "project", json!({"body": format!("See [[{event}]]"),
                "data": {"picture": {"path": format!("{other}/{parent}/a.png"), "mime": "image/png", "bytes": 10}}})),
            entry(&event, "event", "event", json!({"lane": lane, "start_date": "2025-03", "start_prec": "month",
                "source": "from-test", "importance": 7})),
        ],
        "links": [
            {"namespace_id": other, "from_id": event, "to_namespace_id": other, "to_id": parent, "role": "related"},
            {"namespace_id": other, "from_id": event, "to_namespace_id": other, "to_id": "note:not-in-the-file", "role": "related"},
        ],
        "history": []});
    Sample {
        doc,
        parent,
        child,
        event,
        lane,
    }
}

fn row<'a>(doc: &'a Value, id: &str) -> Option<&'a Value> {
    doc["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
}

#[tokio::test]
async fn import_keeps_ids_dates_parents_and_links_and_runs_once() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let s = sample();

    let dry = pg.import(&s.doc, true).await.unwrap();
    assert_eq!(dry["added"], 3);
    assert!(row(&pg.export(user, ns).await.unwrap(), &s.parent).is_none());

    let r = pg.import(&s.doc, false).await.unwrap();
    assert_eq!(
        r,
        json!({"added": 3, "already_here": 0, "links": 1, "links_skipped": 1, "lanes_added": 1,
            "pictures_dropped": 1, "parents_dropped": 0, "pictures_added": 0})
    );

    let out = pg.export(user, ns).await.unwrap();
    let child = row(&out, &s.child).unwrap();
    assert_eq!(child["parent_id"], s.parent.as_str());
    let event = row(&out, &s.event).unwrap();
    assert_eq!(event["updated_at"], event["created_at"]);
    assert!(
        event["created_at"]
            .as_str()
            .unwrap()
            .starts_with("2025-03-04T05:06:07")
    );
    assert_eq!(
        (event["start_date"].as_str(), event["importance"].as_i64()),
        (Some("2025-03"), Some(7))
    );
    assert!(
        row(&out, &s.parent).unwrap()["data"]
            .get("picture")
            .is_none()
    );
    assert!(
        out["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["key"] == s.lane.as_str())
    );
    let roles: Vec<_> = out["links"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|l| l["from_id"] == s.event.as_str() || l["from_id"] == s.parent.as_str())
        .map(|l| l["role"].as_str().unwrap())
        .collect();
    assert!(
        roles.contains(&"related") && roles.contains(&"mention"),
        "{roles:?}"
    );

    // What it wrote is searchable and in the change log, and a second run changes nothing.
    let found = pg
        .search_entries(user, ns, Some(&s.event), None, None, 5)
        .await
        .unwrap();
    assert!(!found.as_array().unwrap().is_empty());
    let again = pg.import(&s.doc, false).await.unwrap();
    assert_eq!(
        (
            again["added"].as_i64(),
            again["already_here"].as_i64(),
            again["links"].as_i64()
        ),
        (Some(0), Some(3), Some(0))
    );
}

#[tokio::test]
async fn a_bad_row_imports_nothing() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let mut s = sample();
    s.doc["entries"][2]["importance"] = json!(99);
    let err = pg.import(&s.doc, false).await.unwrap_err().to_string();
    assert!(err.contains(&s.event), "{err}");
    assert!(row(&pg.export(user, ns).await.unwrap(), &s.parent).is_none());

    let err = pg
        .import(&json!({"hello": "world"}), false)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("not a memr export"), "{err}");
}

#[tokio::test]
async fn import_writes_history_once_and_links_entries_already_here_by_title() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    let (here, later, title) = (
        format!("note:here-{tag}"),
        format!("note:later-{tag}"),
        format!("Later page {tag}"),
    );
    let doc = |e: Value| json!({"format": "memr-export", "version": 1, "entries": [e]});
    // An entry already here names one that is not here yet: its [[link]] resolves once the import brings it.
    pg.import(
        &doc(
            json!({"id": here, "kind": "note", "type": "note", "title": format!("Here {tag}"),
            "body": format!("Waiting for [[{title}]].")}),
        ),
        false,
    )
    .await
    .unwrap();
    pg.import(
        &doc(json!({"id": later, "kind": "note", "type": "note", "title": title})),
        false,
    )
    .await
    .unwrap();

    let out = pg.export(user, ns).await.unwrap();
    assert!(
        out["links"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["from_id"] == here.as_str()
                && l["to_id"] == later.as_str()
                && l["role"] == "mention"),
        "no mention link from {here} to {later}"
    );
    for id in [&here, &later] {
        let changes: Vec<_> = out["history"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|h| h["row_id"] == id.as_str())
            .collect();
        assert_eq!(changes.len(), 1, "{id}: {changes:?}");
        assert_eq!(
            (changes[0]["action"].as_str(), changes[0]["actor"].as_str()),
            (Some("create"), Some("import"))
        );
        assert_eq!(changes[0]["after"]["id"], id.as_str());
    }
}

#[tokio::test]
async fn import_names_a_bad_entry_deep_in_a_tree_and_finds_circles() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    let page = |id: &str, parent: Option<&str>| json!({"id": id, "kind": "note", "type": "page", "title": format!("T {id}"), "parent_id": parent});
    let (a, b, c) = (
        format!("page:a-{tag}"),
        format!("page:b-{tag}"),
        format!("page:c-{tag}"),
    );
    // A child of a child, listed first, that the database refuses (an event inside a page).
    let mut bad = page(&c, Some(&b));
    bad["kind"] = json!("event");
    bad["type"] = json!("event");
    let doc = json!({"format": "memr-export", "version": 1,
        "entries": [bad, page(&b, Some(&a)), page(&a, None)]});
    let err = pg.import(&doc, false).await.unwrap_err().to_string();
    assert!(err.contains(&c), "{err}");
    assert!(row(&pg.export(user, ns).await.unwrap(), &a).is_none());

    let circle = json!({"format": "memr-export", "version": 1,
        "entries": [page(&a, Some(&b)), page(&b, Some(&a)), page(&c, None)]});
    let err = pg.import(&circle, false).await.unwrap_err().to_string();
    assert!(err.contains("circle"), "{err}");

    let twice =
        json!({"format": "memr-export", "version": 1, "entries": [page(&a, None), page(&a, None)]});
    let err = pg.import(&twice, false).await.unwrap_err().to_string();
    assert!(err.contains(&a), "{err}");
}

/// Thousands of entries in one file, nested three deep, with links: all of it arrives, in one go.
#[tokio::test]
async fn a_large_import_arrives_whole() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut entries = Vec::new();
    let mut links = Vec::new();
    for p in 0..50 {
        let project = format!("project:big-{tag}-{p}");
        entries.push(json!({"id": project, "kind": "note", "type": "project", "title": format!("Big {tag} {p}")}));
        for t in 0..20 {
            let todo = format!("todo:big-{tag}-{p}-{t}");
            // Children before their parents, and text that names other entries.
            entries.insert(0, json!({"id": format!("{todo}-x"), "kind": "note", "type": "todo", "title": format!("Sub {todo}"),
                "parent_id": todo, "data": {"status": "open"}}));
            entries.push(json!({"id": todo, "kind": "note", "type": "todo", "title": format!("Do {todo}"),
                "parent_id": project, "body": format!("For [[Big {tag} {p}]]"), "data": {"status": "open"}}));
            links.push(json!({"namespace_id": "x", "to_namespace_id": "x", "from_id": todo, "to_id": format!("project:big-{tag}-{}", (p + 1) % 50), "role": "related"}));
        }
    }
    let n = entries.len();
    let doc = json!({"format": "memr-export", "version": 1, "entries": entries, "links": links});
    let r = pg.import(&doc, false).await.unwrap();
    assert_eq!(
        (
            r["added"].as_u64(),
            r["links"].as_u64(),
            r["parents_dropped"].as_u64()
        ),
        (Some(n as u64), Some(1000), Some(0))
    );
    let out = pg.export(user, ns).await.unwrap();
    let sub = row(&out, &format!("todo:big-{tag}-7-3-x")).unwrap();
    assert_eq!(sub["parent_id"], format!("todo:big-{tag}-7-3"));
    let mentions = out["links"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|l| {
            l["role"] == "mention"
                && l["from_id"]
                    .as_str()
                    .unwrap()
                    .starts_with(&format!("todo:big-{tag}"))
        })
        .count();
    assert_eq!(mentions, 1000);
    // The database is shared with the tests that run after this one (the app's browser tests among them): 2,000 open
    // to-dos left behind would make every to-do list they load slow.
    let admin = std::env::var("MEMR_TEST_PG").unwrap();
    let (db, conn) = tokio_postgres::connect(&admin, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    let big = format!("%:big-{tag}-%");
    db.execute(
        "delete from entry where namespace_id = $1 and id like $2",
        &[&ns, &big],
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn an_old_public_entry_comes_in_private() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let id = format!("memory:kept-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let doc = json!({"format": "memr-export", "version": 1, "links": [], "history": [],
        "entries": [{"id": id, "kind": "note", "type": "memory", "title": format!("Title {id}"), "visibility": "public"}]});
    let r = pg.import(&doc, false).await.unwrap();
    assert_eq!(r["added"], 1, "{r}");
    let out = pg.export(user, ns).await.unwrap();
    assert_eq!(row(&out, &id).unwrap()["visibility"], "private");
}

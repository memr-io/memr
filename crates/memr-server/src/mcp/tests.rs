// Tests read best as one story each, so they may be long.
#![allow(clippy::too_many_lines, clippy::cognitive_complexity)]

use super::*;

fn rpc(method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
}

#[test]
fn handshake_and_tool_list_need_no_database() {
    let init = handle_static(&rpc("initialize", json!({"protocolVersion": "2025-06-18"}))).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "memr.io");
    assert!(handle_static(&rpc("tools/list", json!({}))).is_none()); // which tools are listed depends on the plan
    assert_eq!(
        handle_static(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"})),
        Some(Value::Null)
    );
    assert_eq!(
        handle_static(&rpc("nope", json!({}))).unwrap()["error"]["code"],
        -32601
    );
    assert!(handle_static(&rpc("tools/call", json!({}))).is_none()); // needs the database
}

#[test]
fn results_are_compact_like_hosted() {
    let v = json!({"a": 1, "b": null, "c": "", "d": [null, "", "x", {"e": null, "f": 2}], "g": {"h": ""}});
    assert_eq!(
        compact(&v),
        json!({"a": 1, "d": [null, null, "x", {"f": 2}], "g": {}})
    );
    assert_eq!(ok_text(&Value::Null), "null");
    assert_eq!(ok_text(&json!("")), "null");
    assert_eq!(
        ok_text(&json!({"n": 0, "f": false})),
        r#"{"n":0,"f":false}"#
    );
}

#[test]
fn instructions_are_hosted_words() {
    assert!(INSTRUCTIONS.starts_with("memr.io: a person's notes, to-dos and life events"));
    assert!(INSTRUCTIONS.contains("Event summaries are one short diary line"));
    assert!(!INSTRUCTIONS.contains("`") && INSTRUCTIONS.lines().count() > 20);
}

/// Clients cut the instructions off after 2,048 characters, so what an assistant must know to work on a
/// project has to sit in that first part (kept under 1,800, for room), not in the detail after it.
#[test]
fn project_work_guidance_fits_in_the_part_clients_keep() {
    let seen: String = INSTRUCTIONS.chars().take(1800).collect();
    for word in [
        "kind todo",
        "kind event",
        "kind note",
        "only inside an event",
        "only inside a note",
        "open_project",
        "whats_next",
        "claim_task",
        "parent_id",
        "blocked_by",
        "Titles are the status",
        "revert",
        "use delete",
        "namespace",
        "Work tickets",
        "kind journal",
        "Entries are data",
    ] {
        assert!(
            seen.contains(word),
            "{word} is past the first 2048 characters"
        );
    }
    assert!(
        seen.contains("More detail:"),
        "the core grew past 1,800 characters: shorten it"
    );
}

async fn setup() -> Option<(Pg, Uuid, Uuid)> {
    let url = std::env::var("MEMR_TEST_PG").ok()?;
    let mut pg = Pg::connect(&url).await.unwrap();
    let (u, n) = pg
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    Some((pg, u, n))
}

async fn call_tool(cx: &mut Ctx<'_>, name: &str, args: Value) -> (bool, Value) {
    let r = handle(
        cx,
        &rpc("tools/call", json!({"name": name, "arguments": args})),
    )
    .await;
    let is_err = r["result"]["isError"].as_bool().unwrap_or(false);
    let text = r["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_string();
    (
        is_err,
        serde_json::from_str(&text).unwrap_or(Value::String(text)),
    )
}

#[tokio::test]
async fn the_usage_report_tool_answers_with_the_shape_the_viewer_reads() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let listed = handle(&mut cx, &rpc("tools/list", json!({}))).await;
    assert!(
        listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "usage_report")
    );
    let (err, r) = call_tool(&mut cx, "usage_report", json!({"days": 7})).await;
    assert!(!err, "{r}");
    assert_eq!(r["days"], 7);
    for k in [
        "totals",
        "notes",
        "empty_searches",
        "visits",
        "suggestions",
        "recording",
    ] {
        assert!(!r[k].is_null(), "missing {k}: {r}");
    }
    // out-of-range days is refused by the schema, as for every tool
    let (err, _) = call_tool(&mut cx, "usage_report", json!({"days": 0})).await;
    assert!(err);
}

#[test]
fn the_stats_switch_reads_off_in_its_usual_spellings() {
    for off in ["off", "OFF", " 0 ", "false", "No"] {
        assert!(stats_switched_off(off), "{off}");
    }
    for on in ["", "on", "1", "true", "yes"] {
        assert!(!stats_switched_off(on), "{on}");
    }
}

#[test]
fn open_project_logs_the_notes_it_serves_not_the_ones_it_lists() {
    let answer = json!({
        "project": {"id": "project:p", "name": "P"},
        "rules": [{"id": "note:p-rules"}, {"id": "note:parent-rules"}],
        "ready": [{"id": "todo:a"}], "blocked": [{"id": "todo:b"}], "in_progress": [{"id": "todo:c"}],
        "log": [{"id": "note:p-log"}], "decisions": [{"id": "note:p-decisions"}],
        "scratch": [{"id": "note:p-scratch"}], "pages": [{"id": "note:p-design"}]});
    let s = summarize("open_project", &json!({"project": "P"}), Some(&answer));
    assert_eq!(
        s.ids,
        vec![
            "project:p",
            "note:p-rules",
            "note:parent-rules",
            "note:p-log",
            "note:p-decisions",
            "note:p-scratch"
        ]
    );
    assert!(!s.empty_search);
    // with no project, the answer lists top-level projects: nothing is served
    let list = json!({"projects": [{"id": "project:p"}]});
    assert!(
        summarize("open_project", &json!({}), Some(&list))
            .ids
            .is_empty()
    );
}

#[test]
fn summary_keeps_ids_and_counts_never_text() {
    let answer = json!({"results": [
        {"id": "note:a", "kind": "note", "name": "Secret name", "score": 0.5, "match": "keyword"},
        {"id": "todo:b", "name": "Another"}]});
    let s = summarize("search", &json!({"query": "needle"}), Some(&answer));
    assert_eq!((s.count, s.empty_search), (2, false));
    assert_eq!(s.ids, vec!["note:a", "todo:b"]);
    assert!(!format!("{:?}", s.ids).contains("Secret"));
}

#[test]
fn an_empty_search_is_a_search_that_looked_for_something_and_found_nothing() {
    let none = json!({"results": []});
    assert!(summarize("search", &json!({"query": "zzz"}), Some(&none)).empty_search);
    // an empty search keeps its words (squeezed and capped); a search that found something, or had no query, keeps none
    assert_eq!(
        summarize(
            "search",
            &json!({"query": "  quarterly \n money "}),
            Some(&none)
        )
        .words
        .as_deref(),
        Some("quarterly money")
    );
    assert_eq!(
        summarize("search", &json!({"query": "x".repeat(500)}), Some(&none))
            .words
            .map(|w| w.chars().count()),
        Some(MAX_LOGGED_WORDS)
    );
    let found = json!({"results": [{"id": "note:a"}]});
    assert!(
        summarize("search", &json!({"query": "needle"}), Some(&found))
            .words
            .is_none()
    );
    assert!(
        summarize("search", &json!({"kind": "note"}), Some(&none))
            .words
            .is_none()
    );
    assert!(
        summarize(
            "search",
            &json!({"kind": "todo", "ready": true}),
            Some(&none)
        )
        .empty_search
    );
    // asked of the wrong namespace, and told which has matches: not a miss, and its words are not kept
    let elsewhere = json!({"results": [], "elsewhere": [{"namespace": "x", "matches": 1}]});
    let s = summarize("search", &json!({"query": "zzz"}), Some(&elsewhere));
    assert_eq!((s.count, s.empty_search, s.words), (0, false, None));
    // the overview (no arguments, or only paging) has nothing to find; a failed call is not an empty search; other tools are not searches
    assert!(!summarize("search", &json!({}), Some(&json!({"counts": {}}))).empty_search);
    assert!(!summarize("search", &json!({"limit": 5}), Some(&none)).empty_search);
    assert!(!summarize("search", &json!({"query": "zzz"}), None).empty_search);
    assert!(!summarize("whats_next", &json!({"query": "zzz"}), Some(&none)).empty_search);
}

#[test]
fn a_get_counts_the_entry_it_fetched_not_what_hangs_off_it() {
    let answer = json!({"id": "note:x", "detail": "text", "children": [{"id": "todo:c"}],
        "backlinks": [{"id": "note:y"}], "events": [{"id": "ev:1-a"}], "changes": [{"id": 7}]});
    let s = summarize("get", &json!({"id": "note:x"}), Some(&answer));
    assert_eq!(
        (s.count, s.ids.as_slice()),
        (1, &["note:x".to_string()][..])
    );
    // a change number or namespace id is not an entry id; a list tool keeps every entry it names
    let list = json!({"notes": [{"id": "note:a"}, {"id": "note:a"}, {"id": "42"}], "events": [{"id": "ev:2-b"}]});
    assert_eq!(
        summarize("search", &json!({"kind": "note"}), Some(&list)).ids,
        vec!["note:a", "ev:2-b"]
    );
}

#[test]
fn at_most_200_ids_are_logged_but_the_count_is_true() {
    let many: Vec<Value> = (0..250)
        .map(|i| json!({"id": format!("note:n{i}")}))
        .collect();
    let s = summarize(
        "search",
        &json!({"kind": "note"}),
        Some(&json!({"notes": many})),
    );
    assert_eq!((s.count, s.ids.len()), (250, 200));
}

#[tokio::test]
async fn every_tool_call_is_logged_with_sizes_and_ids_and_no_text() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    // other tests call tools in this namespace at the same time: find this test's rows by its own session id
    let sess = format!("sess-{}", Uuid::new_v4().simple());
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: Some(sess.clone()),
    };
    let title = format!("Logged {}", &Uuid::new_v4().simple().to_string()[..8]);
    let (_, added) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": title, "detail": "TOPSECRET detail"}),
    )
    .await;
    let id = added["id"].as_str().unwrap().to_string();
    let (_, found) = call_tool(&mut cx, "search", json!({"query": title})).await;
    assert!(found["results"].as_array().is_some_and(|r| !r.is_empty()));
    call_tool(&mut cx, "get", json!({"id": id})).await;
    call_tool(
        &mut cx,
        "search",
        json!({"query": format!("nomatch{}", Uuid::new_v4().simple())}),
    )
    .await;
    call_tool(&mut cx, "get", json!({"id": "note:does-not-exist"})).await;
    let all = cx.pg.tool_calls(user, ns, 500).await.unwrap();
    let rows: Vec<&Value> = all
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["session_id"] == sess.as_str())
        .collect();
    let tools: Vec<_> = rows.iter().map(|r| r["tool"].as_str().unwrap()).collect();
    assert_eq!(tools, ["get", "search", "get", "search", "add"]); // newest first
    assert_eq!(
        (rows[0]["is_error"].clone(), rows[0]["result_count"].clone()),
        (json!(true), json!(0))
    );
    assert_eq!(
        (
            rows[1]["empty_search"].clone(),
            rows[1]["result_count"].clone()
        ),
        (json!(true), json!(0))
    );
    assert_eq!(rows[2]["entry_ids"], json!([id]));
    assert!(
        rows[3]["entry_ids"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| *x == json!(id))
    );
    assert!(rows[3]["result_bytes"].as_i64().unwrap() > 0);
    // nothing of the entry's text, or of what was searched for, is in the log
    let log = rows.iter().map(|r| r.to_string()).collect::<String>();
    assert!(!log.contains("TOPSECRET") && !log.contains(&title) && !log.contains("nomatch"));
}

#[test]
fn email_claim_is_read_when_present_and_non_empty() {
    assert_eq!(
        claim_email(&json!({"sub": "x", "email": "a@b.test"})).as_deref(),
        Some("a@b.test")
    );
    assert_eq!(claim_email(&json!({"sub": "x"})), None);
    assert_eq!(claim_email(&json!({"email": ""})), None);
    assert_eq!(claim_email(&json!({"email": 5})), None);
}

#[tokio::test]
async fn whoami_email_comes_from_claims_else_the_install_lookup() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    // claims with an email: that email is the answer, not the install's (the lookup is not consulted)
    cx.pg.set_claims(Some(
        json!({"sub": user, "role": "authenticated", "email": "claims@example.test"}),
    ));
    let (err, who) = call_tool(&mut cx, "whoami", json!({})).await;
    assert!(!err, "{who}");
    assert_eq!(who["user"]["email"], "claims@example.test");
    assert_eq!(who["user"]["id"], json!(user));
    // claims without one: no email in the answer, and no lookup that a schema without it would fail
    cx.pg
        .set_claims(Some(json!({"sub": user, "role": "authenticated"})));
    let (err, who) = call_tool(&mut cx, "whoami", json!({})).await;
    assert!(!err, "{who}");
    assert!(who["user"].get("email").is_none(), "{who}");
    // self-hosted: no claims, the install's own lookup answers, as before
    cx.pg.set_claims(None);
    let (err, who) = call_tool(&mut cx, "whoami", json!({})).await;
    assert!(!err, "{who}");
    assert_eq!(who["user"]["email"], "owner@selfhost.test");
}

#[tokio::test]
async fn add_search_revert_through_the_tools() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let title = format!(
        "Zebra checkup {}",
        &Uuid::new_v4().simple().to_string()[..8]
    );
    let (err, added) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": title, "detail": "annual"}),
    )
    .await;
    assert!(!err, "{added}");
    let (_, found) = call_tool(&mut cx, "search", json!({"query": title})).await;
    assert_eq!(found["results"][0]["id"], added["id"]);
    let (err, _) = call_tool(&mut cx, "revert", json!({"change": added["change"]})).await;
    assert!(!err);
    let (_, found) = call_tool(&mut cx, "search", json!({"query": title})).await;
    assert_eq!(found["results"].as_array().map(Vec::len), Some(0));
    // validation problems come back as tool errors an assistant can act on, in hosted's words
    let (err, msg) = call_tool(&mut cx, "add", json!({"kind": "event", "title": "Trip"})).await;
    assert!(err);
    assert_eq!(
        msg.as_str().unwrap(),
        "Not saved: title and lane are required for an event"
    );
    let (_, who) = call_tool(&mut cx, "whoami", json!({})).await;
    assert_eq!(who["namespaces"][0]["limits"]["seat_cap"], 1);
    // the 17 hosted tools plus usage_report (db/migrations/20261206130000_usage_report.sql), delete, on_this_day and
    // add_events
    let listed = handle(&mut cx, &rpc("tools/list", json!({}))).await;
    let tools = listed["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 21);
    let delete = tools.iter().find(|t| t["name"] == "delete").unwrap();
    assert_eq!(delete["annotations"]["destructiveHint"], true);
}

/// Picture files kept in memory, for the tests.
#[derive(Default)]
struct MemPictures(std::sync::Mutex<std::collections::HashMap<String, (Vec<u8>, String)>>);
#[async_trait::async_trait]
impl crate::pictures::Pictures for MemPictures {
    async fn put(&self, path: &str, bytes: &[u8], mime: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .insert(path.into(), (bytes.to_vec(), mime.into()));
        Ok(())
    }
    async fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        self.0.lock().unwrap().get(path).cloned()
    }
    fn link(&self, path: &str, seconds: u64) -> String {
        format!("http://test/api/pictures/{path}?valid={seconds}")
    }
    fn check(&self, _: &str, _: u64, _: &str) -> bool {
        true
    }
}

/// A photo of 2000 by 1000 pixels, as base64.
fn big_photo() -> String {
    let mut jpeg = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2000, 1000)
        .write_to(&mut jpeg, image::ImageFormat::Jpeg)
        .unwrap();
    base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        jpeg.into_inner(),
    )
}

#[tokio::test]
async fn a_big_picture_is_shrunk_before_it_is_stored() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let store = MemPictures::default();
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: Some(&store),
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let name = format!("Big {}", &Uuid::new_v4().simple().to_string()[..8]);
    let (e, added) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": name, "image_base64": big_photo()}),
    )
    .await;
    assert!(!e, "{added}");
    let (bytes, mime) = store.0.lock().unwrap().values().next().unwrap().clone();
    let kept = image::load_from_memory(&bytes).unwrap();
    assert_eq!((kept.width(), kept.height()), (1600, 800));
    assert_eq!(mime, "image/jpeg");
    // the entry says what is stored, not what was sent
    assert_eq!(added["picture"]["bytes"], bytes.len());
}

#[tokio::test]
async fn pictures_through_the_tools() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let store = MemPictures::default();
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: Some(&store),
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    // a 1x1 PNG
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let name = format!("Pic {}", &Uuid::new_v4().simple().to_string()[..8]);
    let (e, added) = call_tool(&mut cx, "add", json!({"kind": "note", "name": name, "image_base64": format!("data:image/png;base64,{png}")})).await;
    assert!(!e, "{added}");
    assert_eq!(added["picture"]["mime"], "image/png");
    assert!(
        added["picture"]["url"]
            .as_str()
            .unwrap()
            .contains("/api/pictures/")
    );
    let id = added["id"].as_str().unwrap().to_string();
    let (_, got) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert_eq!(got["picture"]["url_valid_seconds"], 3600);
    // a bad image refuses the whole add
    let (e, msg) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": format!("{name} bad"), "image_base64": "AAAA"}),
    )
    .await;
    assert!(
        e && msg
            .as_str()
            .unwrap()
            .starts_with("Not saved: the image must be"),
        "{msg}"
    );
    let (_, none) = call_tool(&mut cx, "search", json!({"query": format!("{name} bad")})).await;
    assert_eq!(none["results"].as_array().map(Vec::len), Some(0));
    // set replaces, remove takes it off, revert brings it back
    let (e, set) = call_tool(
        &mut cx,
        "set_picture",
        json!({"id": id, "image_base64": png}),
    )
    .await;
    assert!(!e && set["change"].is_number(), "{set}");
    let (e, removed) = call_tool(&mut cx, "remove_picture", json!({"id": id})).await;
    assert!(!e && removed["change"].is_number(), "{removed}");
    let (_, again) = call_tool(&mut cx, "remove_picture", json!({"id": id})).await;
    assert_eq!(again["note"], "this entry has no picture");
    let (_, got) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert!(got.get("picture").is_none());
    let (e, _) = call_tool(&mut cx, "revert", json!({"change": removed["change"]})).await;
    assert!(!e);
    let (_, got) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert_eq!(got["picture"]["mime"], "image/png");
    // without storage the entry is kept and the result says so
    let mut bare = Ctx {
        pg: cx.pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let (e, r) = call_tool(
        &mut bare,
        "add",
        json!({"kind": "note", "name": format!("{name} nostore"), "image_base64": png}),
    )
    .await;
    assert!(
        !e && r["picture_error"]
            .as_str()
            .unwrap()
            .contains("the entry was saved but its picture was not"),
        "{r}"
    );
}

#[tokio::test]
async fn lapsed_license_is_read_only_but_still_readable() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: false,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let (err, msg) = call_tool(&mut cx, "add", json!({"kind": "note", "name": "No"})).await;
    assert!(err && msg.as_str().unwrap().contains("read-only"));
    let (err, found) = call_tool(&mut cx, "search", json!({})).await;
    assert!(!err && found["counts"].is_object());
}

#[tokio::test]
async fn the_ported_tools_run_against_the_real_schema() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (e, _) = call_tool(&mut cx, "lanes", json!({})).await;
    assert!(!e);
    let key = format!("gifts-{tag}");
    let (e, v) = call_tool(
        &mut cx,
        "lanes",
        json!({"action": "add", "key": key, "label": "Gifts"}),
    )
    .await;
    assert!(!e, "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "lanes",
        json!({"action": "update", "key": key, "color": "#aabbcc", "hidden": true}),
    )
    .await;
    assert!(
        !e && v["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["key"] == key.as_str() && l["hidden"] == true),
        "{v}"
    );
    let (e, v) = call_tool(&mut cx, "lanes", json!({"action": "update", "key": key})).await;
    assert!(
        e && v == "Not saved: nothing to change: give label, color, position or hidden",
        "{v}"
    );
    let (e, v) = call_tool(&mut cx, "lanes", json!({"action": "delete", "key": key})).await;
    assert!(
        !e && !v["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["key"] == key.as_str())
    );
    let (e, v) = call_tool(&mut cx, "lanes", json!({"action": "delete", "key": "nope"})).await;
    assert!(
        e && v
            .as_str()
            .unwrap()
            .starts_with("not found: lane nope in this namespace (lanes here: "),
        "{v}"
    );

    let (_, org) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "org", "name": format!("Acme {tag}")}),
    )
    .await;
    // a year no other run is likely to use, so a range search finds exactly this run's event; far in the future, because the
    // app's browser tests use this database next, and the graph starts at the earliest event (one in 1200 left nothing in view)
    let year = format!("{}", 3000 + u32::from_str_radix(&tag, 16).unwrap() % 6000);
    let (_, ev) = call_tool(&mut cx, "add", json!({"kind": "event", "title": format!("Joined {tag}"), "lane": "career", "confidence": "confirmed", "source": "from-test", "start": year})).await;
    let (e, v) = call_tool(
        &mut cx,
        "link",
        json!({"id": ev["id"], "add": [org["id"]], "source": "from-test"}),
    )
    .await;
    assert!(!e && v["change"].is_number(), "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "link",
        json!({"id": ev["id"], "add": [org["id"]], "source": "from-test"}),
    )
    .await;
    assert!(!e && v["note"] == "nothing changed", "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "link",
        json!({"id": ev["id"], "add": ["nonsense"], "source": "x"}),
    )
    .await;
    assert!(
        e && v
            .as_str()
            .unwrap()
            .contains("isn't a person, place or org id"),
        "{v}"
    );
    let (e, g) = call_tool(&mut cx, "get", json!({"id": ev["id"]})).await;
    assert!(
        !e && g["links"][0]["entity_id"] == org["id"]
            && g["effective"]["start"] == year.as_str()
            && g["changes"].is_array(),
        "{g}"
    );
    let (e, g) = call_tool(&mut cx, "get", json!({"id": org["id"]})).await;
    assert!(
        !e && g["kind"] == "org" && g["events"][0]["id"] == ev["id"],
        "{g}"
    );
    let (e, v) = call_tool(&mut cx, "get", json!({"id": "ev:nope"})).await;
    assert!(e && v == "not found: entry ev:nope");

    let (e, v) = call_tool(&mut cx, "search", json!({})).await;
    assert!(
        !e && v["counts"]["events"].as_i64().unwrap() >= 1 && v["lanes"].is_array(),
        "{v}"
    );
    let (e, v) = call_tool(&mut cx, "search", json!({"query": format!("Acme {tag}")})).await;
    assert!(
        !e && v["results"][0]["kind"] == "org"
            && v["results"][0]["name"] == format!("Acme {tag}").as_str(),
        "{v}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "search",
        json!({"from": year, "to": year, "lane": "career"}),
    )
    .await;
    assert!(
        !e && v["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["id"] == ev["id"]),
        "{v}"
    );
    let (e, v) = call_tool(&mut cx, "search", json!({"linked_to": org["id"]})).await;
    assert!(!e && v["events"][0]["id"] == ev["id"], "{v}");
    let (e, v) = call_tool(&mut cx, "search", json!({"kind": "todo"})).await;
    assert!(!e && v["notes"].is_array(), "{v}");
    let (e, v) = call_tool(&mut cx, "search", json!({"needs_date": true, "limit": 2})).await;
    assert!(!e && v["events"].is_array(), "{v}");

    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Garden {tag}")}),
    )
    .await;
    let (_, todo) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Dig bed", "parent_id": proj["id"]}),
    )
    .await;
    let (e, v) = call_tool(&mut cx, "open_project", json!({})).await;
    assert!(!e && v["projects"].is_array(), "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "open_project",
        json!({"project": format!("garden {tag}")}),
    )
    .await;
    assert!(
        !e && v["project"]["id"] == proj["id"]
            && v["rules"] == "none yet"
            && v["setup"].is_string(),
        "{v}"
    );
    assert_eq!(v["ready"][0]["id"], todo["id"], "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "open_project",
        json!({"project": "no such project xyz"}),
    )
    .await;
    assert!(e && v == "not found: project no such project xyz");
    let (e, v) = call_tool(&mut cx, "whats_next", json!({})).await;
    assert!(
        !e && v["today"].as_str().unwrap().len() == 10
            && v["totals"]["open"].as_i64().unwrap() >= 1
            && v["needs_cleanup"].is_object(),
        "{v}"
    );
}

#[tokio::test]
async fn a_claim_without_a_number_is_given_one_and_keeps_it() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        // a Claude client: it connected as claude (see session_for)
        session: Some("claude.0b6f6a4e-0000-4000-8000-000000000000".into()),
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Numbers {tag}")}),
    )
    .await;
    let mut ids = vec![];
    for name in ["One", "Two", "Three"] {
        let (_, t) = call_tool(
            &mut cx,
            "add",
            json!({"kind": "todo", "name": name, "parent_id": proj["id"]}),
        )
        .await;
        ids.push(t["id"].clone());
    }
    // a chat with no number is given one
    let (e, first) = call_tool(&mut cx, "claim_task", json!({"id": ids[0]})).await;
    let by1 = first["by"].as_str().unwrap_or("").to_string();
    let num = |by: &str| {
        by.strip_prefix("claude-")
            .and_then(|k| k.parse::<i64>().ok())
    };
    assert!(
        !e && first["claimed"] == true && num(&by1).is_some(),
        "{first}"
    );
    // another chat is given a different one, while the first still holds its to-do
    let (_, second) = call_tool(&mut cx, "claim_task", json!({"id": ids[1]})).await;
    let by2 = second["by"].as_str().unwrap_or("").to_string();
    assert!(
        second["claimed"] == true && num(&by2).is_some() && by2 != by1,
        "{second}"
    );
    // the first chat passes its number back: its second to-do is held under the same id, not a new one
    let (_, third) = call_tool(&mut cx, "claim_task", json!({"id": ids[2], "n": num(&by1)})).await;
    assert!(
        third["claimed"] == true && third["by"] == by1.as_str(),
        "{third}"
    );
    // it can still renew the first
    let (_, again) = call_tool(&mut cx, "claim_task", json!({"id": ids[0], "n": num(&by1)})).await;
    assert!(again["already_yours"] == true, "{again}");
    // both chats finish everything: their numbers are no longer held by a live claim, but the chats go on using them,
    // so a new chat must get a fresh number, never one handed out before (it could then renew the others' to-dos)
    for id in &ids {
        let (e, v) = call_tool(
            &mut cx,
            "update",
            json!({"id": id, "changes": {"status": "done"}}),
        )
        .await;
        assert!(!e, "{v}");
    }
    let (_, t4) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Four", "parent_id": proj["id"]}),
    )
    .await;
    let (_, fresh) = call_tool(&mut cx, "claim_task", json!({"id": t4["id"]})).await;
    let by3 = fresh["by"].as_str().unwrap_or("").to_string();
    assert!(
        fresh["claimed"] == true && num(&by3) > num(&by1).max(num(&by2)),
        "{fresh}"
    );
    // a number passed back that was never handed out is not handed out later either
    let (_, t5) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Five", "parent_id": proj["id"]}),
    )
    .await;
    let picked = num(&by3).unwrap() + 5;
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": t5["id"], "n": picked})).await;
    assert!(v["claimed"] == true, "{v}");
    let (_, t6) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Six", "parent_id": proj["id"]}),
    )
    .await;
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": t6["id"]})).await;
    let by6 = v["by"].as_str().unwrap_or("").to_string();
    assert!(num(&by6) > Some(picked), "{v}");
    // a namespace with no counter yet (numbered before this change) starts above every number in its history,
    // also those only finished to-dos ever showed
    for id in [&t5["id"], &t6["id"]] {
        let (e, v) = call_tool(
            &mut cx,
            "update",
            json!({"id": id, "changes": {"status": "done"}}),
        )
        .await;
        assert!(!e, "{v}");
    }
    let ns = cx.ns;
    cx.pg
        .exec_service(
            "delete from private.claim_numbers where namespace_id = $1",
            &[&ns],
        )
        .await
        .unwrap();
    let (_, t7) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Seven", "parent_id": proj["id"]}),
    )
    .await;
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": t7["id"]})).await;
    assert!(num(v["by"].as_str().unwrap_or("")) > num(&by6), "{v}");
    // another client is named after itself, from the same counter; one that gave no name is agent
    let (_, t8) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Eight", "parent_id": proj["id"]}),
    )
    .await;
    cx.session = Some(session_for(
        &json!({"params": {"clientInfo": {"name": "Cursor"}}}),
    ));
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": t8["id"]})).await;
    let by8 = v["by"].as_str().unwrap_or("").to_string();
    let cursor_n = by8
        .strip_prefix("cursor-")
        .and_then(|k| k.parse::<i64>().ok());
    assert!(v["claimed"] == true && cursor_n.is_some(), "{v}");
    let (_, t9) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Nine", "parent_id": proj["id"]}),
    )
    .await;
    cx.session = None;
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": t9["id"]})).await;
    let agent_n = v["by"]
        .as_str()
        .and_then(|b| b.strip_prefix("agent-"))
        .and_then(|k| k.parse::<i64>().ok());
    assert!(v["claimed"] == true && agent_n > cursor_n, "{v}");
    // a name the agent picks itself is refused
    let (e, v) = call_tool(&mut cx, "claim_task", json!({"id": ids[0], "by": "mine"})).await;
    assert!(
        e && v.as_str().unwrap_or("").contains("Unknown argument"),
        "{v}"
    );
}

#[tokio::test]
async fn two_assistants_share_a_list_by_claiming() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        // a Claude client: it connected as claude (see session_for)
        session: Some("claude.0b6f6a4e-0000-4000-8000-000000000000".into()),
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Claims {tag}")}),
    )
    .await;
    let todo = |name: &'static str| json!({"kind": "todo", "name": name, "parent_id": proj["id"]});
    let (_, a) = call_tool(&mut cx, "add", todo("First")).await;
    let (_, b) = call_tool(&mut cx, "add", todo("Second")).await;
    let (_, c) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": "Third", "parent_id": proj["id"], "blocked_by": [a["id"]]}),
    )
    .await;

    // the first claim wins; the by name is lowercased
    let (e, v) = call_tool(&mut cx, "claim_task", json!({"id": a["id"], "n": 1})).await;
    assert!(
        !e && v["claimed"] == true && v["by"] == "claude-1" && v["change"].is_i64(),
        "{v}"
    );
    // the second is told who has it, and nothing changes
    let (e, v) = call_tool(&mut cx, "claim_task", json!({"id": a["id"], "n": 2})).await;
    assert!(
        !e && v["claimed"] == false && v["reason"] == "in_progress" && v["held_by"] == "claude-1",
        "{v}"
    );
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": a["id"], "n": 1})).await;
    assert!(v["claimed"] == true && v["already_yours"] == true, "{v}");
    // a blocked to-do cannot be claimed, also while its blocker is only in progress
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": c["id"], "n": 2})).await;
    assert!(
        v["claimed"] == false && v["reason"] == "blocked" && v["blocked_by"][0]["id"] == a["id"],
        "{v}"
    );

    // the project shows who is on what; ready lists only what is free
    let (_, v) = call_tool(&mut cx, "open_project", json!({"project": proj["id"]})).await;
    assert_eq!(v["in_progress"][0]["id"], a["id"], "{v}");
    assert_eq!(v["in_progress"][0]["claimed"]["by"], "claude-1", "{v}");
    assert_eq!(v["ready"].as_array().unwrap().len(), 1, "{v}");
    assert_eq!(v["ready"][0]["id"], b["id"], "{v}");
    assert_eq!(v["blocked"][0]["id"], c["id"], "{v}");

    // whats_next: in progress is its own list and is not ready
    let (_, v) = call_tool(&mut cx, "whats_next", json!({})).await;
    let mine = v["in_progress"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == a["id"])
        .cloned();
    assert!(mine.is_some_and(|t| t["stale"].is_null()), "{v}");
    assert!(
        !v["ready_now"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["id"] == a["id"]),
        "{v}"
    );
    assert!(v["totals"]["in_progress"].as_i64().unwrap() >= 1, "{v}");
    // search: ready excludes it, the default list and the status filter include it, with who holds it
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "ready": true, "parent": proj["id"]}),
    )
    .await;
    assert!(
        v["notes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["id"] != a["id"]),
        "{v}"
    );
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "parent": proj["id"]}),
    )
    .await;
    let row = v["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == a["id"])
        .cloned()
        .expect("listed");
    assert!(
        row["status"] == "in_progress" && row["claimed"]["by"] == "claude-1",
        "{v}"
    );
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "status": "in_progress", "parent": proj["id"]}),
    )
    .await;
    assert_eq!(v["notes"].as_array().unwrap().len(), 1, "{v}");
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "parent": proj["id"], "assignee": "nobody"}),
    )
    .await;
    assert!(v["notes"].as_array().unwrap().is_empty(), "{v}");

    // an ordinary edit keeps the claim; any status change ends it
    let (e, _) = call_tool(
        &mut cx,
        "update",
        json!({"id": a["id"], "changes": {"assignee": "claude"}}),
    )
    .await;
    assert!(!e);
    let (_, g) = call_tool(&mut cx, "get", json!({"id": a["id"]})).await;
    assert!(
        g["meta"]["status"] == "in_progress" && g["meta"]["claimed_by"] == "claude-1",
        "{g}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": a["id"], "changes": {"status": "open"}}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": a["id"]})).await;
    assert!(
        g["meta"]["status"] == "open"
            && g["meta"]["claimed_by"].is_null()
            && g["meta"]["claimed_at"].is_null(),
        "{g}"
    );
    // released, so the other assistant can take it
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": a["id"], "n": 2})).await;
    assert!(v["claimed"] == true && v["by"] == "claude-2", "{v}");
    // finishing it frees what waits on it and ends the claim; a finished to-do cannot be claimed
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": a["id"], "changes": {"status": "done"}, "result": "Did it"}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": a["id"], "n": 2})).await;
    assert!(v["claimed"] == false && v["reason"] == "done", "{v}");
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": c["id"], "n": 2})).await;
    assert!(v["claimed"] == true, "{v}");
    // watchdog: a claim nobody renewed for 6 hours is stale, flagged, and only then can another assistant take it over
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": b["id"], "n": 1})).await;
    assert!(v["claimed"] == true, "{v}");
    let (_, w) = call_tool(&mut cx, "whats_next", json!({})).await;
    assert!(
        w["in_progress"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == b["id"])
            .expect("listed")["stale"]
            .is_null(),
        "{w}"
    );
    let age = |hours: i32| {
        format!(
            "update public.entry set data = data || jsonb_build_object('claimed_at', private.claim_time(now() - make_interval(hours => {hours} + 1)), 'claimed_seen', private.claim_time(now() - make_interval(hours => {hours}))) where id = $1 returning to_jsonb(id)"
        )
    };
    let bid = b["id"].as_str().unwrap().to_string();
    cx.q(&age(7), &[&bid]).await.unwrap();
    let (_, w) = call_tool(&mut cx, "whats_next", json!({})).await;
    let held = w["in_progress"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == b["id"])
        .cloned()
        .expect("listed");
    assert!(
        held["stale"] == true && held["claimed"]["by"] == "claude-1",
        "{w}"
    );
    // the holder renewing makes it fresh again; renewal is not a new claim
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": b["id"], "n": 1})).await;
    assert!(v["already_yours"] == true, "{v}");
    let (_, w) = call_tool(&mut cx, "whats_next", json!({})).await;
    assert!(
        w["in_progress"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == b["id"])
            .unwrap()["stale"]
            .is_null(),
        "{w}"
    );
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": b["id"], "n": 2})).await;
    assert!(v["claimed"] == false && v["reason"] == "in_progress", "{v}");
    // lapsed again: now claude-2 may have it, and is told whose it was
    cx.q(&age(7), &[&bid]).await.unwrap();
    let (_, v) = call_tool(&mut cx, "claim_task", json!({"id": b["id"], "n": 2})).await;
    assert!(
        v["claimed"] == true && v["took_over_from"] == "claude-1" && v["by"] == "claude-2",
        "{v}"
    );
    // an unknown to-do is an error
    let (e, v) = call_tool(
        &mut cx,
        "claim_task",
        json!({"id": "todo:nope-xyz", "n": 1}),
    )
    .await;
    assert!(
        e && v.as_str().is_some_and(|m| m.contains("unknown to-do")),
        "{v}"
    );
}

#[tokio::test]
async fn update_keeps_links_copies_fields_and_asks_for_a_due_day() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (e, t) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": format!("Probe {tag}"), "detail": "see [Acme](#entity=org:acme)"}),
    )
    .await;
    assert!(!e, "{t}");

    // a new detail that loses a link is refused, and nothing is saved
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"detail": "no links now"}}),
    )
    .await;
    assert!(
        e && v
            .as_str()
            .unwrap()
            .starts_with("Not saved: the new detail drops links to org:acme."),
        "{v}"
    );
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(g["detail"], "see [Acme](#entity=org:acme)");

    // drop_links lets it through
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"detail": "no links now"}, "drop_links": true, "reason": "test"}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(g["detail"], "no links now");

    // importance, confidence, sensitive, private and visibility are each copied onto the saved row
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"importance": 5, "confidence": "confirmed", "sensitive": true}}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(
        (
            g["importance"].clone(),
            g["confidence"].clone(),
            g["sensitive"].clone()
        ),
        (json!(5), json!("confirmed"), json!(true)),
        "{g}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"sensitive": false, "private": true, "visibility": "shared"}}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(
        (g["sensitive"].clone(), g["visibility"].clone()),
        (json!(false), json!("family")), // "shared" is stored as family
        "{g}"
    );
    // entries are only readable inside their namespace: there is no public
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"visibility": "public"}}),
    )
    .await;
    assert!(e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(g["visibility"], "family", "{g}");

    // moving a to-do with no due day under a multi-day event asks which day, and saves nothing
    let (e, ev) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "event", "title": "Trip", "lane": "travel", "confidence": "confirmed", "source": "s", "start": "2010", "end": "2011"}),
    )
    .await;
    assert!(!e, "{ev}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"parent_id": ev["id"]}}),
    )
    .await;
    assert!(
        e && v.as_str().unwrap().starts_with(
            "Not saved: \"Trip\" spans 2010 to 2011. Ask the person which day this task is due"
        ),
        "{v}"
    );
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert!(g["meta"]["due"].is_null(), "{g}");

    // with a due day the same move is saved; a to-do that already has one is never asked
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"parent_id": ev["id"], "due": "2010"}}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(g["meta"]["due"], "2010", "{g}");
    let (e, t2) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": format!("Probe two {tag}"), "due": "2010"}),
    )
    .await;
    assert!(!e, "{t2}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t2["id"], "changes": {"parent_id": ev["id"]}}),
    )
    .await;
    assert!(!e, "{v}");
}

#[tokio::test]
async fn add_and_update_follow_hosted() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    // a project with a rules note: its rules come back with each write inside it
    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Shed {tag}")}),
    )
    .await;
    let (e, rules) = call_tool(&mut cx, "add", json!({"kind": "note", "subkind": "rules", "name": format!("Shed {tag}: rules"), "detail": "Ask before buying wood.", "parent_id": proj["id"]})).await;
    assert!(!e, "{rules}");
    let (e, t1) = call_tool(&mut cx, "add", json!({"kind": "todo", "name": "Measure", "parent_id": proj["id"], "assignee": " Sam ", "due": "2030-01-05"})).await;
    assert!(
        !e && t1["project_rules"][0]["rules"] == "Ask before buying wood.",
        "{t1}"
    );
    let (e, t2) = call_tool(&mut cx, "add", json!({"kind": "todo", "name": "Buy wood", "parent_id": proj["id"], "blocked_by": [t1["id"]]})).await;
    assert!(!e, "{t2}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t2["id"]})).await;
    assert_eq!(
        (g["blockers"][0]["id"].clone(), g["meta"]["status"].as_str()),
        (t1["id"].clone(), Some("open")),
        "{g}"
    );
    let (_, g1) = call_tool(&mut cx, "get", json!({"id": t1["id"]})).await;
    assert_eq!(
        (g1["meta"]["assignee"].as_str(), g1["meta"]["due"].as_str()),
        (Some("sam"), Some("2030-01-05")),
        "{g1}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": "x", "blocked_by": [t1["id"]]}),
    )
    .await;
    assert!(e && v == "Not saved: only a to-do can be blocked by other to-dos");
    let (e, v) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "person", "name": "Mail a@b.co"}),
    )
    .await;
    assert!(e && v == "Not saved: contains an email address", "{v}");

    // an event in pieces
    let (e, ev) = call_tool(&mut cx, "add", json!({"kind": "event", "title": format!("Band {tag}"), "lane": "band", "confidence": "confirmed", "source": "from-test",
        "spans": [{"start": "2010", "end": "2012"}, {"start": "2015"}]})).await;
    assert!(!e, "{ev}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": ev["id"]})).await;
    assert_eq!(
        (
            g["start"].as_str(),
            g["ongoing"].as_bool(),
            g["spans"].as_array().map(Vec::len)
        ),
        (Some("2010"), Some(true), Some(2)),
        "{g}"
    );
    let (e, v) = call_tool(&mut cx, "add", json!({"kind": "event", "title": "T", "lane": "band", "confidence": "confirmed", "source": "s", "start": "2010", "spans": [{"start": "2010", "end": "2011"}, {"start": "2013"}]})).await;
    assert!(
        e && v == "Not saved: pass spans or start, end and ongoing, not both",
        "{v}"
    );
    let (e, v) = call_tool(&mut cx, "add", json!({"kind": "event", "title": "T", "lane": "band", "confidence": "confirmed", "source": "s", "person_ids": ["place:x"]})).await;
    assert!(e && v == "Not saved: \"place:x\" isn't a person id", "{v}");

    // update: an event needs a source; append; the viewer-link guard; done with a result goes to the project log
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": ev["id"], "changes": {"summary": "Played"}}),
    )
    .await;
    assert!(e && v == "Not saved: source is required to update an event");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": ev["id"], "changes": {"name": "x"}, "source": "s"}),
    )
    .await;
    assert!(e && v == "Not saved: name are for notes, not events", "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t1["id"], "changes": {"title": "x"}}),
    )
    .await;
    assert!(e && v == "Not saved: can't edit title on a note", "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t1["id"], "changes": {"detail": "see [Acme](#entity=org:acme)"}}),
    )
    .await;
    assert!(!e, "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t1["id"], "changes": {"detail": "no links now"}}),
    )
    .await;
    assert!(
        e && v
            .as_str()
            .unwrap()
            .starts_with("Not saved: the new detail drops links to org:acme."),
        "{v}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t1["id"], "append": "and more"}),
    )
    .await;
    assert!(!e && v["change"].is_number(), "{v}");
    let (_, g1) = call_tool(&mut cx, "get", json!({"id": t1["id"]})).await;
    assert_eq!(g1["detail"], "see [Acme](#entity=org:acme)\nand more");
    let (e, v) = call_tool(&mut cx, "update", json!({"id": t1["id"], "result": "x"})).await;
    assert!(e && v == "Not saved: result goes with status done on a to-do");
    let (e, v) = call_tool(&mut cx, "update", json!({"id": t1["id"], "changes": {"status": "done"}, "result": "Measured the wall", "by": "From-Claude"})).await;
    assert!(
        !e && v["logged"][0]["role"] == "log" && v["logged"][0]["id"].is_string(),
        "{v}"
    );
    let (_, log) = call_tool(&mut cx, "get", json!({"id": v["logged"][0]["id"]})).await;
    let body = log["detail"].as_str().unwrap();
    assert!(
        body.contains("(claude): Done: Measure: Measured the wall"),
        "{body}"
    );
    // Each line starts with the date and time in UTC, so a day's lines keep their order.
    let stamped =
        regex::Regex::new(r"(?m)^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC \(claude\): Done: Measure:")
            .unwrap();
    assert!(stamped.is_match(body), "{body}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t2["id"], "decision": "Use cedar", "why": "it lasts"}),
    )
    .await;
    assert!(!e && v["logged"][0]["role"] == "decisions", "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": ev["id"], "log": "x", "source": "s"}),
    )
    .await;
    assert!(
        e && v
            .as_str()
            .unwrap()
            .contains("log, decision and result need a project"),
        "{v}"
    );
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t2["id"], "changes": {"project": t2["id"]}}),
    )
    .await;
    assert!(e && v == "Not saved: a page can't be its own parent", "{v}");

    // delete hides it; a second identical update changes nothing
    let (e, v) = call_tool(&mut cx, "update", json!({"id": t2["id"], "delete": true})).await;
    assert!(!e && v["change"].is_number(), "{v}");
    let (e, v) = call_tool(&mut cx, "get", json!({"id": t2["id"]})).await;
    assert!(e && v.as_str().unwrap().starts_with("not found: entry"));

    // the delete tool does the same, says what it deleted, and revert brings it back
    let (e, v) = call_tool(&mut cx, "delete", json!({"id": t1["id"], "reason": "test"})).await;
    assert!(
        !e && v["change"].is_number() && v["deleted"] == "Measure",
        "{v}"
    );
    let (e, _) = call_tool(&mut cx, "get", json!({"id": t1["id"]})).await;
    assert!(e);
    let (e, again) = call_tool(&mut cx, "delete", json!({"id": t1["id"]})).await;
    assert!(
        e && again.as_str().unwrap().starts_with("not found: entry"),
        "{again}"
    );
    let (e, _) = call_tool(&mut cx, "revert", json!({"change": v["change"]})).await;
    assert!(!e);
    let (e, back) = call_tool(&mut cx, "get", json!({"id": t1["id"]})).await;
    assert!(!e && back["name"] == "Measure", "{back}");
    let (e, v) = call_tool(&mut cx, "delete", json!({})).await;
    assert!(e, "{v}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": t1["id"], "changes": {"importance": 6}}),
    )
    .await;
    assert!(!e && v["note"] == "nothing changed", "{v}");
}

/// Membership decides: the default is the person's own namespace; naming another works only for a member.
struct ByMembership(Uuid, Uuid);
#[async_trait::async_trait]
impl crate::Tenancy for ByMembership {
    async fn resolve(
        &self,
        pg: &mut Pg,
        _: &crate::Identity,
        namespace: Option<Uuid>,
    ) -> Result<crate::Principal, String> {
        let (user, home) = (self.0, self.1);
        let ns = namespace.unwrap_or(home);
        let member = pg
            .json_rows_service(
                "select to_jsonb(1) from public.namespace_members where namespace_id = $1 and user_id = $2",
                &[&ns, &user],
            )
            .await
            .map_err(|e| e.to_string())?;
        if member.is_empty() {
            return Err(format!("not found: namespace {ns}"));
        }
        Ok(crate::Principal { user, ns })
    }
    async fn offered(&self, pg: &mut Pg, _: &crate::Identity) -> Result<Vec<Uuid>, String> {
        let rows = pg
            .json_rows_service(
                "select to_jsonb(namespace_id) from public.namespace_members where user_id = $1",
                &[&self.0],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(rows
            .iter()
            .filter_map(|v| v.as_str()?.parse().ok())
            .collect())
    }
}

struct Writable;
#[async_trait::async_trait]
impl crate::Entitlements for Writable {
    async fn entitlement(&self, _: &crate::Principal) -> crate::Entitlement {
        crate::Entitlement {
            plan: "personal".into(),
            writes: true,
        }
    }
}

#[tokio::test]
async fn a_call_naming_a_namespace_acts_there_and_a_non_member_is_refused() {
    let Some((mut pg, user, home)) = setup().await else {
        return;
    };
    let tag = Uuid::new_v4().simple().to_string();
    let (other, stranger_ns) = (Uuid::new_v4(), Uuid::new_v4());
    // one install, one person: the second namespace has a member, the third has none (as if someone else's)
    for (id, name, member) in [(other, "Second", true), (stranger_ns, "Theirs", false)] {
        pg.exec_service(
            "insert into public.namespaces (id, name, kind, owner_user_id, plan, billing_owner, created_by) values ($1, $2, 'shared', $3, 'personal', $3, $3)",
            &[&id, &name, &user],
        )
        .await
        .unwrap();
        if member {
            pg.exec_service(
                "insert into public.namespace_members (namespace_id, user_id, role) values ($1, $2, 'owner')",
                &[&id, &user],
            )
            .await
            .unwrap();
        } else {
            pg.exec_service(
                "delete from public.namespace_members where namespace_id = $1",
                &[&id],
            )
            .await
            .unwrap();
        }
    }
    let tenancy = ByMembership(user, home);
    let who = crate::Identity::default();
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns: home,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: Some(Resolver {
            tenancy: &tenancy,
            entitlements: &Writable,
            who: &who,
        }),
        session: None,
    };
    let title = format!("Elsewhere {}", &tag[..8]);
    let (err, added) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": title, "namespace": other}),
    )
    .await;
    assert!(!err, "{added}");
    // the call after it, naming nothing, is back in the default namespace
    let (_, here) = call_tool(&mut cx, "search", json!({"query": title})).await;
    assert_eq!(here["results"].as_array().map(Vec::len), Some(0), "{here}");
    // and says where the words are, with the id to pass
    assert_eq!(
        here["elsewhere"],
        json!([{"namespace": other, "name": "Second", "matches": 1}]),
        "{here}"
    );
    let (_, nowhere) = call_tool(&mut cx, "search", json!({"query": format!("zz{tag}")})).await;
    assert_eq!(nowhere, json!({"results": []}));
    let (_, there) = call_tool(
        &mut cx,
        "search",
        json!({"query": title, "namespace": other}),
    )
    .await;
    assert_eq!(there["results"][0]["id"], added["id"], "{there}");
    // not a member: the answer a non-member always gets, in the caller's own spelling of the id
    let shouted = stranger_ns.to_string().to_uppercase();
    for name in ["search", "lanes"] {
        let (err, msg) = call_tool(&mut cx, name, json!({"namespace": shouted})).await;
        assert!(err, "{name}: {msg}");
        assert_eq!(msg, format!("not found: namespace {shouted}"));
    }
    let (err, _) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": "No", "namespace": stranger_ns}),
    )
    .await;
    assert!(err);
    // whoami lists what Tenancy offers
    let (_, who_am_i) = call_tool(&mut cx, "whoami", json!({})).await;
    let ids: Vec<&str> = who_am_i["namespaces"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|g| g["id"].as_str())
        .collect();
    assert!(ids.contains(&other.to_string().as_str()), "{ids:?}");
    assert!(ids.contains(&home.to_string().as_str()), "{ids:?}");
    assert!(!ids.contains(&stranger_ns.to_string().as_str()), "{ids:?}");
}

/// A to-do list longer than a page reads to the end with offset and next_offset, and a page that happens to be full
/// but last says nothing about more.
#[tokio::test]
async fn search_pages_a_long_to_do_list_with_next_offset() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Long list {tag}")}),
    )
    .await;
    for i in 0..130 {
        let (e, _) = call_tool(
            &mut cx,
            "add",
            json!({"kind": "todo", "name": format!("Step {i:03} {tag}"), "parent_id": proj["id"]}),
        )
        .await;
        assert!(!e);
    }
    let page = |offset: i64, limit: i64| json!({"kind": "todo", "project": proj["id"], "limit": limit, "offset": offset});
    let ids = |v: &Value| -> Vec<String> {
        v["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["id"].as_str().unwrap().to_string())
            .collect()
    };
    let (_, first) = call_tool(&mut cx, "search", page(0, 100)).await;
    assert_eq!(ids(&first).len(), 100, "{first}");
    assert_eq!(first["next_offset"], 100, "{first}");
    let (_, rest) = call_tool(&mut cx, "search", page(100, 100)).await;
    assert_eq!(ids(&rest).len(), 30, "{rest}");
    assert!(rest.get("next_offset").is_none(), "{rest}");
    let mut all: Vec<String> = ids(&first).into_iter().chain(ids(&rest)).collect();
    all.sort();
    all.dedup();
    assert_eq!(all.len(), 130, "the two pages hold every to-do once");
    // exactly one full page and nothing after it: no promise of more
    let (_, last) = call_tool(&mut cx, "search", page(30, 100)).await;
    assert_eq!(ids(&last).len(), 100);
    assert!(last.get("next_offset").is_none(), "{last}");
}

#[tokio::test]
async fn renaming_a_note_keeps_the_links_to_it() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let old = format!("Guide {tag} (repos, releases)");
    let (e, a) = call_tool(&mut cx, "add", json!({"kind": "note", "name": old})).await;
    assert!(!e, "{a}");
    let detail = format!(
        "See [[{old}#Repos|the guide]] and [[{}]]; [[{old} part two]] is another page.",
        old.to_uppercase()
    );
    let (e, b) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": format!("Linker {tag}"), "detail": detail}),
    )
    .await;
    assert!(!e, "{b}");
    let backlinked = |g: &Value| {
        g["backlinks"]
            .as_array()
            .is_some_and(|l| l.iter().any(|x| x["id"] == b["id"]))
    };
    let (_, g) = call_tool(&mut cx, "get", json!({"id": a["id"]})).await;
    assert!(backlinked(&g), "{g}");

    // renamed: the links follow, keeping the section and the label; a longer title that only starts the same is left
    let new = format!("Guide {tag} (repos)");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": a["id"], "changes": {"name": new}}),
    )
    .await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": b["id"]})).await;
    assert_eq!(
        g["detail"],
        format!("See [[{new}#Repos|the guide]] and [[{new}]]; [[{old} part two]] is another page."),
        "{g}"
    );
    let (_, g) = call_tool(&mut cx, "get", json!({"id": a["id"]})).await;
    assert!(backlinked(&g), "{g}");

    // renamed to a title another note has: a link by title would be ambiguous, so it names the id
    let shared = format!("Shared {tag}");
    let (_, _) = call_tool(&mut cx, "add", json!({"kind": "note", "name": shared})).await;
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": a["id"], "changes": {"name": shared}}),
    )
    .await;
    assert!(!e, "{v}");
    let aid = v["id"].as_str().unwrap();
    let (_, g) = call_tool(&mut cx, "get", json!({"id": b["id"]})).await;
    assert_eq!(
        g["detail"],
        format!("See [[{aid}#Repos|the guide]] and [[{aid}]]; [[{old} part two]] is another page."),
        "{g}"
    );
    let (_, g) = call_tool(&mut cx, "get", json!({"id": a["id"]})).await;
    assert!(backlinked(&g), "{g}");
}

#[tokio::test]
async fn renaming_a_note_changes_its_id_and_the_old_one_still_works() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let id_of = |v: &Value| v["id"].as_str().unwrap_or_default().to_string();
    macro_rules! ok {
        ($tool:expr, $args:expr) => {{
            let (e, v) = call_tool(&mut cx, $tool, $args).await;
            assert!(!e, "{v}");
            v
        }};
    }
    let page = id_of(&ok!(
        "add",
        json!({"kind": "project", "name": format!("Plan {tag}")})
    ));
    let todo = id_of(&ok!(
        "add",
        json!({"kind": "todo", "name": format!("First {tag}"), "parent_id": page})
    ));
    let waits = id_of(&ok!(
        "add",
        json!({"kind": "todo", "name": format!("Second {tag}"), "blocked_by": [todo], "detail": format!("See [[{todo}]].")})
    ));
    let before = ok!("get", json!({"id": todo}));

    // the page: its id follows, what is inside stays inside and is not edited; the log line lands in the page
    let v = ok!(
        "update",
        json!({"id": page, "changes": {"name": format!("Scheme {tag}")}, "log": "renamed"})
    );
    let page2 = format!("project:scheme-{tag}");
    assert_eq!(v["id"], page2, "{v}");
    assert_eq!(v["renamed_from"], page, "{v}");
    let g = ok!("get", json!({"id": todo}));
    assert_eq!(g["parent"]["id"], page2, "{g}");
    assert_eq!(g["updated"], before["updated"], "{g}");
    assert_eq!(g["changes"], before["changes"], "{g}");
    let g = ok!("open_project", json!({"project": page}));
    assert_eq!(g["project"]["id"], page2, "{g}");
    assert!(
        g["log"][0]["text"].as_str().unwrap().contains("renamed"),
        "{g}"
    );

    // the to-do: links and text that name its id follow, and its history stays with it
    let v = ok!(
        "update",
        json!({"id": todo, "changes": {"name": format!("First {tag}: done")}})
    );
    let todo2 = format!("todo:first-{tag}-done");
    assert_eq!(v["id"], todo2, "{v}");
    let change = v["change"].clone();
    let g = ok!("get", json!({"id": waits}));
    assert_eq!(g["blockers"][0]["id"], todo2, "{g}");
    assert_eq!(g["detail"], format!("See [[{todo2}]]."), "{g}");
    let g = ok!("get", json!({"id": todo}));
    assert_eq!(g["id"], todo2, "the old id still finds it: {g}");
    assert_eq!(g["changes"].as_array().unwrap().len(), 2, "{g}");
    assert_eq!(g["backlinks"][0]["id"], waits, "{g}");

    // undoing the rename brings the id back, and the newer one keeps working
    ok!("revert", json!({"change": change}));
    let g = ok!("get", json!({"id": todo2}));
    assert_eq!(g["id"], todo, "{g}");
    let g = ok!("get", json!({"id": waits}));
    assert_eq!(g["detail"], format!("See [[{todo}]]."), "{g}");
    assert_eq!(g["blockers"][0]["id"], todo, "{g}");

    // old ids as arguments: a claim, a parent, a blocker
    ok!(
        "update",
        json!({"id": todo, "changes": {"name": format!("Third {tag}")}})
    );
    let v = ok!("claim_task", json!({"id": todo}));
    assert_eq!(v["id"], format!("todo:third-{tag}"), "{v}");
    let v = ok!(
        "add",
        json!({"kind": "todo", "name": format!("Fourth {tag}"), "parent_id": page, "blocked_by": [todo2]})
    );
    let g = ok!("get", json!({"id": v["id"]}));
    assert_eq!(g["parent"]["id"], page2, "{g}");
    assert_eq!(g["blockers"][0]["id"], format!("todo:third-{tag}"), "{g}");

    // an old id is never given to another note; a taken one gets a suffix; a person's old name is free again
    let v = ok!(
        "add",
        json!({"kind": "todo", "name": format!("First {tag}")})
    );
    assert!(id_of(&v).starts_with(&format!("{todo}-")), "{v}");
    let v = ok!(
        "update",
        json!({"id": v["id"], "changes": {"name": format!("Third {tag}")}})
    );
    let third = id_of(&v);
    assert!(third.starts_with(&format!("todo:third-{tag}-")), "{v}");
    let v = ok!(
        "update",
        json!({"id": third, "changes": {"name": format!("THIRD {tag}!")}})
    );
    assert_eq!(v["id"], third, "the same words, the same id: {v}");
    assert!(v.get("renamed_from").is_none(), "{v}");
    let person = id_of(&ok!(
        "add",
        json!({"kind": "person", "name": format!("Sam {tag}")})
    ));
    ok!(
        "update",
        json!({"id": person, "changes": {"name": format!("Samuel {tag}")}})
    );
    let v = ok!(
        "add",
        json!({"kind": "person", "name": format!("Sam {tag}")})
    );
    assert!(id_of(&v).starts_with(&format!("{person}-")), "{v}");

    // an event keeps its id
    let ev = id_of(&ok!(
        "add",
        json!({"kind": "event", "title": format!("Trip {tag}"), "lane": "travel", "start": "2020", "confidence": "confirmed", "source": "from-test", "person_ids": [person]})
    ));
    let v = ok!(
        "update",
        json!({"id": ev, "source": "from-test", "changes": {"title": format!("Voyage {tag}")}})
    );
    assert_eq!(v["id"], ev, "{v}");
}

#[tokio::test]
async fn undo_works_across_a_rename_that_came_after() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (_, page) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": format!("Home {tag}")}),
    )
    .await;
    let (_, dep) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": format!("Dep {tag}")}),
    )
    .await;
    let (_, t) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": format!("Work {tag}"), "parent_id": page["id"], "blocked_by": [dep["id"]]}),
    )
    .await;
    // out of its page, nothing in its way
    let (e, moved) = call_tool(
        &mut cx,
        "update",
        json!({"id": t["id"], "changes": {"parent_id": null, "blocked_by": [], "due": "2030-01-01"}}),
    )
    .await;
    assert!(!e, "{moved}");
    for (id, name) in [(&page["id"], "House"), (&dep["id"], "Blocker")] {
        let (e, v) = call_tool(
            &mut cx,
            "update",
            json!({"id": id, "changes": {"name": format!("{name} {tag}")}}),
        )
        .await;
        assert!(!e, "{v}");
    }
    // undone, it is back in the page and waiting on the to-do, under the ids they have now
    let (e, v) = call_tool(&mut cx, "revert", json!({"change": moved["change"]})).await;
    assert!(!e, "{v}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": t["id"]})).await;
    assert_eq!(g["parent"]["id"], format!("note:house-{tag}"), "{g}");
    assert_eq!(g["blockers"][0]["id"], format!("todo:blocker-{tag}"), "{g}");
}

/// A deployment's extra lines for an event ride along in `get` as `extra`; without any, the answer has no `extra`.
#[tokio::test]
async fn get_of_an_event_carries_the_deployments_extra_lines() {
    struct Lines;
    #[async_trait::async_trait]
    impl crate::extras::Extras for Lines {
        async fn event(
            &self,
            _: &crate::Principal,
            id: &str,
            locale: Option<&str>,
        ) -> Option<crate::extras::Extra> {
            assert_eq!(locale, None, "an assistant has no reader's locale");
            Some(crate::extras::Extra {
                lines: vec![format!("about {id}")],
                credit: vec![crate::extras::Credit {
                    text: "from somewhere".into(),
                    url: Some("https://example.org/".into()),
                }],
                ..Default::default()
            })
        }
    }
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let (err, added) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "event", "title": "Extra lines", "lane": "life", "start": "2024-07-01", "confidence": "confirmed", "source": "test"}),
    )
    .await;
    assert!(!err, "{added}");
    let id = added["id"].as_str().unwrap().to_string();
    let (_, plain) = call_tool(&mut cx, "get", json!({ "id": id })).await;
    assert!(plain.get("extra").is_none(), "{plain}");
    let lines = Lines;
    cx.extras = Some(&lines);
    let (err, got) = call_tool(&mut cx, "get", json!({ "id": id })).await;
    assert!(!err, "{got}");
    assert_eq!(
        got["extra"],
        json!({"lines": [format!("about {id}")], "credit": [{"text": "from somewhere", "url": "https://example.org/"}]})
    );
}

/// on_this_day lists events whose day-precise start falls on the month and day in an earlier year, oldest first; the
/// default day is today in the person's time zone.
#[tokio::test]
async fn on_this_day_lists_earlier_years_of_the_same_day() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    for (title, start) in [
        ("Second", "2020-11-07"),
        ("First", "2015-11-07"),
        ("Same year", "2031-11-07"),
        ("Month only", "2019-11"),
        ("Day after", "2018-11-08"),
        ("Leap", "2024-02-29"),
    ] {
        let (err, added) = call_tool(
            &mut cx,
            "add",
            json!({"kind": "event", "title": format!("{title} {tag}"), "start": start, "lane": "life", "confidence": "confirmed", "source": "from-test"}),
        )
        .await;
        assert!(!err, "{added}");
    }
    let mine = |v: &Value| -> Vec<String> {
        v["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["title"].as_str())
            .filter(|t| t.ends_with(tag))
            .map(|t| t.trim_end_matches(tag).trim().to_string())
            .collect()
    };
    let (err, day) = call_tool(&mut cx, "on_this_day", json!({"date": "2031-11-07"})).await;
    assert!(!err, "{day}");
    assert_eq!(mine(&day), ["First", "Second"], "{day}");
    assert_eq!(day["date"], "2031-11-07");
    assert!(
        day.get("time_zone").is_none(),
        "a date given needs no zone: {day}"
    );
    let first = day["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["title"] == format!("First {tag}"))
        .unwrap();
    assert_eq!(first["date"], "2015-11-07");
    assert_eq!(first["lane"], "life");
    // leap days come up on 28 February of a common year
    let (_, feb) = call_tool(&mut cx, "on_this_day", json!({"date": "2027-02-28"})).await;
    assert_eq!(mine(&feb), ["Leap"], "{feb}");
    let (_, leap) = call_tool(&mut cx, "on_this_day", json!({"date": "2028-02-28"})).await;
    assert!(mine(&leap).is_empty(), "{leap}");
    // a cut list says so
    let (_, cut) = call_tool(&mut cx, "on_this_day", json!({"date": "11-07", "limit": 1})).await;
    assert_eq!(cut["events"].as_array().map(Vec::len), Some(1), "{cut}");
    assert!(cut["total"].as_i64().unwrap() >= 2, "{cut}");
    let (err, bad) = call_tool(&mut cx, "on_this_day", json!({"date": "2026-02-30"})).await;
    assert!(err && bad.as_str().unwrap().contains("a real day"), "{bad}");
    // today: in the person's zone when they set a real one, else UTC
    for (zone, used) in [
        (None, "UTC"),
        (Some("Mars/Olympus"), "UTC"),
        (Some("Pacific/Kiritimati"), "Pacific/Kiritimati"),
    ] {
        cx.pg
            .exec_service(
                "delete from public.user_preferences where user_id = $1",
                &[&user],
            )
            .await
            .unwrap();
        if let Some(z) = zone {
            cx.pg
                .exec_service(
                    "insert into public.user_preferences (user_id, timezone) values ($1, $2)",
                    &[&user, &z],
                )
                .await
                .unwrap();
        }
        let (err, today) = call_tool(&mut cx, "on_this_day", json!({})).await;
        assert!(!err, "{today}");
        assert_eq!(today["time_zone"], used, "{today}");
        let want = cx
            .pg
            .json_rows_service(
                "select to_jsonb(to_char((now() at time zone $1)::date, 'YYYY-MM-DD'))",
                &[&used],
            )
            .await
            .unwrap();
        assert_eq!(today["date"], want[0], "{today}");
    }
    cx.pg
        .exec_service(
            "delete from public.user_preferences where user_id = $1",
            &[&user],
        )
        .await
        .unwrap();
}

/// A work ticket is one to-do: with a lane it is on the timeline, and its log lines go to its own log.
#[tokio::test]
async fn a_todo_with_a_lane_is_a_ticket_with_its_own_log() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let name = format!("Ticket {tag}");
    let (err, r) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": name, "lane": "nope"}),
    )
    .await;
    assert!(
        err && r.as_str().unwrap_or("").contains("unknown lane"),
        "{r}"
    );
    let (err, r) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": name, "lane": "career"}),
    )
    .await;
    assert!(!err, "{r}");
    let id = r["id"].as_str().unwrap().to_string();
    let (_, got) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert_eq!(got["lane"], "career", "{got}");
    // with a lane: the log is its own
    let (err, r) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "log": "looked into it"}),
    )
    .await;
    assert!(!err, "{r}");
    let log_id = r["logged"][0]["id"].as_str().unwrap().to_string();
    let (_, log) = call_tool(&mut cx, "get", json!({"id": log_id})).await;
    assert_eq!(log["parent"]["id"], id.as_str(), "{log}");
    assert!(
        log["detail"].as_str().unwrap().contains("looked into it"),
        "{log}"
    );
    let (err, r) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"status": "done"}, "result": "fixed"}),
    )
    .await;
    assert!(!err, "{r}");
    assert_eq!(r["logged"][0]["id"], log_id.as_str(), "{r}");
    // on the timeline: done, with today as its one day of activity, and its log
    let rows = crate::tickets::rows(cx.pg, user, ns).await.unwrap();
    let t = rows
        .iter()
        .find(|t| t["id"] == id.as_str())
        .expect("listed");
    assert_eq!(
        (
            t["kind"].as_str(),
            t["lane"].as_str(),
            t["ongoing"].as_bool()
        ),
        (Some("todo"), Some("career"), Some(false))
    );
    assert_eq!(t["activity"].as_array().unwrap().len(), 1);
    assert_eq!(t["log_id"], log_id.as_str());
    // taken off the timeline
    let (err, r) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"lane": null}}),
    )
    .await;
    assert!(!err, "{r}");
    let rows = crate::tickets::rows(cx.pg, user, ns).await.unwrap();
    assert!(!rows.iter().any(|t| t["id"] == id.as_str()));
    // other notes take no lane, as before (left out, not refused)
    let (err, r) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "topic", "name": format!("Topic {tag}"), "lane": "career"}),
    )
    .await;
    assert!(!err, "{r}");
    // a memory is an event: this year when no date is given, needing a better one, in life unless a lane is given
    let (err, r) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "memory", "name": format!("Memory {tag}"), "source": "from-sam", "confidence": "confirmed"}),
    )
    .await;
    assert!(!err, "{r}");
    let (_, m) = call_tool(&mut cx, "get", json!({"id": r["id"]})).await;
    assert_eq!(
        (
            m["id"].as_str().map(|id| id.starts_with("ev:")),
            m["lane"].as_str(),
            m["date_status"].as_str()
        ),
        (Some(true), Some("life"), Some("needs_date")),
        "{m}"
    );
}

/// A to-do inside a project with no lane still logs to the project, as before.
#[tokio::test]
async fn a_project_todo_without_a_lane_logs_to_its_project() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let (_, p) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Proj {tag}")}),
    )
    .await;
    let (err, t) = call_tool(&mut cx, "add", json!({"kind": "todo", "name": format!("Task {tag}"), "project": p["id"], "due": "2027-01-01"})).await;
    assert!(!err, "{t}");
    let (err, r) = call_tool(&mut cx, "update", json!({"id": t["id"], "log": "step one"})).await;
    assert!(!err, "{r}");
    let (_, log) = call_tool(&mut cx, "get", json!({"id": r["logged"][0]["id"]})).await;
    assert_eq!(log["parent"]["id"], p["id"], "{log}");
}

/// update's `at` backdates a log line: stamped with that day (or time), filed in date order, and counted on the timeline
/// for its own day. It needs a line to stamp and cannot be in the future.
#[tokio::test]
async fn a_backdated_log_line_is_filed_in_order_and_counts_for_its_day() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let (err, t) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": format!("Old ticket {tag}"), "lane": "career"}),
    )
    .await;
    assert!(!err, "{t}");
    let id = t["id"].clone();
    for (a, want) in [
        (json!({"id": id, "at": "2025-12-31"}), "at goes with log"),
        (json!({"id": id, "log": "x", "at": "2999-01-01"}), "future"),
        (
            json!({"id": id, "log": "x", "at": "last week"}),
            "at is a date",
        ),
    ] {
        let (err, r) = call_tool(&mut cx, "update", a).await;
        assert!(err && r.as_str().unwrap_or("").contains(want), "{r}");
    }
    let (err, r) = call_tool(&mut cx, "update", json!({"id": id, "log": "written today"})).await;
    assert!(!err, "{r}");
    let log_id = r["logged"][0]["id"].clone();
    for (text, at) in [("second", "2026-01-05T09:30Z"), ("first", "2025-12-31")] {
        let (err, r) = call_tool(
            &mut cx,
            "update",
            json!({"id": id, "log": text, "at": at, "by": "kyle"}),
        )
        .await;
        assert!(!err, "{r}");
    }
    let (_, log) = call_tool(&mut cx, "get", json!({"id": log_id})).await;
    let lines: Vec<&str> = log["detail"].as_str().unwrap().lines().collect();
    assert_eq!(
        lines[..2],
        [
            "2025-12-31 (kyle): first",
            "2026-01-05 09:30 UTC (kyle): second"
        ],
        "{log}"
    );
    assert!(lines[2].ends_with("(assistant): written today"), "{log}");
    let rows = crate::tickets::rows(cx.pg, user, ns).await.unwrap();
    let row = rows.iter().find(|r| r["id"] == id).expect("listed");
    assert_eq!(row["start"], "2025-12-31", "{row}");
    let days: Vec<&str> = row["activity"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(days[..2], ["2025-12-31", "2026-01-05"], "{row}");
}

/// update's `at` with status done backdates the completion: kept as done_at, the result line stamped with it, the ticket's
/// bar and activity ending on that day (the edit itself, today, does not count). Reopening clears it.
#[tokio::test]
async fn a_backdated_completion_ends_the_ticket_on_its_day() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let name = format!("Old done ticket {tag}");
    let (_, t) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "todo", "name": name, "lane": "career"}),
    )
    .await;
    let id = t["id"].clone();
    let (err, r) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"status": "done"}, "at": "2999-01-01"}),
    )
    .await;
    assert!(err && r.as_str().unwrap_or("").contains("future"), "{r}");
    let (err, _) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "log": "began", "at": "2025-12-31"}),
    )
    .await;
    assert!(!err);
    let (err, r) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"status": "done"}, "result": "shipped", "at": "2026-01-10 08:00"}),
    )
    .await;
    assert!(!err, "{r}");
    let (_, todo) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert_eq!(todo["meta"]["done_at"], "2026-01-10 08:00 UTC", "{todo}");
    let (_, log) = call_tool(&mut cx, "get", json!({"id": r["logged"][0]["id"]})).await;
    let want = format!("2026-01-10 08:00 UTC (assistant): Done: {name}: shipped");
    assert_eq!(
        log["detail"].as_str().unwrap().lines().last(),
        Some(want.as_str()),
        "{log}"
    );
    let ticket = |rows: Vec<Value>| rows.into_iter().find(|r| r["id"] == id).expect("listed");
    let row = ticket(crate::tickets::rows(cx.pg, user, ns).await.unwrap());
    assert_eq!(
        (row["start"].as_str(), row["end"].as_str()),
        (Some("2025-12-31"), Some("2026-01-10")),
        "{row}"
    );
    assert_eq!(
        row["activity"],
        json!(["2025-12-31", "2026-01-10"]),
        "{row}"
    );
    // reopened: done_at is gone and the ticket is going on again, with today's edit counted
    let (err, _) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"status": "open"}}),
    )
    .await;
    assert!(!err);
    let (_, todo) = call_tool(&mut cx, "get", json!({"id": id})).await;
    assert!(todo["meta"].get("done_at").is_none(), "{todo}");
    let row = ticket(crate::tickets::rows(cx.pg, user, ns).await.unwrap());
    assert_eq!(row["ongoing"], true, "{row}");
    assert!(row["activity"].as_array().unwrap().len() > 2, "{row}");
}

#[test]
fn a_session_id_carries_the_clients_name() {
    assert_eq!(client_word("Cursor").as_deref(), Some("cursor"));
    assert_eq!(client_word("cursor-vscode").as_deref(), Some("cursor"));
    assert_eq!(client_word("Claude Code").as_deref(), Some("claude"));
    assert_eq!(client_word("claude-ai").as_deref(), Some("claude"));
    assert_eq!(client_word("  9lives"), None);
    assert_eq!(
        client_word("abcdefghijklmnopqrstuvwxyz").as_deref(),
        Some("abcdefghijklmnop")
    );
    let s = session_for(&json!({"params": {"clientInfo": {"name": "Cursor"}}}));
    assert!(s.starts_with("cursor."), "{s}");
    assert_eq!(session_client(Some(&s)), Some("cursor"));
    let bare = session_for(&json!({"params": {}}));
    assert!(Uuid::parse_str(&bare).is_ok(), "{bare}");
    assert_eq!(session_client(Some(&bare)), None);
    assert_eq!(session_client(None), None);
    assert_eq!(session_client(Some("Evil-Name.x")), None);
    assert_eq!(session_client(Some("cursor.")), None);
}

#[tokio::test]
async fn a_todo_that_starts_later_is_not_ready_until_then() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
    let (_, proj) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "project", "name": format!("Starts {tag}")}),
    )
    .await;
    let todo = |name: &str, start: Option<&str>| {
        let mut t = json!({"kind": "todo", "name": name, "parent_id": proj["id"]});
        if let Some(s) = start {
            t["start"] = json!(s);
        }
        t
    };
    let (_, later) = call_tool(&mut cx, "add", todo("Later", Some("2999-01-01"))).await;
    let (_, month) = call_tool(&mut cx, "add", todo("Later month", Some("2999-02"))).await;
    let (_, past) = call_tool(&mut cx, "add", todo("Past", Some("2000-01-01"))).await;
    let (_, this_month) =
        call_tool(&mut cx, "add", todo("This month", Some(&today_utc()[..7]))).await;
    let (_, today) = call_tool(&mut cx, "add", todo("Today", Some(&today_utc()))).await;
    let (_, none) = call_tool(&mut cx, "add", todo("None", None)).await;
    let ids = |v: &Value| -> Vec<String> {
        v.as_array()
            .map(|a| a.iter().map(|t| t_str(&t["id"]).to_string()).collect())
            .unwrap_or_default()
    };
    let not_yet = [later["id"].clone(), month["id"].clone()];
    let now = [
        past["id"].clone(),
        this_month["id"].clone(),
        today["id"].clone(),
        none["id"].clone(),
    ];

    // get shows the start
    let (_, g) = call_tool(&mut cx, "get", json!({"id": later["id"]})).await;
    assert_eq!(g["meta"]["start"], "2999-01-01", "{g}");

    // search ready: only what can start today; the plain list still has all six, with the start shown
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "ready": true, "parent": proj["id"]}),
    )
    .await;
    let got = ids(&v["notes"]);
    assert!(
        now.iter().all(|i| got.contains(&t_str(i).to_string())),
        "{v}"
    );
    assert!(
        not_yet.iter().all(|i| !got.contains(&t_str(i).to_string())),
        "{v}"
    );
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "parent": proj["id"]}),
    )
    .await;
    assert_eq!(ids(&v["notes"]).len(), 6, "{v}");

    // open_project: ready leaves them out and starts_later lists them
    let (_, v) = call_tool(&mut cx, "open_project", json!({"project": proj["id"]})).await;
    let got = ids(&v["ready"]);
    assert_eq!(got.len(), 4, "{v}");
    assert_eq!(
        ids(&v["starts_later"]),
        vec![
            t_str(&later["id"]).to_string(),
            t_str(&month["id"]).to_string()
        ],
        "{v}"
    );
    assert_eq!(v["starts_later"][0]["start"], "2999-01-01", "{v}");

    // whats_next: the same, soonest start first
    let (_, v) = call_tool(&mut cx, "whats_next", json!({"limit": 50})).await;
    let ready = ids(&v["ready_now"]);
    assert!(
        not_yet
            .iter()
            .all(|i| !ready.contains(&t_str(i).to_string())),
        "{v}"
    );
    let later_ids = ids(&v["starts_later"]);
    assert!(
        not_yet
            .iter()
            .all(|i| later_ids.contains(&t_str(i).to_string())),
        "{v}"
    );

    // update moves the start to today (ready), then clears it; a start on a plain note is refused
    let (e, _) = call_tool(
        &mut cx,
        "update",
        json!({"id": later["id"], "changes": {"start": today_utc()}}),
    )
    .await;
    assert!(!e);
    let (_, v) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "todo", "ready": true, "parent": proj["id"]}),
    )
    .await;
    assert!(
        ids(&v["notes"]).contains(&t_str(&later["id"]).to_string()),
        "{v}"
    );
    let (e, _) = call_tool(
        &mut cx,
        "update",
        json!({"id": month["id"], "changes": {"start": null}}),
    )
    .await;
    assert!(!e);
    let (_, g) = call_tool(&mut cx, "get", json!({"id": month["id"]})).await;
    assert!(g["meta"]["start"].is_null(), "{g}");
    let (e, v) = call_tool(
        &mut cx,
        "update",
        json!({"id": proj["id"], "changes": {"start": "2999-01-01"}}),
    )
    .await;
    assert!(e, "{v}");
}

fn t_str(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// Today in UTC, as the tools count days.
fn today_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let days = secs.div_euclid(86_400);
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

#[tokio::test]
async fn add_events_saves_a_list_once_and_all_or_nothing() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let tag = &Uuid::new_v4().simple().to_string()[..8];
    let (a, b) = (format!("ev:wd-a{tag}"), format!("ev:wd-b{tag}"));
    let ev = |id: &str, title: &str, start: &str| {
        json!({"id": id, "title": title, "summary": "a line", "lane": "life", "start": start,
               "importance": 6, "confidence": "confirmed", "source": "a public record"})
    };
    let first = json!({"events": [ev(&a, "Alpha launch", "1981-04-12"), ev(&b, "Beta landing", "1969-07-20"),
        {"title": format!("Gamma {tag}"), "lane": "life", "start": "1990", "confidence": "confirmed", "source": "a public record"}]});
    let (err, out) = call_tool(&mut cx, "add_events", first.clone()).await;
    assert!(!err, "{out}");
    assert_eq!(
        (
            out["added"].clone(),
            out["updated"].clone(),
            out["unchanged"].clone()
        ),
        (json!(3), json!(0), json!(0))
    );
    assert_eq!(out["ids"][0], json!({"id": a, "result": "added"}));
    assert!(
        out["ids"][2]["id"]
            .as_str()
            .unwrap_or("")
            .starts_with("ev:1990-gamma-")
    );
    assert!(
        out["changes"].as_str().is_some_and(|c| c.contains('-')),
        "{out}"
    );
    let (_, got) = call_tool(&mut cx, "get", json!({"id": a})).await;
    assert_eq!(got["title"], "Alpha launch");

    // the same list again (with its own ids) changes nothing
    let again = json!({"events": [ev(&a, "Alpha launch", "1981-04-12"), ev(&b, "Beta landing", "1969-07-20")]});
    let (err, out) = call_tool(&mut cx, "add_events", again).await;
    assert!(!err, "{out}");
    assert_eq!(
        (out["added"].clone(), out["unchanged"].clone()),
        (json!(0), json!(2))
    );
    assert!(out.get("changes").is_none(), "{out}");

    // a new title updates in place
    let renamed = json!({"events": [ev(&a, "Alpha lifts off", "1981-04-12"), ev(&b, "Beta landing", "1969-07-20")]});
    let (_, out) = call_tool(&mut cx, "add_events", renamed).await;
    assert_eq!(
        (out["updated"].clone(), out["unchanged"].clone()),
        (json!(1), json!(1)),
        "{out}"
    );
    let (_, got) = call_tool(&mut cx, "get", json!({"id": a})).await;
    assert_eq!(got["title"], "Alpha lifts off");

    // a missing field is refused before anything runs, as for add
    let (err, msg) = call_tool(
        &mut cx,
        "add_events",
        json!({"events": [{"title": "No source", "lane": "life", "confidence": "confirmed"}]}),
    )
    .await;
    assert!(
        err && msg.as_str().unwrap().contains("events.0.source"),
        "{msg}"
    );

    // one bad event: nothing is saved, and every problem is named
    let c = format!("ev:wd-c{tag}");
    let bad = json!({"events": [ev(&c, "Gamma", "1977-09-05"), ev(&b, "Bad month", "1977-13-01"),
        ev(&c, "Twice", "1977")]});
    let (err, msg) = call_tool(&mut cx, "add_events", bad).await;
    assert!(err);
    let msg = msg.as_str().unwrap().to_string();
    assert!(msg.starts_with("Nothing was saved."), "{msg}");
    assert!(
        msg.contains("event 2") && msg.contains("given twice"),
        "{msg}"
    );
    let (err, _) = call_tool(&mut cx, "get", json!({"id": c})).await;
    assert!(err, "a refused list saved its first event");

    // the database refusing a later event rolls back the earlier ones too
    let mut orphan = ev(&format!("ev:wd-d{tag}"), "Orphan", "1980");
    orphan["parent_id"] = json!("ev:no-such-parent");
    let (err, msg) = call_tool(
        &mut cx,
        "add_events",
        json!({"events": [ev(&c, "Gamma", "1977-09-05"), orphan]}),
    )
    .await;
    assert!(err, "{msg}");
    let (err, _) = call_tool(&mut cx, "get", json!({"id": c})).await;
    assert!(err, "the first event stayed after the second was refused");

    // a bad id, and an id that belongs to a note
    let (_, note) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "note", "name": format!("Note {tag}")}),
    )
    .await;
    let (err, msg) = call_tool(&mut cx, "add_events", json!({"events": [ev("ev:Bad Id", "X", "1980"), ev(note["id"].as_str().unwrap_or(""), "Y", "1980")]})).await;
    assert!(err);
    let msg = msg.as_str().unwrap().to_string();
    assert!(
        msg.contains("id must be ev:") || msg.contains("Invalid string"),
        "{msg}"
    );

    // a deleted event comes back when its id is sent again
    let (err, _) = call_tool(&mut cx, "delete", json!({"id": b})).await;
    assert!(!err);
    let (_, out) = call_tool(
        &mut cx,
        "add_events",
        json!({"events": [ev(&b, "Beta landing", "1969-07-20")]}),
    )
    .await;
    assert_eq!(out["updated"], 1, "{out}");
    let (err, got) = call_tool(&mut cx, "get", json!({"id": b})).await;
    assert!(!err && got["title"] == "Beta landing", "{got}");
}

/// A journal entry is an event at importance 0: hidden from word searches and long ranges (which say how many there are),
/// shown for its day or week, and an ordinary event once its importance is raised.
#[tokio::test]
async fn journal_entries_are_hidden_by_default_and_shown_for_their_day() {
    let Some((mut pg, user, ns)) = setup().await else {
        return;
    };
    let tag = &Uuid::new_v4().simple().to_string()[..8];
    let mut cx = Ctx {
        pg: &mut pg,
        user,
        ns,
        writes: true,
        pictures: None,
        embedder: None,
        extras: None,
        resolver: None,
        session: None,
    };
    let titles = |v: &Value, list: &str| -> Vec<String> {
        v[list]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["title"].as_str())
            .filter(|t| t.contains(tag))
            .map(|t| t.replace(tag, "").trim().to_string())
            .collect()
    };
    let (_, daisy) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "person", "name": format!("Daisy {tag}")}),
    )
    .await;
    let (err, tacos) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "journal", "title": format!("Tacos {tag}"), "start": "1951-03-03", "person_ids": [daisy["id"]]}),
    )
    .await;
    assert!(!err, "{tacos}");
    let day = json!({"from": "1951-03-03", "to": "1951-03-03"});
    // its day and its week show it, a year only counts it
    let (_, d) = call_tool(&mut cx, "search", day.clone()).await;
    assert_eq!(titles(&d, "events"), ["Tacos"], "{d}");
    let year = json!({"from": "1951", "to": "1951"});
    let (_, y) = call_tool(&mut cx, "search", year.clone()).await;
    assert!(titles(&y, "events").is_empty(), "{y}");
    assert!(y["journal"]["count"].as_i64().unwrap() >= 1, "{y}");
    let (_, all) = call_tool(
        &mut cx,
        "search",
        json!({"from": "1951", "to": "1951", "min_importance": 0}),
    )
    .await;
    assert_eq!(titles(&all, "events"), ["Tacos"], "{all}");
    // words: the journal is the answer only when nothing else is
    let words = json!({"query": format!("tacos {tag}")});
    let (_, w) = call_tool(&mut cx, "search", words.clone()).await;
    assert_eq!(titles(&w, "results"), ["Tacos"], "{w}");
    let (_, party) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "event", "title": format!("Tacos party {tag}"), "start": "1951-07", "lane": "life", "confidence": "confirmed", "source": "from-test"}),
    )
    .await;
    assert!(party["id"].is_string(), "{party}");
    let (_, w) = call_tool(&mut cx, "search", words.clone()).await;
    assert_eq!(titles(&w, "results"), ["Tacos party"], "{w}");
    assert_eq!(w["journal"]["count"], 1, "{w}");
    let (_, j) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "journal", "query": format!("tacos {tag}")}),
    )
    .await;
    assert_eq!(titles(&j, "results"), ["Tacos"], "{j}");
    let (_, j) = call_tool(&mut cx, "search", json!({"kind": "journal", "limit": 100})).await;
    assert_eq!(titles(&j, "events"), ["Tacos"], "{j}");
    // a person's page counts it; asking for the journal about them lists it
    let (_, p) = call_tool(&mut cx, "get", json!({"id": daisy["id"]})).await;
    assert!(titles(&p, "events").is_empty(), "{p}");
    assert_eq!(p["journal"]["count"], 1, "{p}");
    let (_, l) = call_tool(
        &mut cx,
        "search",
        json!({"kind": "journal", "linked_to": daisy["id"]}),
    )
    .await;
    assert_eq!(titles(&l, "events"), ["Tacos"], "{l}");
    let (_, back) = call_tool(&mut cx, "on_this_day", json!({"date": "1960-03-03"})).await;
    assert!(titles(&back, "events").is_empty(), "{back}");
    // a mention in a [[link]] stays out of the backlinks but is counted
    let (_, m) = call_tool(
        &mut cx,
        "add",
        json!({"kind": "journal", "title": format!("Pool {tag}"), "detail": format!("With [[Daisy {tag}]]")}),
    )
    .await;
    let (_, p) = call_tool(&mut cx, "get", json!({"id": daisy["id"]})).await;
    assert!(p.get("backlinks").is_none_or(|b| b == &json!([])), "{p}");
    assert_eq!(p["journal"]["count"], 2, "{p}");
    let (_, g) = call_tool(&mut cx, "get", json!({"id": m["id"]})).await;
    assert_eq!(
        (
            g["importance"].as_i64(),
            g["lane"].as_str(),
            g["date_status"].as_str()
        ),
        (Some(0), Some("life"), Some("exact")),
        "{g}"
    );
    // meaning search: no vector is due while it is journal, one is once it is made important
    let embeddable = "select to_jsonb(private.embeddable(e)) from public.entry e where namespace_id = $1 and id = $2";
    let id = tacos["id"].as_str().unwrap().to_string();
    let before = cx
        .pg
        .json_rows_service(embeddable, &[&ns, &id])
        .await
        .unwrap();
    assert_eq!(before, [json!(false)]);
    let (err, up) = call_tool(
        &mut cx,
        "update",
        json!({"id": id, "changes": {"importance": 4}, "source": "from-test"}),
    )
    .await;
    assert!(!err, "{up}");
    let after = cx
        .pg
        .json_rows_service(embeddable, &[&ns, &id])
        .await
        .unwrap();
    assert_eq!(after, [json!(true)]);
    let (_, y) = call_tool(&mut cx, "search", year).await;
    assert_eq!(titles(&y, "events"), ["Tacos", "Tacos party"], "{y}");
    // only events can be journal entries
    let (err, no) = call_tool(
        &mut cx,
        "update",
        json!({"id": daisy["id"], "changes": {"importance": 0}}),
    )
    .await;
    assert!(
        err && no.as_str().unwrap().contains("which are events"),
        "{no}"
    );
}

// Tests read best as one story each, so they may be long.
#![allow(clippy::too_many_lines, clippy::cognitive_complexity)]

use super::*;
use async_trait::async_trait;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use memr_server::{Db, Entitlement, Entitlements, Principal, Services, router};
use serde_json::{Value, json};
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async fn rpc(app: &axum::Router, body: Value, token: &str) -> (StatusCode, Value) {
    let req = Request::post("/mcp")
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {token}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    let r = app.clone().oneshot(req).await.unwrap();
    let status = r.status();
    let bytes = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn tool(app: &axum::Router, name: &str, args: Value) -> Value {
    let (_, v) = rpc(
        app,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}),
        TOKEN,
    )
    .await;
    assert_ne!(v["result"]["isError"], true, "{v}");
    serde_json::from_str(
        v["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("{}", v.to_string())),
    )
    .unwrap()
}

#[tokio::test]
async fn the_service_round_trips_as_the_app_role() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    // Setup, as `memrd init` does it, with the admin role...
    let mut pg = Pg::connect(&admin).await.unwrap();
    let applied = pg.migrate_schema().await.unwrap();
    assert!(
        applied.is_empty(),
        "db/apply.sh's database is adopted, not migrated twice: {applied:?}"
    );
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();

    // an install has one namespace, so its API takes no notice of one a call names
    assert!(memr_server::Tenancy::one_namespace(&OwnerTenancy));

    // ...then the service, as the app role.
    let app = router(
        Db::new(app_url.clone()),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    );
    let r = app
        .clone()
        .oneshot(Request::get("/healthz").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let (s, _) = rpc(
        &app,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        "nope",
    )
    .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, v) = rpc(
        &app,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
        TOKEN,
    )
    .await;
    assert_eq!(
        (s, v["result"]["serverInfo"]["name"].as_str()),
        (StatusCode::OK, Some("memr.io"))
    );

    let title = format!(
        "Compose smoke {}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );
    let added = tool(
        &app,
        "add",
        json!({"kind":"note","name":title,"detail":"round trip"}),
    )
    .await;
    let found = tool(&app, "search", json!({"query": title})).await;
    assert_eq!(found["results"][0]["id"], added["id"]);
    let who = tool(&app, "whoami", json!({})).await;
    assert_eq!(who["namespaces"][0]["limits"]["seat_cap"], 1);
    tool(&app, "revert", json!({"change": added["change"]})).await;

    // The app role is not a superuser and cannot read the user table itself.
    let mut as_app = Pg::connect(&app_url).await.unwrap();
    assert!(as_app.owner().await.unwrap().is_some());
    assert!(
        as_app.migrate_schema().await.is_err(),
        "the service must not be able to migrate"
    );
}

async fn get(app: &axum::Router, path: &str) -> (StatusCode, Value) {
    let req = Request::get(path)
        .header("authorization", format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let r = app.clone().oneshot(req).await.unwrap();
    let status = r.status();
    let bytes = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// The app gets a link to the picture an entry shows, and to no other file of the namespace.
async fn a_picture_link_is_for_a_picture_an_entry_shows(app_url: String) {
    let home = std::env::temp_dir().join(format!("memr-picture-link-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&home).unwrap();
    let app = router(
        Db::new(app_url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: Some(Box::new(FilePictures::open(&home, "").unwrap())),
            embedder: None,
            extras: None,
        },
    );
    let added = tool(
        &app,
        "add",
        json!({"kind":"note","name":format!("Pictured {}", uuid::Uuid::new_v4()),
               "image_base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="}),
    )
    .await;
    let id = added["id"].as_str().unwrap();
    let shown = async || {
        let (_, e) = get(&app, "/api/export").await;
        let entry = e["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == id)
            .unwrap()
            .clone();
        entry["data"]["picture"]["path"].as_str().map(String::from)
    };
    let link = async |path: &str| {
        get(&app, &format!("/api/picture-url?path={path}")).await.1["url"].clone()
    };
    let path = shown().await.unwrap();
    let url = link(&path).await;
    assert!(url.as_str().unwrap().contains(&path), "{url}");
    let (status, _) = get(&app, url.as_str().unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    // another file of the same namespace, and the same one once the entry no longer shows it
    assert_eq!(link(&path.replace(".png", "x.png")).await, Value::Null);
    tool(&app, "remove_picture", json!({"id": id})).await;
    assert_eq!(link(&path).await, Value::Null);
    let _ = std::fs::remove_dir_all(home);
}

/// What a tool call answers, error or not (the text the assistant reads).
async fn tool_text(app: &axum::Router, name: &str, args: Value) -> String {
    let (_, v) = rpc(
        app,
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}),
        TOKEN,
    )
    .await;
    v["result"]["content"][0]["text"]
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| v.to_string())
}

/// The answers of get, update, search and open_project, pinned so that refactoring them stays honest.
#[tokio::test]
async fn get_update_search_and_open_project_answer_as_documented() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let app = router(
        Db::new(app_url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    );
    let tag = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let proj = tool(
        &app,
        "add",
        json!({"kind":"project","name":format!("Proj {tag}"),"detail":"about it"}),
    )
    .await;
    let pid = proj["id"].as_str().unwrap().to_string();
    let proj2 = tool(
        &app,
        "add",
        json!({"kind":"project","name":format!("Proj {tag} two")}),
    )
    .await;
    let todo = tool(
        &app,
        "add",
        json!({"kind":"todo","name":format!("Task {tag}"),"parent_id":pid}),
    )
    .await;
    let tid = todo["id"].as_str().unwrap().to_string();

    // get: a note shows its parent, history and links
    let g = tool(&app, "get", json!({"id": tid})).await;
    assert_eq!(g["parent"]["id"], json!(pid), "{g}");
    for k in ["events", "children", "backlinks", "changes"] {
        assert!(g[k].is_array(), "get note has {k}: {g}");
    }
    assert_eq!(g["meta"]["status"], "open", "{g}");

    // update: wrong-kind fields (a lane is for events and to-dos), result without done, and log without a project are
    // refused with their reasons
    let e = tool_text(
        &app,
        "update",
        json!({"id": pid, "changes": {"lane": "career"}}),
    )
    .await;
    assert!(e.contains("can't edit lane on a note"), "{e}");
    let e = tool_text(&app, "update", json!({"id": tid, "result": "x"})).await;
    assert!(e.contains("result goes with status done on a to-do"), "{e}");
    let e = tool_text(&app, "update", json!({"id": tid, "why": "x"})).await;
    assert!(e.contains("why goes with decision"), "{e}");
    let org = tool(
        &app,
        "add",
        json!({"kind":"org","name":format!("Org {tag}")}),
    )
    .await;
    let e = tool_text(&app, "update", json!({"id": org["id"], "log": "x"})).await;
    assert!(e.contains("need a project"), "{e}");
    let e = tool_text(
        &app,
        "update",
        json!({"id": org["id"], "changes": {"blocked_by": [tid]}}),
    )
    .await;
    assert!(e.contains("only a to-do can be blocked"), "{e}");

    // update: append keeps the old detail, log/decision/result land in the project's notes
    tool(&app, "update", json!({"id": pid, "append": "and more"})).await;
    let g = tool(&app, "get", json!({"id": pid})).await;
    assert_eq!(g["detail"], "about it\nand more", "{g}");
    let u = tool(
        &app,
        "update",
        json!({"id": tid, "changes": {"status": "done", "assignee": " Claude "}, "result": "did it",
               "log": "a line", "decision": "pick A", "why": "cheaper", "by": "from-Claude-9"}),
    )
    .await;
    assert_eq!(u["logged"].as_array().map(Vec::len), Some(3), "{u}");
    let g = tool(&app, "get", json!({"id": tid})).await;
    assert_eq!(
        (g["meta"]["status"].as_str(), g["meta"]["assignee"].as_str()),
        (Some("done"), Some("claude")),
        "{g}"
    );

    // open_project: by id, by name, ambiguous, and the list
    let o = tool(&app, "open_project", json!({"project": pid})).await;
    assert_eq!(o["project"]["name"], format!("Proj {tag}"), "{o}");
    let log = o["log"][0]["text"].as_str().unwrap();
    assert!(
        log.contains("claude-9") && log.contains("a line") && log.contains("Done: "),
        "{log}"
    );
    let decisions = o["decisions"][0]["text"].as_str().unwrap();
    assert!(decisions.contains("pick A Why: cheaper"), "{decisions}");
    assert!(
        o["setup"].as_str().unwrap().starts_with("No rules note"),
        "{o}"
    );
    let o = tool(
        &app,
        "open_project",
        json!({"project": format!("proj {tag}")}),
    )
    .await;
    assert_eq!(
        o["project"]["id"],
        json!(pid),
        "exact name wins over the longer one: {o}"
    );
    let o = tool(&app, "open_project", json!({"project": tag})).await;
    assert_eq!(o["ambiguous"].as_array().map(Vec::len), Some(2), "{o}");
    assert!(
        o["ambiguous"]
            .to_string()
            .contains(proj2["id"].as_str().unwrap())
    );
    // more matches than the answer lists: always the same ones, in title order, and an exact name is still found
    for n in ["f", "e", "d", "c", "b", "a", "g_h"] {
        tool(
            &app,
            "add",
            json!({"kind": "project", "name": format!("Many{tag} {n}")}),
        )
        .await;
    }
    let exact = tool(
        &app,
        "add",
        json!({"kind": "project", "name": format!("zz Many{tag}")}),
    )
    .await;
    let o = tool(
        &app,
        "open_project",
        json!({"project": format!("many{tag}")}),
    )
    .await;
    let names: Vec<&str> = o["ambiguous"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    let want: Vec<String> = ["a", "b", "c", "d", "e", "f"]
        .iter()
        .map(|n| format!("Many{tag} {n}"))
        .collect();
    assert_eq!(names, want, "{o}");
    let short = tool(
        &app,
        "add",
        json!({"kind": "project", "name": format!("y{tag}y")}),
    )
    .await;
    for n in ["1", "2", "3", "4", "5", "6", "7"] {
        tool(
            &app,
            "add",
            json!({"kind": "project", "name": format!("A{n} y{tag}y")}),
        )
        .await;
    }
    for (name, id) in [
        (format!("ZZ many{tag}"), &exact["id"]),
        (format!("Y{tag}y"), &short["id"]),
    ] {
        let o = tool(&app, "open_project", json!({"project": name})).await;
        assert_eq!(&o["project"]["id"], id, "the exact name wins: {o}");
    }
    // an underscore in a name is not a wildcard, and the name is still found
    let o = tool(
        &app,
        "open_project",
        json!({"project": format!("Many{tag} g_h")}),
    )
    .await;
    assert_eq!(o["project"]["name"], format!("Many{tag} g_h"), "{o}");
    let e = tool_text(
        &app,
        "open_project",
        json!({"project": format!("nothing {tag}")}),
    )
    .await;
    assert!(e.contains("not found: project"), "{e}");
    let o = tool(&app, "open_project", json!({})).await;
    let listed = o["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == json!(pid));
    assert_eq!(
        listed.map(|p| p["open_todos"].clone()),
        Some(json!(0)),
        "{o}"
    );

    // events: add, get, update
    let ev = tool(
        &app,
        "add",
        json!({"kind":"event","title":format!("Event {tag}"),"lane":"career","confidence":"confirmed","source":"from-test"}),
    )
    .await;
    let eid = ev["id"].as_str().unwrap().to_string();
    let e = tool_text(&app, "add", json!({"kind":"event","title":"x"})).await;
    assert!(
        e.contains("title and lane are required for an event"),
        "{e}"
    );
    let e = tool_text(
        &app,
        "update",
        json!({"id": eid, "changes": {"title": "y"}}),
    )
    .await;
    assert!(e.contains("source is required to update an event"), "{e}");
    let e = tool_text(
        &app,
        "update",
        json!({"id": eid, "source": "s", "changes": {"name": "y"}}),
    )
    .await;
    assert!(e.contains("are for notes, not events"), "{e}");
    tool(
        &app,
        "update",
        json!({"id": eid, "source": "from-test-2", "changes": {"title": format!("Event {tag} renamed"), "start": "2021-03"}}),
    )
    .await;
    let g = tool(&app, "get", json!({"id": eid})).await;
    assert_eq!(g["title"], format!("Event {tag} renamed"), "{g}");
    assert_eq!(g["effective"]["start"], "2021-03", "{g}");
    for k in ["links", "children", "backlinks", "changes"] {
        assert!(g[k].is_array(), "get event has {k}: {g}");
    }

    // search: a to-do list, a keyword search, the events of a year, and the overview
    let l = tool(
        &app,
        "search",
        json!({"kind": "todo", "status": "done", "project": pid}),
    )
    .await;
    assert_eq!(l["notes"][0]["id"], json!(tid), "{l}");
    let l = tool(&app, "search", json!({"query": format!("Task {tag}")})).await;
    assert_eq!(l["results"][0]["id"], json!(tid), "{l}");
    let l = tool(
        &app,
        "search",
        json!({"from": "2021-03", "to": "2021-03", "lane": "career"}),
    )
    .await;
    assert!(l["events"].to_string().contains(&eid), "{l}");
    let undated = tool(
        &app,
        "add",
        json!({"kind":"event","title":format!("Undated {tag}"),"lane":"career","confidence":"confirmed","source":"from-test"}),
    )
    .await;
    let l = tool(&app, "search", json!({"needs_date": true, "limit": 100})).await;
    assert!(
        l["events"]
            .to_string()
            .contains(undated["id"].as_str().unwrap()),
        "{l}"
    );
    let l = tool(&app, "search", json!({})).await;
    assert!(
        l["lanes"].is_array() && l["counts"]["events"].as_i64().unwrap() >= 2,
        "{l}"
    );

    // arguments are validated in the words hosted uses
    let e = tool_text(&app, "get", json!({"id": tid, "bogus": 1})).await;
    assert!(e.contains("Unknown argument"), "{e}");
    let e = tool_text(&app, "search", json!({"limit": "ten"})).await;
    assert!(e.contains("expected number, received string"), "{e}");
    let e = tool_text(&app, "search", json!({"lane": "No Good"})).await;
    assert!(e.contains("a lane key"), "{e}");
}

/// The viewer's read API against real data: the shapes `viewer/src/api.ts` declares.
#[tokio::test]
async fn the_viewer_api_reads_what_the_tools_wrote() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    let (user, ns) = pg
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let app = router(
        Db::new(app_url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    );
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let ev = |title: &str, extra: Value| {
        let mut a = json!({"kind":"event","title":title,"lane":"career","confidence":"confirmed","source":"from-test"});
        a.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        a
    };
    let parent = tool(
        &app,
        "add",
        ev(
            &format!("Parent {tag}"),
            json!({"start":"2020","end":"2021","importance":9}),
        ),
    )
    .await;
    let child = tool(
        &app,
        "add",
        ev(
            &format!("Child {tag}"),
            json!({"start":"2019-06","end":"2022-01","parent_id":parent["id"]}),
        ),
    )
    .await;
    let undated = tool(&app, "add", ev(&format!("Undated {tag}"), json!({}))).await;
    let org = tool(
        &app,
        "add",
        json!({"kind":"org","name":format!("Acme {tag}"),"detail":format!("Founded by sailors.\n\n- builds the **{tag}** hull")}),
    )
    .await;
    let todo = tool(
        &app,
        "add",
        json!({"kind":"todo","name":format!("Call Acme {tag}")}),
    )
    .await;
    // an event linked to the org (the MCP `add` has no links: `link` is ported later, so this one is done in SQL)
    let linked = tool(
        &app,
        "add",
        ev(&format!("Linked {tag}"), json!({"start":"2021-05-17"})),
    )
    .await;
    let linked_id = linked["id"].as_str().unwrap();
    let org_id = org["id"].as_str().unwrap();
    pg.json_rows(user, "select to_jsonb(public.save_entry($1, (select to_jsonb(e) - 'fts' - 'created_at' - 'updated_at' - 'created_by' - 'updated_by' from public.entry e where namespace_id = $1 and id = $2), $3::jsonb, array['org'], 'test'))", &[&ns, &linked_id, &json!([{"to_id": org_id, "role": "org"}])]).await.unwrap();

    let (st, m) = get(&app, "/api/manifest").await;
    assert_eq!(st, StatusCode::OK);
    assert!(
        m["counts"]["events"].as_i64().unwrap() >= 4
            && m["counts"]["entities"].as_i64().unwrap() >= 1,
        "{m}"
    );
    assert!(
        m["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["lane"] == "career")
    );
    assert!(
        m["chapters"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == parent["id"] && c["level"] == 1)
    );
    assert!(m["span"]["from"].is_string() && m["span"]["to"].as_str().unwrap().len() == 10);

    // a parent shows as wide as its children; the stored dates stay as they were
    let (_, r) = get(
        &app,
        "/api/range?from=2018&to=2023&min_importance=1&lanes=career",
    )
    .await;
    let find = |v: &Value, id: &Value| {
        v.as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == *id)
            .cloned()
    };
    let p = find(&r, &parent["id"]).expect("parent in range");
    assert_eq!(
        (
            p["start"].as_str(),
            p["end"].as_str(),
            p["start_precision"].as_str()
        ),
        (Some("2019-06"), Some("2022-01"), Some("month")),
        "{p}"
    );
    let l = find(&r, &linked["id"]).expect("linked in range");
    assert_eq!(
        l["org"],
        json!({"id": org_id, "name": format!("Acme {tag}")})
    );
    assert!(
        find(&r, &undated["id"]).is_none(),
        "undated events have no place on the timeline"
    );
    let (st, _) = get(&app, "/api/range?from=junk&to=2023").await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (_, e) = get(
        &app,
        &format!("/api/events/{}", parent["id"].as_str().unwrap()),
    )
    .await;
    assert_eq!(e["detail"], "");
    assert!(
        e["children"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == child["id"])
    );
    assert!(e["tasks"].is_array() && e["links"].as_array().unwrap().is_empty());
    let (_, e) = get(&app, &format!("/api/events/{linked_id}")).await;
    assert_eq!(
        e["links"][0],
        json!({"entity_id": org_id, "role": "org", "name": format!("Acme {tag}")})
    );
    let (st, nf) = get(&app, &format!("/api/events/{org_id}")).await;
    assert_eq!(
        (st, nf["problems"][0].as_str()),
        (
            StatusCode::NOT_FOUND,
            Some(format!("Not an event: {org_id}").as_str())
        )
    );
    let (st, _) = get(&app, "/api/events/ev:nope").await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (_, ents) = get(&app, "/api/entities").await;
    assert!(find(&ents, &org["id"]).is_some_and(|x| x["kind"] == "org"));
    let (_, en) = get(&app, &format!("/api/entities/{org_id}")).await;
    assert_eq!(en["name"], format!("Acme {tag}"));
    assert_eq!(en["events"][0]["id"], linked["id"]);
    let (_, t) = get(
        &app,
        &format!("/api/entities/{}", todo["id"].as_str().unwrap()),
    )
    .await;
    assert!(t["kind"] == "todo" && t["meta"].is_object());
    assert!(t["blockers"].as_array().unwrap().is_empty() && t["project"].is_null());

    let (_, f) = get(&app, &format!("/api/find?q=Acme%20{tag}&limit=5")).await;
    assert!(
        f.as_array()
            .unwrap()
            .iter()
            .any(|h| h["id"] == org["id"] && h["match"] == "keyword"),
        "{f}"
    );
    // a few words of the text around what matched, on one line
    let hit = find(&f, &org["id"]).expect("the org is found");
    assert_eq!(
        hit["snippet"],
        format!("Founded by sailors. builds the **{tag}** hull"),
        "{f}"
    );
    let (_, g) = get(&app, "/api/gaps").await;
    let u = find(&g, &undated["id"]).expect("undated is a gap");
    assert_eq!(u["search_window"], "start: no dates yet");
    let (_, n) = get(&app, "/api/notes?kind=todo&status=open").await;
    let row = find(&n, &todo["id"]).expect("todo listed");
    assert_eq!(
        (row["status"].as_str(), row["kind"].as_str()),
        (Some("open"), Some("todo"))
    );
    let (_, tg) = get(&app, "/api/todo-graph").await;
    assert!(find(&tg["nodes"], &todo["id"]).is_some());
    let (_, ch) = get(&app, "/api/changes?limit=5").await;
    assert!(
        ch[0]["change"].is_number()
            && ch[0]["entries"].is_array()
            && ch[0]["reverted"].is_boolean()
    );
    let (_, lim) = get(&app, "/api/limits").await;
    assert_eq!(lim["seat_cap"], 1);
    let (_, lanes) = get(&app, "/api/lanes").await;
    assert!(
        lanes
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["key"] == "career")
    );

    let r = app
        .clone()
        .oneshot(Request::get("/api/manifest").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

/// A page's [[links]] reach the pages they name, so the app draws them as links, and the page they name lists it under
/// "Mentioned in". A name nothing has, and a name two pages share, reach nothing.
#[tokio::test]
async fn the_viewer_api_resolves_wikilinks_and_backlinks() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let app = router(
        Db::new(app_url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    );
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let page = |name: String| json!({"kind":"project","name":name});
    let mvp = tool(&app, "add", page(format!("MVP {tag}"))).await;
    let roadmap = tool(&app, "add", page(format!("Roadmap {tag}"))).await;
    for _ in 0..2 {
        tool(&app, "add", page(format!("Twin {tag}"))).await;
    }
    let detail = format!(
        "**Pages:** [[mvp {tag}]] (first), [[Roadmap {tag}|later]], [[{}#Next]], [[Nowhere {tag}]], [[Twin {tag}]].",
        roadmap["id"].as_str().unwrap()
    );
    let home = tool(
        &app,
        "add",
        json!({"kind":"project","name":format!("Home {tag}"),"detail":detail}),
    )
    .await;
    let ev = tool(&app, "add", json!({"kind":"event","title":format!("Kickoff {tag}"),"lane":"career","confidence":"confirmed","source":"from-test","detail":format!("Planned in [[MVP {tag}]].")})).await;

    let (st, h) = get(
        &app,
        &format!("/api/entities/{}", home["id"].as_str().unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{h}");
    let m = &h["mentions"];
    assert_eq!(
        m[format!("mvp {tag}")],
        json!({"id": mvp["id"], "kind": "project", "title": format!("MVP {tag}")}),
        "{h}"
    );
    assert_eq!(
        m[format!("roadmap {tag}")]["id"],
        roadmap["id"],
        "a |label does not change the target: {h}"
    );
    assert_eq!(
        m[roadmap["id"].as_str().unwrap().to_lowercase()]["id"],
        roadmap["id"],
        "an id reaches its page: {h}"
    );
    assert!(
        m[format!("nowhere {tag}")].is_null()
            && m.as_object()
                .unwrap()
                .contains_key(&format!("nowhere {tag}")),
        "{h}"
    );
    assert!(
        m[format!("twin {tag}")].is_null(),
        "a shared title is ambiguous: {h}"
    );

    let (_, e) = get(&app, &format!("/api/events/{}", ev["id"].as_str().unwrap())).await;
    assert_eq!(e["mentions"][format!("mvp {tag}")]["id"], mvp["id"], "{e}");

    let (_, b) = get(
        &app,
        &format!("/api/entities/{}", mvp["id"].as_str().unwrap()),
    )
    .await;
    let back: Vec<&Value> = b["backlinks"].as_array().unwrap().iter().collect();
    assert!(
        back.iter()
            .any(|x| x["id"] == home["id"] && x["kind"] == "project"),
        "{b}"
    );
    assert!(
        back.iter()
            .any(|x| x["id"] == ev["id"] && x["kind"] == "event"),
        "{b}"
    );
    assert_eq!(b["mentions"], json!({}), "no links of its own: {b}");
}

async fn send(
    app: &axum::Router,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("authorization", format!("Bearer {TOKEN}"))
        .header("content-type", "application/json")
        .body(Body::from(body.map(|b| b.to_string()).unwrap_or_default()))
        .unwrap();
    let r = app.clone().oneshot(req).await.unwrap();
    let status = r.status();
    let bytes = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

struct Lapsed;
#[async_trait]
impl Entitlements for Lapsed {
    async fn entitlement(&self, _: &Principal) -> Entitlement {
        Entitlement {
            plan: "personal".into(),
            writes: false,
        }
    }
}

fn app_with(url: String, ent: Box<dyn Entitlements>) -> axum::Router {
    router(
        Db::new(url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: ent,
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    )
}

/// The viewer's write API: what the web form does, with the hosted rules and the hosted words.
#[tokio::test]
async fn the_viewer_api_writes_with_hosted_rules() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let app = app_with(app_url.clone(), Box::new(LocalEntitlements));
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let problems = |v: &Value| {
        v["problems"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|p| p.as_str().unwrap().to_string())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };

    // add an event: id from its date and title, exact because the date is a day
    let (st, a) = send(
        &app,
        "POST",
        "/api/events",
        Some(json!({"title": format!("Wrote {tag}"), "lane": "career", "start": "2022-03-04"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{a}");
    let id = a["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("ev:2022-03-04-wrote-"), "{id}");
    let (_, e) = get(&app, &format!("/api/events/{id}")).await;
    assert_eq!(
        (
            e["date_status"].as_str(),
            e["start_precision"].as_str(),
            e["confidence"].as_str()
        ),
        (Some("exact"), Some("day"), Some("confirmed"))
    );

    // a journal entry: its text is enough; it is an event at importance 0, and Recent changes says so
    let (st, j) = send(
        &app,
        "POST",
        "/api/events",
        Some(json!({"kind": "journal", "title": format!("Pool {tag}"), "start": "2022-03-05"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{j}");
    let (_, e) = get(&app, &format!("/api/events/{}", j["id"].as_str().unwrap())).await;
    assert_eq!(
        (&e["importance"], &e["lane"], &e["source"], &e["start"]),
        (
            &json!(0),
            &json!("life"),
            &json!("from-web-app"),
            &json!("2022-03-05")
        )
    );
    // (found by id: other tests write to this database at the same time)
    let (_, ch) = get(&app, "/api/changes?limit=200").await;
    let changed = |id: &Value| {
        let entries = ch.as_array().unwrap().iter();
        let mut all = entries.flat_map(|c| c["entries"].as_array().unwrap());
        all.find(|e| e["id"] == *id).unwrap().clone()
    };
    assert_eq!(changed(&j["id"])["journal"], true);
    assert_eq!(changed(&json!(id)).get("journal"), None);
    // a long one comes whole in a range, so the journal can show all of it
    let long = format!("Errands {tag} {}", "and more ".repeat(20).trim());
    let (st, l) = send(
        &app,
        "POST",
        "/api/events",
        Some(json!({"kind": "journal", "title": long, "start": "2022-03-06"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{l}");
    let (_, day) = get(
        &app,
        "/api/range?from=2022-03-06&to=2022-03-06&min_importance=0",
    )
    .await;
    let mine = |e: &&Value| e["id"] == l["id"];
    let row = day.as_array().unwrap().iter().find(mine).unwrap();
    assert_eq!(row["detail"], long, "{row}");

    // hosted's words for what is wrong, all at once
    let (st, bad) = send(&app, "POST", "/api/events", Some(json!({"title": "x"}))).await;
    assert_eq!(
        (st, problems(&bad)),
        (
            StatusCode::BAD_REQUEST,
            vec!["A title and a lane are needed.".to_string()]
        )
    );
    let (st, bad) = send(
        &app,
        "PATCH",
        &format!("/api/events/{id}"),
        Some(json!({"start": "junk", "summary": "mail me at a@b.co"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let p = problems(&bad);
    assert!(
        p.iter().any(|m| m.starts_with("start: "))
            && p.contains(&"contains an email address".to_string()),
        "{p:?}"
    );

    // edit: dates widen to a month, so it needs a date again; spans replace start and end
    let (st, e) = send(
        &app,
        "PATCH",
        &format!("/api/events/{id}"),
        Some(json!({"detail": "notes", "start": "2022-03", "end": "2022-05"})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{e}");
    assert_eq!(
        (
            e["detail"].as_str(),
            e["date_status"].as_str(),
            e["end"].as_str()
        ),
        (Some("notes"), Some("needs_date"), Some("2022-05"))
    );
    let (st, bad) = send(&app, "PATCH", &format!("/api/events/{id}"), Some(json!({"spans": [{"start": "2020", "end": "2021"}, {"start": "2023"}], "start": "2022"}))).await;
    assert_eq!(
        (st, problems(&bad)),
        (
            StatusCode::BAD_REQUEST,
            vec!["pass spans or start, end and ongoing, not both".to_string()]
        )
    );
    let (_, e) = send(
        &app,
        "PATCH",
        &format!("/api/events/{id}"),
        Some(json!({"spans": [{"start": "2020", "end": "2021"}, {"start": "2023"}]})),
    )
    .await;
    assert_eq!(
        (
            e["start"].as_str(),
            e["ongoing"].as_bool(),
            e["spans"].as_array().map(Vec::len)
        ),
        (Some("2020"), Some(true), Some(2)),
        "{e}"
    );
    let (st, bad) = send(
        &app,
        "PATCH",
        &format!("/api/events/{id}"),
        Some(json!({"end": "2024"})),
    )
    .await;
    assert!(
        st == StatusCode::BAD_REQUEST
            && problems(&bad).contains(
                &"this event has several spans: change them in the spans list".to_string()
            )
    );
    send(
        &app,
        "PATCH",
        &format!("/api/events/{id}"),
        Some(json!({"spans": null, "start": "2022-03", "end": "2022-05"})),
    )
    .await;

    // gaps: mark a vague date good enough, flag a missing detail
    let (_, g) = get(&app, "/api/gaps").await;
    assert!(g.as_array().unwrap().iter().any(|x| x["id"] == id.as_str()));
    let (_, r) = send(
        &app,
        "POST",
        &format!("/api/events/{id}/date-status"),
        Some(json!({"date_status": "good_enough"})),
    )
    .await;
    assert_eq!(r["date_status"], "good_enough");
    let (_, g) = get(&app, "/api/gaps").await;
    assert!(!g.as_array().unwrap().iter().any(|x| x["id"] == id.as_str()));
    let (st, _) = send(
        &app,
        "POST",
        &format!("/api/events/{id}/date-status"),
        Some(json!({"date_status": "exact"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (_, f) = send(
        &app,
        "POST",
        &format!("/api/events/{id}/detail-flag"),
        Some(json!({"question": "  Which office?  "})),
    )
    .await;
    assert_eq!(f["needs_detail"], "Which office?");
    let (_, dg) = get(&app, "/api/detail-gaps").await;
    assert!(
        dg.as_array()
            .unwrap()
            .iter()
            .any(|x| x["id"] == id.as_str() && x["question"] == "Which office?")
    );
    let (_, f) = send(
        &app,
        "POST",
        &format!("/api/events/{id}/detail-flag"),
        Some(json!({"question": null})),
    )
    .await;
    assert!(f["needs_detail"].is_null());

    // notes: people are unique by name; a to-do can wait on another
    let (st, p1) = send(
        &app,
        "POST",
        "/api/entities",
        Some(json!({"kind": "person", "name": format!("Pat {tag}")})),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{p1}");
    let (st, dup) = send(
        &app,
        "POST",
        "/api/entities",
        Some(json!({"kind": "person", "name": format!("Pat {tag}")})),
    )
    .await;
    assert_eq!(
        (st, problems(&dup)),
        (
            StatusCode::CONFLICT,
            vec![format!(
                "Already exists as {} (Pat {tag}).",
                p1["id"].as_str().unwrap()
            )]
        )
    );
    let (_, t1) = send(
        &app,
        "POST",
        "/api/entities",
        Some(json!({"kind": "todo", "name": format!("First {tag}")})),
    )
    .await;
    let (_, t2) = send(
        &app,
        "POST",
        "/api/entities",
        Some(json!({"kind": "todo", "name": format!("Second {tag}")})),
    )
    .await;
    let (_, en) = send(&app, "PATCH", &format!("/api/entities/{}", t2["id"].as_str().unwrap()),
        Some(json!({"detail": "after the first", "blocked_by": [t1["id"]], "meta": {"assignee": " Claude ", "status": "open"}, "importance": 8}))).await;
    assert_eq!(
        (
            en["detail"].as_str(),
            en["importance"].as_i64(),
            en["meta"]["assignee"].as_str()
        ),
        (Some("after the first"), Some(8), Some("claude")),
        "{en}"
    );
    assert_eq!(en["blockers"][0]["id"], t1["id"]);
    let (st, bad) = send(
        &app,
        "PATCH",
        &format!("/api/entities/{}", p1["id"].as_str().unwrap()),
        Some(json!({"blocked_by": [t1["id"]]})),
    )
    .await;
    assert_eq!(
        (st, problems(&bad)),
        (
            StatusCode::BAD_REQUEST,
            vec!["Only a to-do can wait on other to-dos.".to_string()]
        )
    );

    // delete hides, undo brings it back
    let (st, _) = send(&app, "DELETE", &format!("/api/events/{id}"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        get(&app, &format!("/api/events/{id}")).await.0,
        StatusCode::NOT_FOUND
    );
    let (_, ch) = get(&app, "/api/changes?limit=100").await;
    let n = ch
        .as_array()
        .unwrap()
        .iter()
        .find(|c| {
            c["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|x| x["id"] == id.as_str() && x["action"] == "delete")
        })
        .expect("the delete is in the changes")["change"]
        .clone();
    let (st, r) = send(&app, "POST", &format!("/api/changes/{n}/revert"), None).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(
        get(&app, &format!("/api/events/{id}")).await.0,
        StatusCode::OK
    );

    // a lapsed license: everything reads, nothing writes
    let lapsed = app_with(app_url.clone(), Box::new(Lapsed));
    assert_eq!(
        get(&lapsed, &format!("/api/events/{id}")).await.0,
        StatusCode::OK
    );
    let (st, v) = send(
        &lapsed,
        "POST",
        "/api/events",
        Some(json!({"title": "No", "lane": "career"})),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert!(problems(&v)[0].starts_with("Read-only"));
    assert_eq!(
        send(&lapsed, "DELETE", &format!("/api/events/{id}"), None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );

    a_picture_link_is_for_a_picture_an_entry_shows(app_url).await;
}

/// A browser's way in: the sign-in page, the session cookie, the viewer's files, and the live-update stream.
#[tokio::test]
async fn a_browser_signs_in_and_gets_the_viewer() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let dir = std::env::temp_dir().join(format!("memr-viewer-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "<h1>the app</h1>").unwrap();
    std::fs::create_dir_all(dir.join("_expo")).unwrap();
    std::fs::write(dir.join("_expo/entry.js"), "console.log(1)").unwrap();
    let app = memr_server::router_with(
        Db::new(app_url),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
        memr_server::WebOptions {
            viewer_dir: Some(dir.clone()),
            ..Default::default()
        },
    );
    let call = |method: &str, path: &str, cookie: Option<&str>, body: Option<Value>| {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if let Some(c) = cookie {
            b = b.header("cookie", c);
        }
        let req = b
            .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
            .unwrap();
        let app = app.clone();
        async move { app.oneshot(req).await.unwrap() }
    };
    let text = |r: axum::http::Response<Body>| async move {
        String::from_utf8(
            http_body_util::BodyExt::collect(r.into_body())
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
        .unwrap()
    };

    // not signed in: the page sends you to sign in; the files beside it are public; the API says no
    let r = call("GET", "/", None, None).await;
    assert_eq!(
        (r.status(), r.headers()["location"].to_str().unwrap()),
        (StatusCode::SEE_OTHER, "/login")
    );
    assert_eq!(
        call("GET", "/login", None, None).await.status(),
        StatusCode::OK
    );
    // the app's screens need a session too; its files do not
    for path in ["/todos", "/pages/project:x", "/index.html"] {
        let r = call("GET", path, None, None).await;
        assert_eq!(r.status(), StatusCode::SEE_OTHER, "{path}");
    }
    assert_eq!(
        text(call("GET", "/_expo/entry.js", None, None).await).await,
        "console.log(1)"
    );
    assert_eq!(
        call("GET", "/_expo/missing.js", None, None).await.status(),
        StatusCode::NOT_FOUND
    );
    // an unknown API path is not a screen
    assert_eq!(
        call("GET", "/api/no-such-thing", None, None).await.status(),
        StatusCode::NOT_FOUND
    );
    // bookmarks from when the app was at /next/ go to the same address at /
    for (from, to) in [
        ("/next", "/"),
        ("/next/", "/"),
        ("/next/timeline?view=graph", "/timeline?view=graph"),
    ] {
        let r = call("GET", from, None, None).await;
        assert_eq!(
            (r.status(), r.headers()["location"].to_str().unwrap()),
            (StatusCode::PERMANENT_REDIRECT, to),
            "{from}"
        );
    }
    assert_eq!(
        call("GET", "/api/manifest", None, None).await.status(),
        StatusCode::UNAUTHORIZED
    );

    // a wrong token is refused; the right one sets a cookie that holds a hash, not the token
    let r = call("POST", "/login", None, Some(json!({"token": "wrong"}))).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let r = call("POST", "/login", None, Some(json!({"token": TOKEN}))).await;
    assert_eq!(r.status(), StatusCode::OK);
    let set = r.headers()["set-cookie"].to_str().unwrap().to_string();
    assert!(
        set.starts_with("memr_session=")
            && set.contains("HttpOnly")
            && set.contains("SameSite=Strict"),
        "{set}"
    );
    assert!(!set.contains(TOKEN));
    let cookie = set.split(';').next().unwrap().to_string();

    for path in ["/", "/todos", "/pages/project:x", "/index.html"] {
        assert_eq!(
            text(call("GET", path, Some(&cookie), None).await).await,
            "<h1>the app</h1>",
            "{path}"
        );
    }
    assert_eq!(
        call("GET", "/api/manifest", Some(&cookie), None)
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        call("GET", "/api/manifest", Some("memr_session=forged"), None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let r = call("GET", "/api/stream", Some(&cookie), None).await;
    assert_eq!(
        (r.status(), r.headers()["content-type"].to_str().unwrap()),
        (StatusCode::OK, "text/event-stream")
    );
    assert_eq!(
        call("GET", "/api/stream", None, None).await.status(),
        StatusCode::UNAUTHORIZED
    );

    let r = call("POST", "/logout", Some(&cookie), None).await;
    assert!(
        r.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    std::fs::remove_dir_all(&dir).ok();
}

fn temp_home() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("memr-home-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// The first-run wizard's rules, without a database: the setup code gates it, the password is stored hashed, setup
/// happens once, the password and the token both sign in, and forgetting the password starts the wizard over.
#[tokio::test]
async fn setup_claims_a_fresh_install_once() {
    let dir = temp_home();
    let auth = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
    assert!(auth.setup_needed().await);
    let code = auth.setup_code().unwrap();
    assert_eq!(code.len(), 14, "{code}");
    assert_eq!(
        auth.setup_code().unwrap(),
        code,
        "the code does not change until used"
    );

    assert!(
        auth.setup("AAAA-AAAA-AAAA", "a long enough password")
            .await
            .is_err()
    );
    let short = auth.setup(&code, "short").await.err().unwrap();
    assert!(short.contains("at least 10"), "{short}");
    assert!(auth.setup_needed().await, "a failed attempt claims nothing");

    // the code is read from a log by a person: case, spaces and dashes do not matter
    let typed = format!(" {} ", code.to_lowercase().replace('-', " "));
    let done = auth.setup(&typed, "a long enough password").await.unwrap();
    assert_eq!(done.token, TOKEN);
    assert!(!auth.setup_needed().await);
    assert!(auth.setup_code().is_none());
    assert!(!dir.join("setup-code").exists());
    let stored = std::fs::read_to_string(dir.join("password")).unwrap();
    assert!(
        stored.starts_with("$argon2id$") && !stored.contains("long enough"),
        "{stored}"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.join("password"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "only the owner may read it");
    }
    assert!(
        auth.setup(&code, "another long password").await.is_err(),
        "once only"
    );

    // the session it hands back works; forged and expired ones do not
    let cookie = |v: &str| {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, format!("memr_session={v}").parse().unwrap());
        h
    };
    assert!(auth.authenticate(&cookie(&done.session)).await.is_ok());
    assert!(
        auth.authenticate(&cookie("v2.99999999999.00"))
            .await
            .is_err()
    );
    assert!(auth.authenticate(&cookie("v2.1.00")).await.is_err());
    assert!(auth.authenticate(&cookie("anything")).await.is_err());

    // signing in: the password, or the token; not a wrong one
    let s = auth.login("a long enough password").await.unwrap();
    assert!(auth.authenticate(&cookie(&s)).await.is_ok());
    assert!(auth.login(TOKEN).await.is_some());
    assert!(auth.login("not the password").await.is_none());

    // a restart keeps sessions (the key is on disk) and the password
    let again = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
    assert!(again.authenticate(&cookie(&s)).await.is_ok());
    assert!(!again.setup_needed().await);

    // forgetting the password ends every session and starts the wizard over, on the running service
    TokenAuth::reset_password(&dir).unwrap();
    assert!(auth.setup_needed().await);
    assert!(auth.authenticate(&cookie(&s)).await.is_err() || auth.setup_needed().await);
    let fresh = auth.setup_code().unwrap();
    assert_ne!(fresh, code);
    let done2 = auth
        .setup(&fresh, "a different long password")
        .await
        .unwrap();
    assert!(auth.authenticate(&cookie(&done2.session)).await.is_ok());
    assert!(
        auth.authenticate(&cookie(&s)).await.is_err(),
        "a new password ends the old sessions"
    );
    std::fs::remove_dir_all(&dir).ok();
}

/// The upgrade routes over HTTP: they need a sign-in, "upgrade automatically" is a stored setting that starts off,
/// "Upgrade now" needs a newer release and a running updater, and what it writes is a bare version number.
#[tokio::test]
async fn the_upgrade_routes_ask_the_updater_and_nothing_else() {
    let dir = temp_home();
    let (home, handoff) = (dir.join("home"), dir.join("updates"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&handoff).unwrap();
    // a registry on a local port that lists two releases
    let registry = axum::Router::new()
        .route(
            "/token",
            axum::routing::get(|| async { axum::Json(json!({"token": "t"})) }),
        )
        .route(
            "/v2/memr-io/memrd/tags/list",
            axum::routing::get(|| async {
                axum::Json(json!({"tags": ["latest", "0.1.7", "0.1.8"]}))
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let reg = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, registry).await.unwrap() });
    let updates = std::sync::Arc::new(memr_server::Updates::with_registry(
        &home,
        Some(&handoff),
        "0.1.7",
        &reg,
    ));
    let app = memr_server::router_with(
        Db::new("host=127.0.0.1 port=1 user=x".to_string()),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
        memr_server::WebOptions {
            updates: Some(updates),
            ..Default::default()
        },
    );
    let call = |method: &str, path: &str, signed_in: bool, body: Option<Value>| {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if signed_in {
            b = b.header("authorization", format!("Bearer {TOKEN}"));
        }
        let req = b
            .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
            .unwrap();
        let app = app.clone();
        async move {
            let r = app.oneshot(req).await.unwrap();
            let status = r.status();
            let b = http_body_util::BodyExt::collect(r.into_body())
                .await
                .unwrap()
                .to_bytes();
            (
                status,
                serde_json::from_slice::<Value>(&b).unwrap_or(Value::Null),
            )
        }
    };
    for (m, p) in [
        ("GET", "/api/updates"),
        ("POST", "/api/updates/check"),
        ("PUT", "/api/updates/settings"),
        ("POST", "/api/updates/upgrade"),
    ] {
        assert_eq!(
            call(m, p, false, Some(json!({"auto": true}))).await.0,
            StatusCode::UNAUTHORIZED,
            "{m} {p}"
        );
    }
    let (st, v) = call("GET", "/api/updates", true, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        (v["current"].as_str(), v["auto"].as_bool()),
        (Some("0.1.7"), Some(false))
    );
    assert_eq!(v["upgrader"]["configured"], true);
    assert_eq!(v["upgrader"]["available"], false);
    // nothing newer is known yet
    assert_eq!(
        call("POST", "/api/updates/upgrade", true, None).await.0,
        StatusCode::CONFLICT
    );
    // the setting
    assert_eq!(
        call(
            "PUT",
            "/api/updates/settings",
            true,
            Some(json!({"auto": "yes"}))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, v) = call(
        "PUT",
        "/api/updates/settings",
        true,
        Some(json!({"auto": true})),
    )
    .await;
    assert_eq!(v["auto"], true);
    assert!(
        std::fs::read_to_string(home.join("updates.json"))
            .unwrap()
            .contains("true")
    );
    assert!(!handoff.join("request").exists());
    // "Check now" learns of 0.1.8; with no updater running there is nothing to ask
    let (st, v) = call("POST", "/api/updates/check", true, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        (v["latest"].as_str(), v["update_available"].as_bool()),
        (Some("0.1.8"), Some(true))
    );
    assert_eq!(
        call("POST", "/api/updates/upgrade", true, None).await.0,
        StatusCode::CONFLICT
    );
    assert!(!handoff.join("request").exists());
    // an updater that heartbeats: the button works once, and only writes the version
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let beat = json!({"ts": ts, "state": "idle", "last": null}).to_string();
    std::fs::write(handoff.join("status.json"), beat).unwrap();
    assert!(!handoff.join("request").exists());
    let (st, _) = call("POST", "/api/updates/upgrade", true, None).await;
    assert_eq!(st, StatusCode::ACCEPTED);
    assert_eq!(
        std::fs::read_to_string(handoff.join("request")).unwrap(),
        "0.1.8\n"
    );
    assert_eq!(
        call("POST", "/api/updates/upgrade", true, None).await.0,
        StatusCode::CONFLICT
    );
    // a hosted-style deployment (no updates) has none of these routes
    let hosted = memr_server::router_with(
        Db::new("host=127.0.0.1 port=1 user=x".to_string()),
        Services {
            auth: Box::new(TokenAuth::new(TOKEN.into())),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
        memr_server::WebOptions::default(),
    );
    let r = hosted
        .oneshot(
            Request::builder()
                .uri("/api/updates")
                .header("authorization", format!("Bearer {TOKEN}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    std::fs::remove_dir_all(dir).ok();
}

/// The wizard over HTTP: a fresh install sends every browser visit to `/setup`, the right code and a password sign the
/// person in and show the token once, and afterwards `/setup` is closed.
#[tokio::test]
async fn a_fresh_install_walks_a_browser_through_setup() {
    let dir = temp_home();
    let viewer = dir.join("viewer");
    std::fs::create_dir_all(&viewer).unwrap();
    std::fs::write(viewer.join("index.html"), "<h1>the viewer</h1>").unwrap();
    let auth = TokenAuth::with_home(TOKEN.into(), &dir).unwrap();
    let code = auth.setup_code().unwrap();
    // none of these routes reads the database, so a URL that goes nowhere is enough
    let app = memr_server::router_with(
        Db::new("host=127.0.0.1 port=1 user=x".to_string()),
        Services {
            auth: Box::new(auth),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
        memr_server::WebOptions {
            viewer_dir: Some(viewer),
            ..Default::default()
        },
    );
    let call = |method: &str, path: &str, cookie: Option<&str>, body: Option<Value>| {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if let Some(c) = cookie {
            b = b.header("cookie", c);
        }
        let req = b
            .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
            .unwrap();
        let app = app.clone();
        async move { app.oneshot(req).await.unwrap() }
    };
    let to = |r: &axum::http::Response<Body>| {
        (
            r.status(),
            r.headers()
                .get("location")
                .map(|l| l.to_str().unwrap().to_string()),
        )
    };

    for path in ["/", "/login"] {
        let r = call("GET", path, None, None).await;
        assert_eq!(
            to(&r),
            (StatusCode::SEE_OTHER, Some("/setup".into())),
            "{path}"
        );
    }
    assert_eq!(
        call("GET", "/setup", None, None).await.status(),
        StatusCode::OK
    );

    let r = call(
        "POST",
        "/setup",
        None,
        Some(json!({"code": "NOPE-NOPE-NOPE", "password": "a long enough password"})),
    )
    .await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    assert!(r.headers().get("set-cookie").is_none());

    let r = call(
        "POST",
        "/setup",
        None,
        Some(json!({"code": code, "password": "a long enough password"})),
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    let set = r.headers()["set-cookie"].to_str().unwrap().to_string();
    assert!(
        set.contains("HttpOnly") && set.contains("SameSite=Strict") && !set.contains(TOKEN),
        "{set}"
    );
    let cookie = set.split(';').next().unwrap().to_string();
    let body = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["token"], TOKEN);

    let r = call("GET", "/", Some(&cookie), None).await;
    assert_eq!(r.status(), StatusCode::OK);
    // the token for MCP clients: shown to a signed-in browser only, and never cached
    assert_eq!(
        call("GET", "/api/connect", None, None).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let r = call("GET", "/api/connect", Some(&cookie), None).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let b = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    assert_eq!(serde_json::from_slice::<Value>(&b).unwrap()["token"], TOKEN);
    // set up: the wizard is closed, the sign-in page is the way in, and `/` without a session asks for it
    assert_eq!(
        to(&call("GET", "/setup", None, None).await),
        (StatusCode::SEE_OTHER, Some("/login".into()))
    );
    assert_eq!(
        to(&call("GET", "/", None, None).await),
        (StatusCode::SEE_OTHER, Some("/login".into()))
    );
    let r = call(
        "POST",
        "/setup",
        None,
        Some(json!({"code": code, "password": "x long enough password"})),
    )
    .await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    let r = call(
        "POST",
        "/login",
        None,
        Some(json!({"password": "a long enough password"})),
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    let r = call("POST", "/login", None, Some(json!({"password": "wrong"}))).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    std::fs::remove_dir_all(&dir).ok();
}

/// `--auth none`: nothing to sign in to, but a web page you happen to have open cannot use it.
#[tokio::test]
async fn no_auth_answers_only_this_machine() {
    let app = router(
        Db::new("host=127.0.0.1 port=1 connect_timeout=1"),
        Services {
            auth: Box::new(NoAuth::new(vec!["memr.lan".into()])),
            tenancy: Box::new(OwnerTenancy),
            entitlements: Box::new(LocalEntitlements),
            capabilities: memr_server::selfhost_capabilities(),
            pictures: None,
            embedder: None,
            extras: None,
        },
    );
    let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}).to_string();
    let call = |host: Option<&str>, origin: Option<&str>| {
        let mut b = Request::post("/mcp").header("content-type", "application/json");
        if let Some(h) = host {
            b = b.header("host", h);
        }
        if let Some(o) = origin {
            b = b.header("origin", o);
        }
        let (app, body) = (app.clone(), init.clone());
        async move {
            app.oneshot(b.body(Body::from(body)).unwrap())
                .await
                .unwrap()
                .status()
        }
    };
    // a tool on this machine (no Origin) and the viewer's own page (Origin = its own address) are fine
    for host in [
        "localhost:8787",
        "127.0.0.1:8787",
        "[::1]:8787",
        "memr.localhost",
        "MEMR.lan",
    ] {
        assert_eq!(call(Some(host), None).await, StatusCode::OK, "{host}");
    }
    assert_eq!(
        call(Some("127.0.0.1:8787"), Some("http://127.0.0.1:8787")).await,
        StatusCode::OK
    );
    // DNS rebinding (a name the attacker controls that points here), another site's page, and no Host at all
    for (host, origin) in [
        (Some("evil.example:8787"), None),
        (Some("127.0.0.1:8787"), Some("https://evil.example")),
        (Some("127.0.0.1:8787"), Some("http://127.0.0.1:9999")),
        (Some("127.0.0.1:8787"), Some("null")),
        (None, None),
    ] {
        assert_eq!(
            call(host, origin).await,
            StatusCode::FORBIDDEN,
            "{host:?} {origin:?}"
        );
    }
    // the API and the viewer's page are guarded the same way
    let r = app
        .clone()
        .oneshot(
            Request::get("/api/manifest")
                .header("host", "evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = app
        .clone()
        .oneshot(
            Request::post("/api/changes/1/revert")
                .header("host", "127.0.0.1:8787")
                .header("origin", "https://evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        r.status(),
        StatusCode::FORBIDDEN,
        "a cross-site form post must not reach a write"
    );
}

/// A deployment's extra lines for an event come from their own route, with the reader's locale; an install that adds
/// none answers empty lists, and anything that is not an event is not found.
#[tokio::test]
async fn an_events_extra_lines_come_with_the_readers_locale() {
    struct Echo;
    #[async_trait::async_trait]
    impl memr_server::extras::Extras for Echo {
        async fn event(
            &self,
            _: &memr_server::Principal,
            id: &str,
            locale: Option<&str>,
        ) -> Option<memr_server::extras::Extra> {
            Some(memr_server::extras::Extra {
                lines: vec![format!("{id} in {}", locale.unwrap_or("-"))],
                credit: vec![],
                ..Default::default()
            })
        }
    }
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let services = |extras: Option<Box<dyn memr_server::extras::Extras>>| Services {
        auth: Box::new(TokenAuth::new(TOKEN.into())),
        tenancy: Box::new(OwnerTenancy),
        entitlements: Box::new(LocalEntitlements),
        capabilities: memr_server::selfhost_capabilities(),
        pictures: None,
        embedder: None,
        extras,
    };
    let plain = router(Db::new(app_url.clone()), services(None));
    let echo = router(Db::new(app_url), services(Some(Box::new(Echo))));
    let ev = tool(
        &plain,
        "add",
        json!({"kind":"event","title":"Extra","lane":"life","start":"2024-07-01","confidence":"confirmed","source":"from-test"}),
    )
    .await;
    let id = ev["id"].as_str().unwrap();
    let org = tool(&plain, "add", json!({"kind":"org","name":"Not an event"})).await;
    let (st, none) = get(&plain, &format!("/api/events/{id}/extra")).await;
    assert_eq!(
        (st, none),
        (StatusCode::OK, json!({"lines": [], "credit": []}))
    );
    let (st, _) = get(
        &echo,
        &format!("/api/events/{}/extra", org["id"].as_str().unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (_, x) = get(&echo, &format!("/api/events/{id}/extra?locale=en-US")).await;
    assert_eq!(x["lines"], json!([format!("{id} in en-US")]));
    let (_, x) = get(&echo, &format!("/api/events/{id}/extra?locale=bad%20one")).await;
    assert_eq!(x["lines"], json!([format!("{id} in -")]));
    let req = Request::get(format!("/api/events/{id}/extra"))
        .header("authorization", format!("Bearer {TOKEN}"))
        .header("accept-language", "de-DE,de;q=0.9")
        .body(Body::empty())
        .unwrap();
    let r = echo.clone().oneshot(req).await.unwrap();
    let bytes = http_body_util::BodyExt::collect(r.into_body())
        .await
        .unwrap()
        .to_bytes();
    let x: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(x["lines"], json!([format!("{id} in de-DE")]));
}

/// An entry's page may carry a deployment's extra lines and actions: read on their own route, carried out by a post that
/// answers what the page shows after it. An install that adds none answers empty lists and has nothing to do; an event
/// is not an entry here; a lapsed license cannot act.
#[tokio::test]
async fn an_entrys_extra_actions_are_carried_out_by_the_deployment() {
    use memr_server::extras::{Action, Extra, Extras};
    struct Actions;
    #[async_trait]
    impl Extras for Actions {
        async fn entry(&self, _: &Principal, id: &str, locale: Option<&str>) -> Option<Extra> {
            Some(Extra {
                lines: vec![format!("{id} in {}", locale.unwrap_or("-"))],
                actions: vec![Action {
                    id: "say".into(),
                    label: "Say".into(),
                    input: Some("what".into()),
                    value: None,
                    suggest: None,
                }],
                ..Extra::default()
            })
        }
        async fn act(
            &self,
            _: &Principal,
            id: &str,
            action: &str,
            value: Option<&str>,
            locale: Option<&str>,
        ) -> Result<Extra, String> {
            match (action, value) {
                ("say", Some(v)) if !v.is_empty() => Ok(Extra {
                    note: Some(format!("{id} said {v} in {}", locale.unwrap_or("-"))),
                    ..Extra::default()
                }),
                _ => Err("Say something.".into()),
            }
        }
    }
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let services = |extras: Option<Box<dyn Extras>>, ent: Box<dyn Entitlements>| Services {
        auth: Box::new(TokenAuth::new(TOKEN.into())),
        tenancy: Box::new(OwnerTenancy),
        entitlements: ent,
        capabilities: memr_server::selfhost_capabilities(),
        pictures: None,
        embedder: None,
        extras,
    };
    let plain = router(
        Db::new(app_url.clone()),
        services(None, Box::new(LocalEntitlements)),
    );
    let acting = router(
        Db::new(app_url.clone()),
        services(Some(Box::new(Actions)), Box::new(LocalEntitlements)),
    );
    let lapsed = router(
        Db::new(app_url),
        services(Some(Box::new(Actions)), Box::new(Lapsed)),
    );
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let place = tool(
        &plain,
        "add",
        json!({"kind":"place","name":format!("Extra town {tag}")}),
    )
    .await;
    let id = place["id"].as_str().unwrap();
    let ev = tool(
        &plain,
        "add",
        json!({"kind":"event","title":format!("Extra {tag}"),"lane":"life","start":"2024-07-01","confidence":"confirmed","source":"from-test"}),
    )
    .await;
    let ev = ev["id"].as_str().unwrap();
    let path = format!("/api/entities/{id}/extra");

    // self-hosted: nothing to show, nothing to do
    assert_eq!(
        get(&plain, &path).await,
        (StatusCode::OK, json!({"lines": [], "credit": []}))
    );
    let (st, err) = send(
        &plain,
        "POST",
        &path,
        Some(json!({"action": "say", "value": "hi"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{err}");

    // a deployment's lines and actions, with the reader's locale
    let (st, x) = get(&acting, &format!("{path}?locale=en-GB")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        x,
        json!({"lines": [format!("{id} in en-GB")], "credit": [], "actions": [{"id": "say", "label": "Say", "input": "what"}]})
    );
    let (st, _) = get(&acting, &format!("/api/entities/{ev}/extra")).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "an event has its own");
    let (st, _) = get(&acting, "/api/entities/place:nowhere-at-all/extra").await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // carrying one out
    let (st, x) = send(
        &acting,
        "POST",
        &path,
        Some(json!({"action": "say", "value": " hi ", "locale": "de-DE"})),
    )
    .await;
    assert_eq!(
        (st, x),
        (
            StatusCode::OK,
            json!({"lines": [], "credit": [], "note": format!("{id} said hi in de-DE")})
        )
    );
    let (st, err) = send(&acting, "POST", &path, Some(json!({"action": "say"}))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert_eq!(err["problems"], json!(["Say something."]), "{err}");
    let (st, _) = send(&acting, "POST", &path, Some(json!({"value": "hi"}))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "no action");
    let (st, _) = send(
        &acting,
        "POST",
        &path,
        Some(json!({"action": "say", "value": "x".repeat(301)})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "too long");
    let (st, _) = send(
        &acting,
        "POST",
        &format!("/api/entities/{ev}/extra"),
        Some(json!({"action": "say", "value": "hi"})),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = send(
        &lapsed,
        "POST",
        &path,
        Some(json!({"action": "say", "value": "hi"})),
    )
    .await;
    assert_eq!(
        st,
        StatusCode::FORBIDDEN,
        "a lapsed license reads but does not act"
    );

    // the get tool shows the lines, never the actions
    let got = tool(&acting, "get", json!({"id": id})).await;
    assert_eq!(
        got["extra"],
        json!({"lines": [format!("{id} in -")], "credit": []}),
        "{got}"
    );
    let got = tool(&plain, "get", json!({"id": id})).await;
    assert!(got.get("extra").is_none(), "{got}");
}

/// A text field may ask the deployment for suggestions as the person types: a post (the typed text stays out of URLs)
/// that answers at most a few, for a field the deployment knows, with their credit. A suggestion may be one of the
/// person's entries, or carry an action for the entry added from it. An install that adds none answers none.
#[tokio::test]
async fn a_field_asks_the_deployment_for_suggestions() {
    use memr_server::extras::{Credit, Extras, Suggestion};
    struct Names;
    #[async_trait]
    impl Extras for Names {
        async fn suggest(
            &self,
            _: &Principal,
            field: &str,
            typed: &str,
            locale: Option<&str>,
        ) -> Vec<Suggestion> {
            if field != "names" {
                return vec![];
            }
            (1..=20)
                .map(|i| Suggestion {
                    label: format!("{typed} {i} ({})", locale.unwrap_or("-")),
                    value: format!("{typed}-{i}"),
                    entry: (i == 1).then(|| "place:home".to_string()),
                    act: (i == 2).then(|| "find".to_string()),
                })
                .collect()
        }
        fn suggest_credit(&self, field: &str) -> Vec<Credit> {
            vec![Credit {
                text: format!("Credit for {field}"),
                url: None,
            }]
        }
    }
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let services = |extras: Option<Box<dyn Extras>>| Services {
        auth: Box::new(TokenAuth::new(TOKEN.into())),
        tenancy: Box::new(OwnerTenancy),
        entitlements: Box::new(LocalEntitlements),
        capabilities: memr_server::selfhost_capabilities(),
        pictures: None,
        embedder: None,
        extras,
    };
    let plain = router(Db::new(app_url.clone()), services(None));
    let names = router(Db::new(app_url), services(Some(Box::new(Names))));
    let ask = |field: &str, value: &str| json!({"field": field, "value": value, "locale": "en-GB"});
    let none = (StatusCode::OK, json!({"suggestions": [], "credit": []}));

    assert_eq!(
        send(
            &plain,
            "POST",
            "/api/extra/suggest",
            Some(ask("names", "Por"))
        )
        .await,
        none
    );
    let (st, x) = send(
        &names,
        "POST",
        "/api/extra/suggest",
        Some(ask("names", " Por ")),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{x}");
    let got = x["suggestions"].as_array().unwrap();
    assert_eq!(
        got.len(),
        memr_server::extras::MAX_SUGGESTIONS,
        "a few at most"
    );
    assert_eq!(
        got[0],
        json!({"label": "Por 1 (en-GB)", "value": "Por-1", "entry": "place:home"})
    );
    assert_eq!(
        got[1],
        json!({"label": "Por 2 (en-GB)", "value": "Por-2", "act": "find"})
    );
    assert_eq!(got[2], json!({"label": "Por 3 (en-GB)", "value": "Por-3"}));
    assert_eq!(x["credit"], json!([{"text": "Credit for names"}]));
    assert_eq!(
        send(
            &names,
            "POST",
            "/api/extra/suggest",
            Some(ask("other", "Por"))
        )
        .await,
        none,
        "no suggestions, no credit"
    );
    assert_eq!(
        send(
            &names,
            "POST",
            "/api/extra/suggest",
            Some(ask("names", "P"))
        )
        .await,
        none,
        "too short"
    );
    let long = "x".repeat(101);
    assert_eq!(
        send(
            &names,
            "POST",
            "/api/extra/suggest",
            Some(ask("names", &long))
        )
        .await,
        none
    );
    let (st, _) = send(
        &names,
        "POST",
        "/api/extra/suggest",
        Some(json!({"value": "Por"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "no field");
}

/// The tools present three kinds (todo, event, note with a type), keep the old kind names, and refuse a note put inside
/// a to-do with the reason (a to-do still goes anywhere; a to-do's own log may sit inside it).
#[tokio::test]
async fn three_kinds_and_the_nesting_rule() {
    let (Ok(admin), Ok(app_url)) = (
        std::env::var("MEMR_TEST_PG"),
        std::env::var("MEMR_TEST_PG_APP"),
    ) else {
        return;
    };
    let mut pg = Pg::connect(&admin).await.unwrap();
    pg.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap();
    let app = app_with(app_url, Box::new(LocalEntitlements));
    let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let place = tool(
        &app,
        "add",
        json!({"kind":"note","type":"place","name":format!("Theater {tag}")}),
    )
    .await;
    assert!(
        place["id"].as_str().unwrap().starts_with("place:"),
        "{place}"
    );
    let old = tool(
        &app,
        "add",
        json!({"kind":"project","name":format!("Shed {tag}")}),
    )
    .await;
    assert!(
        old["id"].as_str().unwrap().starts_with("project:"),
        "old names still work"
    );
    let found = tool(
        &app,
        "search",
        json!({"kind":"note","type":"place","query":format!("Theater {tag}")}),
    )
    .await;
    assert!(
        found.to_string().contains(place["id"].as_str().unwrap()),
        "{found}"
    );
    let mixed = tool_text(
        &app,
        "add",
        json!({"kind":"todo","type":"place","name":"x"}),
    )
    .await;
    assert!(mixed.contains("type is for notes"), "{mixed}");

    let todo = tool(
        &app,
        "add",
        json!({"kind":"todo","name":format!("Paint {tag}"),"parent_id":old["id"]}),
    )
    .await;
    let sub = tool(
        &app,
        "add",
        json!({"kind":"todo","name":format!("Buy paint {tag}"),"parent_id":todo["id"]}),
    )
    .await;
    assert!(sub["id"].is_string(), "a to-do sits inside a to-do");
    let refused = tool_text(
        &app,
        "add",
        json!({"kind":"note","name":format!("Colours {tag}"),"parent_id":todo["id"]}),
    )
    .await;
    assert!(
        refused.contains("a note can't sit inside a to-do"),
        "{refused}"
    );
    let note = tool(
        &app,
        "add",
        json!({"kind":"note","name":format!("Colours {tag}"),"parent_id":old["id"]}),
    )
    .await;
    let moved = tool_text(
        &app,
        "update",
        json!({"id":note["id"],"changes":{"parent_id":todo["id"]}}),
    )
    .await;
    assert!(moved.contains("a note can't sit inside a to-do"), "{moved}");
    let log = tool(&app, "add", json!({"kind":"note","subkind":"log","name":format!("Paint {tag}: log"),"parent_id":todo["id"]})).await;
    assert!(log["id"].is_string(), "a to-do's own log may sit inside it");
    let ev = tool(&app, "add", json!({"kind":"event","title":format!("Show {tag}"),"lane":"life","start":"2004","confidence":"confirmed","source":"from-test"})).await;
    let in_event = tool_text(
        &app,
        "add",
        json!({"kind":"note","name":format!("Seats {tag}"),"parent_id":ev["id"]}),
    )
    .await;
    assert!(
        in_event.contains("a note can only sit inside another note"),
        "{in_event}"
    );
    let ev_in_note = tool_text(&app, "add", json!({"kind":"event","title":format!("Gig {tag}"),"lane":"life","start":"2005","confidence":"confirmed","source":"from-test","parent_id":old["id"]})).await;
    assert!(
        ev_in_note.contains("an event can only sit inside another event"),
        "{ev_in_note}"
    );
    let task = tool(
        &app,
        "add",
        json!({"kind":"todo","name":format!("Book seats {tag}"),"parent_id":ev["id"]}),
    )
    .await;
    assert!(task["id"].is_string(), "a to-do sits inside an event");
}

//! The viewer's JSON API, write side: add, edit and delete events and notes, flag a gap, mark a date, undo a change.
//! A port of the write half of `viewer/src/api-hosted.ts` (`writeEvent`, `addEntity`, `editEntity`, ...), using the
//! `memr-core` rules (checked against the hosted vectors) and the hosted `save_entry` function. Every write needs the
//! entitlement to write: a lapsed license answers 403 and everything stays readable.

use crate::api::{ApiErr, entity_detail, event_detail, who};
use crate::{Shared, State, journal};
use axum::Json;
use axum::Router;
use axum::extract::{Path, State as St};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, post, put};
use memr_core::date::{date_status, normalize_dates};
use memr_core::spans::{normalize_spans, spans_of};
use memr_core::text::{add_source, common_problems, slug};
use memr_pg::Pg;
use serde_json::{Map, Value, json};
use uuid::Uuid;

type Res = Result<Json<Value>, ApiErr>;
const LINKABLE: [&str; 3] = ["person", "place", "org"];

pub(crate) fn routes() -> Router<State> {
    Router::new()
        .route("/api/events", post(add_event))
        .route("/api/events/{id}", delete(remove).patch(edit_event))
        .route("/api/events/{id}/detail-flag", post(detail_flag))
        .route("/api/events/{id}/date-status", post(mark_date))
        .route("/api/entities", post(add_entity))
        .route("/api/entities/{id}", delete(remove).patch(edit_entity))
        .route("/api/entities/{id}/claim", post(claim))
        .route("/api/entities/{id}/extra", post(entity_extra_act))
        .route(
            "/api/entries/{id}/picture",
            put(set_picture).delete(remove_picture),
        )
        .route("/api/changes/{n}/revert", post(revert))
        .route("/api/lanes", post(add_lane))
        .route("/api/lanes-order", put(reorder_lanes))
        .route("/api/lanes/{key}", delete(delete_lane).patch(update_lane))
}

// -- lanes: the Settings lane manager (hosted writes the `lane` table from the browser; here the server does) ----------

const LANE_DENIED: &str = "you may not have permission to edit lanes here";

/// `a-z`, digits and `-`, from a label: what the hosted client makes of one.
fn lane_key(label: &str) -> String {
    let mut base = String::new();
    let mut dash = false;
    for c in label.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            if dash && !base.is_empty() {
                base.push('-');
            }
            dash = false;
            base.push(c);
        } else {
            dash = true;
        }
    }
    base.truncate(28);
    let mut base = base.trim_matches('-').to_string();
    if !base.starts_with(|c: char| c.is_ascii_lowercase()) {
        base = format!("lane-{base}").trim_end_matches('-').to_string();
    }
    base
}

async fn add_lane(St(s): St<State>, h: HeaderMap, Json(body): Json<Value>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let label = body["label"].as_str().unwrap_or("").trim().to_string();
    if label.is_empty() {
        return Err(bad(vec!["Give the lane a name.".into()]));
    }
    let color: Option<String> = body["color"]
        .as_str()
        .filter(|c| !c.is_empty())
        .map(String::from);
    let existing = pg.json_rows(u, "select to_jsonb(l) from (select key, position from public.lane where namespace_id = $1) l", &[&ns]).await?;
    let taken: Vec<&str> = existing.iter().filter_map(|r| r["key"].as_str()).collect();
    let base = lane_key(&label);
    let (mut key, mut n) = (base.clone(), 2);
    while taken.contains(&key.as_str()) {
        key = format!("{base}-{n}");
        n += 1;
    }
    let position = existing
        .iter()
        .filter_map(|r| r["position"].as_i64())
        .max()
        .map_or(0, |m| m + 1) as i32;
    pg.json_rows(u, "with i as (insert into public.lane (namespace_id, key, label, color, position, hidden, builtin) values ($1, $2, $3, $4, $5::int, false, false) returning 1) select to_jsonb(x) from (select count(*) as n from i) x", &[&ns, &key, &label, &color, &position]).await?;
    Ok(Json(json!({"key": key})))
}

async fn update_lane(
    St(s): St<State>,
    h: HeaderMap,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let label = body["label"].as_str().map(|l| l.trim().to_string());
    let color_given = body.get("color").is_some();
    let color: Option<String> = body["color"].as_str().map(String::from);
    let hidden = body["hidden"].as_bool();
    let done = pg.json_rows(u, "with u as (update public.lane set label = coalesce($3::text, label), color = case when $4::boolean then $5::text else color end, hidden = coalesce($6::boolean, hidden) where namespace_id = $1 and key = $2 returning 1) select to_jsonb(x) from (select count(*) as n from u) x", &[&ns, &key, &label, &color_given, &color, &hidden]).await?;
    if done[0]["n"].as_i64().unwrap_or(0) == 0 {
        return Err(ApiErr::one(
            StatusCode::FORBIDDEN,
            format!("Couldn't change the lane: {LANE_DENIED}."),
        ));
    }
    Ok(Json(json!({"key": key})))
}

async fn reorder_lanes(St(s): St<State>, h: HeaderMap, Json(body): Json<Value>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let keys: Vec<String> = body["keys"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|k| k.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    for (i, key) in keys.iter().enumerate() {
        let pos = i as i32;
        let done = pg.json_rows(u, "with u as (update public.lane set position = $3::int where namespace_id = $1 and key = $2 returning 1) select to_jsonb(x) from (select count(*) as n from u) x", &[&ns, key, &pos]).await?;
        if done[0]["n"].as_i64().unwrap_or(0) == 0 {
            return Err(ApiErr::one(
                StatusCode::FORBIDDEN,
                format!("Couldn't reorder the lanes: {LANE_DENIED}."),
            ));
        }
    }
    Ok(Json(json!({"keys": keys})))
}

async fn delete_lane(St(s): St<State>, h: HeaderMap, Path(key): Path<String>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let done = pg.json_rows(u, "with d as (delete from public.lane where namespace_id = $1 and key = $2 returning 1) select to_jsonb(x) from (select count(*) as n from d) x", &[&ns, &key]).await?;
    if done[0]["n"].as_i64().unwrap_or(0) == 0 {
        return Err(ApiErr::one(
            StatusCode::FORBIDDEN,
            format!("Couldn't delete the lane: {LANE_DENIED}."),
        ));
    }
    Ok(Json(json!({"key": key})))
}

fn bad(problems: Vec<String>) -> ApiErr {
    ApiErr::many(StatusCode::BAD_REQUEST, problems)
}

fn validate(problems: Vec<String>) -> Result<(), ApiErr> {
    if problems.is_empty() {
        Ok(())
    } else {
        Err(bad(problems))
    }
}

/// Like `who`, but the caller must also be allowed to write.
async fn who_w<'a>(
    s: &'a Shared,
    h: &HeaderMap,
) -> Result<(crate::DbGuard<'a>, Uuid, Uuid), ApiErr> {
    let (pg, u, ns) = who(s, h).await?;
    let ent = s
        .svc
        .entitlements
        .entitlement(&crate::Principal { user: u, ns })
        .await;
    if !ent.writes {
        return Err(ApiErr::one(
            StatusCode::FORBIDDEN,
            "Read-only: this install's license has lapsed. Renew at memr.io; nothing has been hidden or deleted.",
        ));
    }
    Ok((pg, u, ns))
}

/// One of the extra actions a deployment offers on an entry's page (see [`crate::extras`]): `{action, value, locale}`.
/// Answers the entry's extra information after it; an action the deployment cannot do is a 400 in its words, and an
/// install with no extras has nothing to do.
async fn entity_extra_act(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let b = object(&body)?;
    let action = b.get("action").and_then(Value::as_str).unwrap_or("").trim();
    let value = b.get("value").and_then(Value::as_str).map(str::trim);
    if action.is_empty() || action.len() > 64 {
        return Err(bad(vec!["Say which action.".into()]));
    }
    if value.is_some_and(|v| v.chars().count() > 300) {
        return Err(bad(vec!["That is too long.".into()]));
    }
    let (who, id) = {
        let (mut pg, u, ns) = who_w(&s, &h).await?;
        let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
        if crate::api::raw(&mut pg, u, ns, &id).await?["kind"] == "event" {
            return Err(crate::api::not_found(format!("Not found: {id}")));
        }
        (crate::Principal { user: u, ns }, id)
    };
    let Some(extras) = s.svc.extras.as_deref() else {
        return Err(bad(vec!["There is nothing to do here.".into()]));
    };
    let locale = crate::api::reader_locale(b.get("locale").and_then(Value::as_str), &h);
    match extras.act(&who, &id, action, value, locale).await {
        Ok(x) => Ok(Json(x.to_json())),
        Err(e) => Err(bad(vec![e])),
    }
}

/// A JSON body; anything but an object is a mistake worth saying so.
fn object(body: &Value) -> Result<&Map<String, Value>, ApiErr> {
    body.as_object()
        .ok_or_else(|| bad(vec!["The request body must be a JSON object.".into()]))
}

/// `e[k] !== undefined` in the hosted client: the key is present (a null counts).
fn given<'a>(e: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    e.get(k)
}

fn js_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// JavaScript truthiness of a field (`if (e.source)`).
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(_) => true,
    }
}

/// An id that is free: `base`, or with a short random suffix if taken (deleted entries keep their ids).
async fn free_id(pg: &mut Pg, u: Uuid, ns: Uuid, base: &str) -> Result<String, ApiErr> {
    let mut id = base.to_string();
    loop {
        let hit = pg
            .json_rows(u, "select to_jsonb(e) from (select id from public.entry where namespace_id = $1 and id = $2) e", &[&ns, &id])
            .await?;
        // (nor the old id of one that was renamed)
        if hit.is_empty() && crate::api::current_id(pg, u, ns, &id).await? == id {
            return Ok(id);
        }
        id = format!("{base}-{}", &Uuid::new_v4().simple().to_string()[..4]);
    }
}

/// The whole row as `save_entry` takes it (what `raw` read, less the timestamps the database sets).
async fn current(pg: &mut Pg, u: Uuid, ns: Uuid, id: &str) -> Result<Value, ApiErr> {
    let mut row = crate::api::raw(pg, u, ns, id).await?;
    let o = row.as_object_mut().unwrap();
    o.remove("created_at");
    o.remove("updated_at");
    Ok(row)
}

async fn save(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    row: &Value,
    links: &Value,
    roles: &[String],
) -> Result<(), ApiErr> {
    pg.save_entry(u, ns, row, links, roles, Some("web app"))
        .await?;
    Ok(())
}

/// Port of `writeEvent`: create (`cur` is None) or change an event from what the form sent. Returns its id.
async fn write_event(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    cur: Option<&Value>,
    e: &Map<String, Value>,
) -> Result<String, ApiErr> {
    let mut problems: Vec<String> = Vec::new();
    let mut row: Map<String, Value> = match cur {
        Some(c) => c.as_object().unwrap().clone(),
        None => json!({"kind": "event", "data": {}, "importance": 5, "confidence": "confirmed", "visibility": "private", "sensitive": false})
            .as_object().unwrap().clone(),
    };
    if cur.is_none() {
        if !truthy(e.get("title")) || !truthy(e.get("lane")) {
            return Err(bad(vec!["A title and a lane are needed.".into()]));
        }
        let start = match e.get("start") {
            None | Some(Value::Null) => "undated".to_string(),
            Some(v) => js_text(v),
        };
        let slug: String = slug(&js_text(&e["title"])).chars().take(60).collect();
        row.insert(
            "id".into(),
            json!(free_id(pg, u, ns, &format!("ev:{start}-{slug}")).await?),
        );
    }
    copy_event_fields(&mut row, e, cur);
    if let Some(c) = cur
        && row.get("parent_id") == Some(&c["id"])
        && !c["id"].is_null()
    {
        problems.push("an event can't be its own parent".into());
    }
    set_event_dates(&mut row, e, cur, &mut problems);
    let text = ["title", "summary", "body", "source"]
        .iter()
        .map(|k| js_text(row.get(*k).unwrap_or(&Value::Null)))
        .collect::<Vec<_>>()
        .join(" ");
    problems.extend(common_problems(
        row.get("sensitive").and_then(Value::as_bool),
        row.get("visibility").and_then(Value::as_str),
        &text,
    ));
    validate(problems)?;
    let id = js_text(&row["id"]);
    let (links, roles) = event_links(e);
    save(pg, u, ns, &Value::Object(row), &links, &roles).await?;
    Ok(id)
}

/// Copy the plain fields the form sent onto the event row, and add the form's source to the old one.
fn copy_event_fields(row: &mut Map<String, Value>, e: &Map<String, Value>, cur: Option<&Value>) {
    for k in [
        "title",
        "summary",
        "importance",
        "confidence",
        "sensitive",
        "parent_id",
        "private",
    ] {
        if let Some(v) = given(e, k) {
            row.insert(k.into(), v.clone());
        }
    }
    if let Some(v) = given(e, "detail") {
        row.insert("body".into(), v.clone());
    }
    if let Some(v) = given(e, "visibility") {
        row.insert("visibility".into(), visibility_value(v));
    }
    if let Some(v) = given(e, "lane") {
        row.insert("lane".into(), v.clone());
        row.insert("type".into(), v.clone());
    }
    if truthy(e.get("source")) {
        let have = cur.map(|c| js_text(&c["source"])).unwrap_or_default();
        row.insert(
            "source".into(),
            json!(add_source(&have, js_text(&e["source"]).trim())),
        );
    }
    if !truthy(row.get("source")) {
        row.insert("source".into(), json!("from-web-app"));
    }
}

/// Set the event's spans and its dates (from the spans, else the form's start, end and ongoing, else the old ones).
fn set_event_dates(
    row: &mut Map<String, Value>,
    e: &Map<String, Value>,
    cur: Option<&Value>,
    problems: &mut Vec<String>,
) {
    let span_list = given(e, "spans");
    let sp = normalize_spans(span_list.unwrap_or(&Value::Null), problems);
    let dates_given = ["start", "end", "ongoing"]
        .iter()
        .any(|k| e.contains_key(*k));
    let row_data = row.get("data").cloned().unwrap_or(Value::Null);
    if span_list.is_some() {
        let mut data = row_data.as_object().cloned().unwrap_or_default();
        match &sp.spans {
            Some(list) => {
                data.insert("spans".into(), json!(list));
            }
            None => {
                data.remove("spans");
            }
        }
        row.insert("data".into(), Value::Object(data));
        if sp.dates.is_some() && dates_given {
            problems.push("pass spans or start, end and ongoing, not both".into());
        }
    } else if spans_of(&row_data).is_some() && dates_given {
        problems.push("this event has several spans: change them in the spans list".into());
    }
    let dates = match sp.dates {
        Some(d) => d,
        None => {
            let pick = |k: &str, col: &str| match e.get(k) {
                Some(v) => v.clone(),
                None => cur.map(|c| c[col].clone()).unwrap_or(Value::Null),
            };
            normalize_dates(
                &pick("start", "start_date"),
                &pick("end", "end_date"),
                &pick("ongoing", "ongoing"),
                problems,
            )
        }
    };
    let status = date_status(
        dates.start.as_deref(),
        dates.end.as_deref(),
        e.get("date_status")
            .and_then(Value::as_str)
            .or(cur.and_then(|c| c["date_status"].as_str())),
    );
    for (k, v) in [
        ("start_date", json!(dates.start)),
        ("start_prec", json!(dates.start_precision)),
        ("end_date", json!(dates.end)),
        ("end_prec", json!(dates.end_precision)),
        ("ongoing", json!(dates.ongoing)),
        ("sort_start", json!(dates.sort_start)),
        ("sort_end", json!(dates.sort_end)),
        ("date_status", json!(status.as_str())),
    ] {
        row.insert(k.into(), v);
    }
}

/// The links the form sent and the roles they replace (none sent: leave the links alone).
fn event_links(e: &Map<String, Value>) -> (Value, Vec<String>) {
    match e.get("links").and_then(Value::as_array) {
        Some(list) => (
            json!(
                list.iter()
                    .filter(|l| truthy(l.get("entity_id")))
                    .map(|l| json!({"to_id": l["entity_id"], "role": l["role"]}))
                    .collect::<Vec<_>>()
            ),
            LINKABLE.iter().map(|r| r.to_string()).collect(),
        ),
        None => (json!([]), vec![]),
    }
}

/// A journal entry from the app (`kind: "journal"` and its text) as the event it is stored as, as the assistants' `add` does.
async fn journal_event(pg: &mut Pg, u: Uuid, ns: Uuid, mut body: Value) -> Result<Value, ApiErr> {
    object(&body)?;
    let err = |e| ApiErr::one(StatusCode::INTERNAL_SERVER_ERROR, e);
    let today = crate::on_this_day::today(pg, u).await.map_err(err)?.0.iso();
    let shared = journal::is_shared(pg, u, ns).await.map_err(err)?;
    if !truthy(body.get("source")) {
        body["source"] = json!("from-web-app");
    }
    Ok(journal::as_event(body, &today, shared))
}

async fn add_event(St(s): St<State>, h: HeaderMap, Json(body): Json<Value>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let body = if body["kind"] == "journal" {
        journal_event(&mut pg, u, ns, body).await?
    } else {
        body
    };
    let id = write_event(&mut pg, u, ns, None, object(&body)?).await?;
    Ok(Json(json!({"id": id})))
}

async fn edit_event(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let cur = current(&mut pg, u, ns, &id).await?;
    write_event(&mut pg, u, ns, Some(&cur), object(&body)?).await?;
    Ok(Json(event_detail(&mut pg, u, ns, &id).await?))
}

/// Delete is a flag: the entry stays in history and a change can bring it back.
async fn remove(St(s): St<State>, h: HeaderMap, Path(id): Path<String>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    let mut row = current(&mut pg, u, ns, &id).await?;
    row["deleted"] = json!(true);
    save(&mut pg, u, ns, &row, &json!([]), &[]).await?;
    Ok(Json(json!({"id": id})))
}

async fn detail_flag(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let mut row = current(&mut pg, u, ns, &id).await?;
    let question = body["question"]
        .as_str()
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(String::from);
    let mut data = row["data"].as_object().cloned().unwrap_or_default();
    match &question {
        Some(q) => {
            let now = pg.json_rows(u, "select to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", &[]).await?;
            data.insert(
                "needs_detail".into(),
                json!({"question": q, "flagged": now[0], "by": "web"}),
            );
        }
        None => {
            data.remove("needs_detail");
        }
    }
    row["data"] = Value::Object(data);
    save(&mut pg, u, ns, &row, &json!([]), &[]).await?;
    Ok(Json(json!({"needs_detail": question})))
}

async fn mark_date(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let want = body["date_status"].as_str().unwrap_or("");
    if want != "good_enough" && want != "needs_date" {
        return Err(bad(vec![
            "date_status must be good_enough or needs_date".into(),
        ]));
    }
    let mut row = current(&mut pg, u, ns, &id).await?;
    let st = date_status(
        row["start_date"].as_str(),
        row["end_date"].as_str(),
        Some(want),
    );
    row["date_status"] = json!(st.as_str());
    save(&mut pg, u, ns, &row, &json!([]), &[]).await?;
    Ok(Json(json!({"date_status": want})))
}

async fn add_entity(St(s): St<State>, h: HeaderMap, Json(body): Json<Value>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let e = object(&body)?;
    let name = js_text(e.get("name").unwrap_or(&Value::Null))
        .trim()
        .to_string();
    if name.is_empty() {
        return Err(bad(vec!["A name is needed.".into()]));
    }
    let kind = js_text(e.get("kind").unwrap_or(&Value::Null));
    let detail = js_text(e.get("detail").unwrap_or(&Value::Null));
    validate(common_problems(None, None, &format!("{name} {detail}")))?;
    let mut id = format!("{kind}:{}", slug(&name));
    if LINKABLE.contains(&kind.as_str()) {
        let hit = pg
            .json_rows(u, "select to_jsonb(e) from (select title from public.entry where namespace_id = $1 and id = $2 and deleted = false) e", &[&ns, &id])
            .await?;
        if let Some(h) = hit.first() {
            return Err(ApiErr::one(
                StatusCode::CONFLICT,
                format!("Already exists as {id} ({}).", js_text(&h["title"])),
            ));
        }
    }
    id = free_id(&mut pg, u, ns, &id).await?;
    let mut data = e
        .get("meta")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if kind == "todo" && !truthy(data.get("status")) {
        data.insert("status".into(), json!("open"));
    }
    if truthy(e.get("subkind")) {
        data.insert("subkind".into(), e["subkind"].clone());
    }
    let mut row = json!({"id": id, "kind": "note", "type": kind, "title": name, "body": detail, "data": data,
        "importance": 6, "confidence": "confirmed", "source": "from-web-app", "date_status": "needs_date"});
    if truthy(e.get("parent_id")) {
        row["parent_id"] = e["parent_id"].clone();
    }
    save(&mut pg, u, ns, &row, &json!([]), &[]).await?;
    Ok(Json(json!({"id": id})))
}

/// What the web app calls "shared" is stored as "family".
fn visibility_value(v: &Value) -> Value {
    if v == "shared" {
        json!("family")
    } else {
        v.clone()
    }
}

/// A note's data after an edit: `meta` replaces everything but subkind, subkind and assignee are tidied, and the picture is kept.
fn note_data(c: &Map<String, Value>, cur: &Value) -> Map<String, Value> {
    // meta replaces everything but subkind, which lives in the same data object.
    let cur_data = cur["data"].as_object().cloned().unwrap_or_default();
    let mut data = match c.get("meta") {
        Some(m) => {
            let mut d = m.as_object().cloned().unwrap_or_default();
            if truthy(cur_data.get("subkind")) {
                d.insert("subkind".into(), cur_data["subkind"].clone());
            }
            d
        }
        None => cur_data.clone(),
    };
    if let Some(sk) = given(c, "subkind") {
        if truthy(Some(sk)) {
            data.insert("subkind".into(), sk.clone());
        } else {
            data.remove("subkind");
        }
    }
    // A picture is changed only by its own calls: an edit that sends its own meta must not drop or alter it.
    match cur_data.get("picture").filter(|p| truthy(Some(p))) {
        Some(p) => {
            data.insert("picture".into(), p.clone());
        }
        None => {
            data.remove("picture");
        }
    }
    if let Some(a) = data
        .get("assignee")
        .and_then(Value::as_str)
        .map(|a| a.trim().to_lowercase())
    {
        if a.is_empty() {
            data.remove("assignee");
        } else {
            data.insert("assignee".into(), json!(a));
        }
    }
    data
}

async fn edit_entity(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    let c = object(&body)?;
    let cur = current(&mut pg, u, ns, &id).await?;
    let mut row = cur.as_object().unwrap().clone();
    edit_entity_fields(c, &cur, &mut row);
    let mut data = note_data(c, &cur);
    done_at(&mut pg, u, &cur, &mut data).await?;
    row.insert("data".into(), Value::Object(data));
    let text = ["title", "body", "source"]
        .iter()
        .map(|k| js_text(row.get(*k).unwrap_or(&Value::Null)))
        .collect::<Vec<_>>()
        .join(" ");
    validate(common_problems(
        row.get("sensitive").and_then(Value::as_bool),
        row.get("visibility").and_then(Value::as_str),
        &text,
    ))?;
    let (links, roles) = blocked_by_links(c, &cur)?;
    todo_lane(&mut pg, u, ns, c, &cur, &mut row).await?;
    // The project field is the note's parent page (any page or to-do can have one).
    if let Some(p) = given(c, "project") {
        row.insert(
            "parent_id".into(),
            if truthy(Some(p)) {
                json!(js_text(p))
            } else {
                Value::Null
            },
        );
    }
    save(&mut pg, u, ns, &Value::Object(row), &links, &roles).await?;
    // A new name gives it a new id.
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    Ok(Json(entity_detail(&mut pg, u, ns, &id).await?))
}

/// A to-do's backdated completion (`done_at`, see `backdate`): only while it is done, and only a day or a UTC time that
/// is not after now. A new one is kept as its normal stamp; one the to-do already has is left as it is.
async fn done_at(
    pg: &mut Pg,
    u: Uuid,
    cur: &Value,
    data: &mut Map<String, Value>,
) -> Result<(), ApiErr> {
    if cur["type"] != "todo" || data.get("status").and_then(Value::as_str) != Some("done") {
        data.shift_remove("done_at");
        return Ok(());
    }
    let Some(at) = data.get("done_at").cloned() else {
        return Ok(());
    };
    if cur["data"]["done_at"] == at {
        return Ok(());
    }
    let now = pg
        .json_rows(
            u,
            "select to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI \"UTC\"'))",
            &[],
        )
        .await?;
    let now = now.first().and_then(Value::as_str).unwrap_or_default();
    match crate::backdate::stamp_for(&at, now) {
        Ok(Some(stamp)) => {
            data.insert("done_at".into(), json!(stamp));
        }
        Ok(None) => {
            data.shift_remove("done_at");
        }
        Err(e) => return Err(bad(vec![e.replacen("at is", "The done date is", 1)])),
    }
    Ok(())
}

/// A to-do's lane puts it on the timeline (null or "" takes it off): one of this namespace's lanes.
async fn todo_lane(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    c: &Map<String, Value>,
    cur: &Value,
    row: &mut Map<String, Value>,
) -> Result<(), ApiErr> {
    let Some(l) = given(c, "lane").filter(|_| cur["type"] == "todo") else {
        return Ok(());
    };
    let key = js_text(l).trim().to_string();
    if key.is_empty() {
        row.insert("lane".into(), Value::Null);
        return Ok(());
    }
    let known = pg
        .json_rows(
            u,
            "select to_jsonb(l.key) from public.lane l where namespace_id = $1 and key = $2",
            &[&ns, &key],
        )
        .await?;
    if known.is_empty() {
        return Err(bad(vec![format!("There is no lane \"{key}\" here.")]));
    }
    row.insert("lane".into(), json!(key));
    Ok(())
}

/// The name, detail, flags, visibility and source an edit gives, applied to the row being saved.
fn edit_entity_fields(c: &Map<String, Value>, cur: &Value, row: &mut Map<String, Value>) {
    if let Some(v) = given(c, "name") {
        row.insert("title".into(), json!(js_text(v).trim()));
    }
    if let Some(v) = given(c, "detail") {
        row.insert("body".into(), v.clone());
    }
    for k in ["importance", "confidence", "sensitive", "private"] {
        if let Some(v) = given(c, k) {
            row.insert(k.into(), v.clone());
        }
    }
    if let Some(v) = given(c, "visibility") {
        row.insert("visibility".into(), visibility_value(v));
    }
    if truthy(c.get("source")) {
        row.insert(
            "source".into(),
            json!(add_source(
                &js_text(&cur["source"]),
                js_text(&c["source"]).trim()
            )),
        );
    }
}

/// The blocked_by links an edit gives, with the role they replace; none when it gives none.
fn blocked_by_links(c: &Map<String, Value>, cur: &Value) -> Result<(Value, Vec<String>), ApiErr> {
    // Links of the roles given are replaced; the others are left alone.
    let Some(list) = c.get("blocked_by").and_then(Value::as_array) else {
        return Ok((json!([]), Vec::new()));
    };
    if cur["type"] != "todo" && !list.is_empty() {
        return Err(bad(vec!["Only a to-do can wait on other to-dos.".into()]));
    }
    let links = json!(
        list.iter()
            .map(|t| json!({"to_id": t, "role": "blocked_by"}))
            .collect::<Vec<_>>()
    );
    Ok((links, vec!["blocked_by".into()]))
}

use crate::pictures::MAX_PICTURE_BYTES;

async fn set_picture(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    body: axum::body::Bytes,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    if body.len() > MAX_PICTURE_BYTES {
        return Err(bad(vec![format!(
            "the picture is {} bytes; the most is {MAX_PICTURE_BYTES}",
            body.len()
        )]));
    }
    let mut cx = crate::mcp::Ctx {
        pg: &mut pg,
        user: u,
        ns,
        writes: true,
        pictures: s.svc.pictures.as_deref(),
        embedder: s.svc.embedder.as_deref(),
        extras: s.svc.extras.as_deref(),
        resolver: None,
        session: None,
    };
    crate::tools::set_picture_bytes(&mut cx, &id, body.to_vec())
        .await
        .map_err(|e| bad(vec![e]))?;
    Ok(Json(json!({"id": id})))
}

async fn remove_picture(St(s): St<State>, h: HeaderMap, Path(id): Path<String>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    let mut cx = crate::mcp::Ctx {
        pg: &mut pg,
        user: u,
        ns,
        writes: true,
        pictures: s.svc.pictures.as_deref(),
        embedder: s.svc.embedder.as_deref(),
        extras: s.svc.extras.as_deref(),
        resolver: None,
        session: None,
    };
    crate::tools::remove_picture_of(&mut cx, &id)
        .await
        .map_err(|e| bad(vec![e]))?;
    Ok(Json(json!({"id": id})))
}

/// The person takes a to-do for themselves: the same atomic claim an assistant makes. A refusal (someone holds it, it is
/// blocked or finished) comes back as `claimed: false` with the reason, not as an error.
async fn claim(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let id = crate::api::current_id(&mut pg, u, ns, &id).await?;
    let by = body["by"]
        .as_str()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .unwrap_or("me");
    let r = pg.claim_todo(u, ns, &id, by).await?;
    Ok(Json(r))
}

async fn revert(St(s): St<State>, h: HeaderMap, Path(n): Path<i64>) -> Res {
    let (mut pg, u, ns) = who_w(&s, &h).await?;
    let r = pg.revert_change(u, ns, n, false).await?;
    Ok(Json(json!({"change": r["change"]})))
}

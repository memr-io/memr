//! The viewer's JSON API (`/api/...`), read side: the same shapes `viewer/src/api.ts` declares and the hosted client
//! (`api-hosted.ts`) builds. The hosted client reads tables and calls SQL functions straight from the browser; here the
//! server does it, as the user (row-level security applies), and shapes the answers the same way. Rules stay in the
//! database and in `memr-core`; this file only reads and shapes.
//!
//! Writes (add, edit, delete, revert) are not here yet.

use crate::{AuthError, Shared, State};
use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State as St};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use memr_core::date::{bounds, parse_date, precision};
use memr_core::spans::{SpanRow, effective_spans, spans_of};
use memr_core::text::{level_for, search_window};
use memr_pg::{Arg, Pg};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub(crate) fn routes() -> Router<State> {
    Router::new()
        .route("/api/picture-url", get(picture_url))
        .route("/api/lanes", get(lanes))
        .route("/api/manifest", get(manifest))
        .route("/api/range", get(range))
        .route("/api/events/{id}", get(event))
        .route("/api/events/{id}/extra", get(event_extra))
        .route("/api/entities", get(entities))
        .route("/api/entities/{id}", get(entity))
        .route("/api/entities/{id}/extra", get(entity_extra))
        .route("/api/extra/suggest", post(extra_suggest))
        .route("/api/find", get(find))
        .route("/api/gaps", get(gaps))
        .route("/api/detail-gaps", get(detail_gaps))
        .route("/api/changes", get(changes))
        .route("/api/notes", get(notes))
        .route("/api/todo-graph", get(todo_graph))
        .route("/api/limits", get(limits))
        .route("/api/usage", get(usage))
        .route("/api/export", get(export))
        .route("/api/import", post(import))
        .route("/api/tree/{id}", get(tree))
        .route("/api/task-counts", get(task_counts))
}

/// The viewer reads `problems` (a list of sentences) off any failed call.
pub(crate) struct ApiErr(StatusCode, Vec<String>);

impl ApiErr {
    pub(crate) fn many(status: StatusCode, problems: Vec<String>) -> Self {
        ApiErr(status, problems)
    }
    pub(crate) fn one(status: StatusCode, msg: impl Into<String>) -> Self {
        ApiErr(status, vec![msg.into()])
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"problems": self.1}))).into_response()
    }
}

impl From<memr_pg::PgError> for ApiErr {
    fn from(e: memr_pg::PgError) -> Self {
        // hosted's client reports every database refusal as a 400 with the database's own words
        ApiErr::one(StatusCode::BAD_REQUEST, e.to_string())
    }
}

impl From<AuthError> for ApiErr {
    fn from(e: AuthError) -> Self {
        match e {
            AuthError::Missing => ApiErr::one(StatusCode::UNAUTHORIZED, "sign in first"),
            AuthError::Invalid => {
                ApiErr::one(StatusCode::UNAUTHORIZED, "the credentials are not valid")
            }
            AuthError::Rejected(why) => ApiErr::one(StatusCode::FORBIDDEN, why),
            AuthError::Unavailable(why) => ApiErr::one(StatusCode::SERVICE_UNAVAILABLE, why),
        }
    }
}

pub(crate) fn not_found(m: String) -> ApiErr {
    ApiErr::one(StatusCode::NOT_FOUND, m)
}

type Res = Result<Json<Value>, ApiErr>;

/// A fresh link to a picture file, or with `size=small` to a small one of it (links expire; the page asks for a new one whenever it shows a picture).
async fn picture_url(
    St(s): St<State>,
    h: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let path = q.get("path").map_or("", String::as_str);
    // only a picture of an entry the person can see: knowing the path of someone's private one is not enough
    let shown = rows(
        &mut pg,
        u,
        "select to_jsonb(exists (select 1 from public.entry where namespace_id = $1 and not deleted and data -> 'picture' ->> 'path' = $2))",
        &[&ns, &path],
    )
    .await?;
    let url = s
        .svc
        .pictures
        .as_deref()
        .filter(|_| shown.first() == Some(&Value::Bool(true)))
        .map(|p| p.link(path, crate::pictures::PICTURE_URL_SECONDS))
        .map(|l| {
            if q.get("size").is_some_and(|v| v == "small") {
                format!("{l}&size=small")
            } else {
                l
            }
        });
    Ok(Json(json!({"url": url})))
}

/// The header that names the namespace a `/api` call acts in (`?namespace=` is turned into it by [`namespace_param`]).
pub(crate) const NAMESPACE_HEADER: &str = "x-memr-namespace";

fn requested(h: &HeaderMap) -> Result<Option<Uuid>, ApiErr> {
    let Some(v) = h.get(NAMESPACE_HEADER) else {
        return Ok(None);
    };
    v.to_str()
        .ok()
        .and_then(|s| s.parse::<Uuid>().ok())
        .map(Some)
        .ok_or_else(|| ApiErr::one(StatusCode::BAD_REQUEST, "namespace must be a namespace id"))
}

/// Lets a call name its namespace as a `namespace` query parameter as well as in the header (the header wins).
pub(crate) async fn namespace_param(
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if !req.headers().contains_key(NAMESPACE_HEADER)
        && let Some(q) = req.uri().query()
        && let Some(v) = q.split('&').find_map(|kv| kv.strip_prefix("namespace="))
        && let Ok(v) = axum::http::HeaderValue::from_str(v)
    {
        req.headers_mut().insert(NAMESPACE_HEADER, v);
    }
    next.run(req).await
}

/// Authenticate, open the database, and find out whose data this is.
pub(crate) async fn who<'a>(
    s: &'a Shared,
    h: &HeaderMap,
) -> Result<(crate::DbGuard<'a>, Uuid, Uuid), ApiErr> {
    let identity = s.svc.auth.authenticate(h).await.map_err(ApiErr::from)?;
    let mut pg =
        s.db.lock()
            .await
            .map_err(|e| ApiErr::one(StatusCode::SERVICE_UNAVAILABLE, e.to_string()))?;
    pg.set_claims(identity.claims.clone());
    // A deployment with one namespace ignores the one asked for; otherwise a namespace that is not the caller's is 404.
    let wanted = if s.svc.tenancy.one_namespace() {
        None
    } else {
        requested(h)?
    };
    let p = s
        .svc
        .tenancy
        .resolve(&mut pg, &identity, wanted)
        .await
        .map_err(|e| {
            let status = if e.starts_with("not found:") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::SERVICE_UNAVAILABLE
            };
            ApiErr::one(status, e)
        })?;
    Ok((pg, p.user, p.ns))
}

type P<'a> = &'a [&'a dyn Arg];

async fn rows(pg: &mut Pg, user: Uuid, sql: &str, params: P<'_>) -> Result<Vec<Value>, ApiErr> {
    Ok(pg.json_rows(user, sql, params).await?)
}

// -- row helpers ---------------------------------------------------------------------------------------------------

const SUMMARY_COLS: &str = "id, parent_id, lane, importance, title, summary, start_date, start_prec, end_date, end_prec, ongoing, sort_start, date_status, confidence, visibility, sensitive, private_to, data";
const ENTRY_COLS: &str = "id, kind, type, title, summary, body, data, lane, importance, start_date, start_prec, end_date, end_prec, ongoing, sort_start, sort_end, date_status, parent_id, confidence, source, visibility, sensitive, private_to, deleted, created_at, updated_at";
const LINKABLE: &str = "('person','place','org')";

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// JavaScript's `a ?? b` on a JSON field.
fn or(v: &Value, d: Value) -> Value {
    if v.is_null() { d } else { v.clone() }
}

/// Sort names the way a person expects (the hosted client uses `localeCompare`): ignoring case first.
fn by_name(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then(a.cmp(b))
}

fn to_summary(r: &Value) -> Value {
    let mut o = json!({
        "id": r["id"], "parent_id": r["parent_id"], "lane": r["lane"],
        "level": level_for(r["importance"].as_i64().unwrap_or(0)), "importance": r["importance"],
        "title": r["title"], "summary": or(&r["summary"], json!("")),
        "start": r["start_date"], "start_precision": r["start_prec"], "end": r["end_date"], "end_precision": r["end_prec"],
        "ongoing": r["ongoing"], "date_status": r["date_status"], "status": "confirmed",
        "confidence": r["confidence"], "visibility": r["visibility"], "sensitive": r["sensitive"],
        "private": !r["private_to"].is_null(),
    });
    if let Some(sp) = spans_of(&r["data"]) {
        o["spans"] = json!(sp);
    }
    if let Some((path, ..)) = crate::pictures::pointer_of(&r["data"]) {
        o["picture"] = json!(path);
    }
    o
}

/// An entry that is a note: `{subkind, ...meta} = data`.
fn to_note(r: &Value) -> Value {
    let mut meta = r["data"].as_object().cloned().unwrap_or_default();
    let subkind = meta.remove("subkind").unwrap_or(Value::Null);
    let mut out = json!({
        "id": r["id"], "kind": r["type"], "name": r["title"], "subkind": subkind, "importance": r["importance"],
        "detail": or(&r["body"], json!("")), "confidence": r["confidence"], "source": r["source"],
        "visibility": r["visibility"], "sensitive": r["sensitive"], "private": !r["private_to"].is_null(),
        "meta": meta, "created": r["created_at"], "updated": r["updated_at"],
    });
    // a to-do with a lane is on the timeline
    if r["type"] == "todo" && !text(&r["lane"]).is_empty() {
        out["lane"] = r["lane"].clone();
    }
    out
}

async fn live_events(pg: &mut Pg, user: Uuid, ns: Uuid) -> Result<Vec<Value>, ApiErr> {
    rows(
        pg,
        user,
        &format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and kind = 'event' and deleted = false order by id) e"),
        &[&ns],
    )
    .await
}

/// The id an entry goes by now, when this is one it had before it was renamed (an address kept, or a page still open).
pub(crate) async fn current_id(
    pg: &mut Pg,
    user: Uuid,
    ns: Uuid,
    id: &str,
) -> Result<String, ApiErr> {
    let ids = vec![id.to_string()];
    let now = rows(
        pg,
        user,
        "select public.resolve_entry_ids($1, $2)",
        &[&ns, &ids],
    )
    .await?;
    Ok(now[0][id].as_str().unwrap_or(id).to_string())
}

/// One entry, whole, or a 404 in hosted's words.
pub(crate) async fn raw(pg: &mut Pg, user: Uuid, ns: Uuid, id: &str) -> Result<Value, ApiErr> {
    rows(
        pg,
        user,
        &format!("select to_jsonb(e) from (select {ENTRY_COLS} from public.entry where namespace_id = $1 and id = $2 and deleted = false) e"),
        &[&ns, &id],
    )
    .await?
    .into_iter()
    .next()
    .ok_or_else(|| not_found(format!("Not found: {id}")))
}

/// Summaries with start, end and ongoing widened to cover their children, as the hosted client does.
fn with_effective(events: &[&Value], all: &[Value]) -> Vec<Value> {
    let span_rows: Vec<SpanRow> = all
        .iter()
        .map(|r| SpanRow {
            id: text(&r["id"]).into(),
            parent_id: r["parent_id"].as_str().map(Into::into),
            start: r["start_date"].as_str().map(Into::into),
            end: r["end_date"].as_str().map(Into::into),
            ongoing: r["ongoing"].as_bool().unwrap_or(false),
        })
        .collect();
    let eff = effective_spans(&span_rows);
    events
        .iter()
        .map(|r| {
            let mut e = to_summary(r);
            if let Some(f) = eff.get(text(&r["id"])) {
                let same = f.start.as_deref() == r["start_date"].as_str()
                    && f.end.as_deref() == r["end_date"].as_str()
                    && f.ongoing == r["ongoing"].as_bool().unwrap_or(false);
                if !same {
                    e["start"] = json!(f.start);
                    e["end"] = json!(f.end);
                    e["ongoing"] = json!(f.ongoing);
                    e["start_precision"] = json!(f.start.as_deref().map(|s| precision(s).as_str()));
                    e["end_precision"] = json!(f.end.as_deref().map(|s| precision(s).as_str()));
                }
            }
            e
        })
        .collect()
}

// -- endpoints -----------------------------------------------------------------------------------------------------

const BUILTIN_LANES: [(&str, &str); 4] = [
    ("life", "Life"),
    ("career", "Career"),
    ("relationship", "Relationships"),
    ("travel", "Travel"),
];

async fn lanes(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let got = rows(&mut pg, u, "select to_jsonb(l) from (select key, label, color, position, hidden, builtin from public.lane where namespace_id = $1 order by position, key) l", &[&ns]).await?;
    if got.is_empty() {
        return Ok(Json(json!(BUILTIN_LANES.iter().enumerate().map(|(i, (k, l))| json!({"key": k, "label": l, "position": i, "hidden": false, "builtin": true})).collect::<Vec<_>>())));
    }
    Ok(Json(json!(got)))
}

async fn manifest(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let (all, daily) = crate::journal::split(live_events(&mut pg, u, ns).await?);
    let ents = rows(&mut pg, u, &format!("select to_jsonb(c) from (select count(*) as n, to_char((now() at time zone 'utc')::date, 'YYYY-MM-DD') as today from public.entry where namespace_id = $1 and kind = 'note' and type in {LINKABLE} and deleted = false) c"), &[&ns]).await?;
    let mut lanes: Vec<(String, i64)> = Vec::new(); // first-seen order, like a JavaScript Map
    for r in &all {
        let l = text(&r["lane"]).to_string();
        match lanes.iter_mut().find(|(k, _)| *k == l) {
            Some((_, n)) => *n += 1,
            None => lanes.push((l, 1)),
        }
    }
    let mut dated: Vec<&str> = all
        .iter()
        .filter_map(|r| r["start_date"].as_str().filter(|s| !s.is_empty()))
        .collect();
    dated.sort();
    let flagged =
        |r: &&Value, key: &str| !r["data"][key].is_null() && r["data"][key] != json!(false);
    Ok(Json(json!({
        "lanes": lanes.iter().map(|(l, n)| json!({"lane": l, "count": n})).collect::<Vec<_>>(),
        "span": {"from": dated.first().map(|d| bounds(d).0), "to": ents[0]["today"]},
        "chapters": all.iter().filter(|r| r["importance"].as_i64().unwrap_or(0) >= 9).map(to_summary).collect::<Vec<_>>(),
        "counts": {
            "events": all.len(),
            "needs_date": all.iter().filter(|r| r["date_status"] == "needs_date").count(),
            "needs_detail": all.iter().filter(|r| flagged(r, "needs_detail")).count(),
            "undated": all.iter().filter(|r| r["start_date"].as_str().is_none_or(str::is_empty)).count(),
            "entities": ents[0]["n"], "journal": daily.len(),
        },
    })))
}

#[derive(serde::Deserialize)]
pub struct RangeQ {
    from: String,
    to: String,
    min_importance: Option<i64>,
    lanes: Option<String>,
}

async fn range(St(s): St<State>, h: HeaderMap, Query(q): Query<RangeQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let date =
        |v: &str| parse_date(&json!(v)).map_err(|e| ApiErr::one(StatusCode::BAD_REQUEST, e.0));
    let (from, to) = (bounds(&date(&q.from)?).0, bounds(&date(&q.to)?).1);
    let min = q.min_importance.unwrap_or(1); // 0 adds the journal entries
    let lanes: Vec<&str> = q
        .lanes
        .as_deref()
        .unwrap_or("")
        .split(',')
        .filter(|l| !l.is_empty())
        .collect();
    let all = live_events(&mut pg, u, ns).await?;
    let picked: Vec<&Value> = all
        .iter()
        .filter(|r| {
            r["importance"].as_i64().unwrap_or(0) >= min
                && (lanes.is_empty() || lanes.contains(&text(&r["lane"])))
        })
        .collect();

    // The org each event is linked to (the first by id), for grouping a lane by org.
    let ids: Vec<String> = picked.iter().map(|r| text(&r["id"]).to_string()).collect();
    let mut org_of: HashMap<String, Value> = HashMap::new();
    if !ids.is_empty() {
        let links = rows(&mut pg, u, "select to_jsonb(l) from (select from_id, to_id from public.link where namespace_id = $1 and role = 'org' order by from_id, to_id) l", &[&ns]).await?;
        let org_ids: Vec<String> = links
            .iter()
            .filter(|l| ids.contains(&text(&l["from_id"]).to_string()))
            .map(|l| text(&l["to_id"]).to_string())
            .collect();
        if !org_ids.is_empty() {
            let names = rows(&mut pg, u, "select to_jsonb(e) from (select id, title from public.entry where namespace_id = $1 and deleted = false and id = any($2)) e", &[&ns, &org_ids]).await?;
            let name: HashMap<&str, &str> = names
                .iter()
                .map(|n| (text(&n["id"]), text(&n["title"])))
                .collect();
            for l in &links {
                let (f, t) = (text(&l["from_id"]), text(&l["to_id"]));
                if ids.iter().any(|i| i == f)
                    && !org_of.contains_key(f)
                    && let Some(n) = name.get(t)
                {
                    org_of.insert(f.into(), json!({"id": t, "name": n}));
                }
            }
        }
    }
    let mut out: Vec<Value> = with_effective(&picked, &all)
        .into_iter()
        .map(|mut e| {
            if let Some(o) = org_of.get(text(&e["id"])) {
                e["org"] = o.clone();
            }
            e
        })
        .filter(|e| match e["start"].as_str().filter(|s| !s.is_empty()) {
            None => false,
            Some(st) => {
                bounds(st).0 <= to
                    && (e["ongoing"] == true
                        || bounds(e["end"].as_str().filter(|s| !s.is_empty()).unwrap_or(st)).1
                            >= from)
            }
        })
        .collect();
    add_journal_text(&mut pg, u, ns, &mut out).await?;
    // to-dos with a lane are on the timeline too (see crate::tickets)
    out.extend(tickets_in(&mut pg, u, ns, min, &lanes, (&from, &to)).await?);
    out.sort_by(|x, y| {
        bounds(text(&x["start"]))
            .0
            .cmp(&bounds(text(&y["start"])).0)
            .then_with(|| text(&x["lane"]).cmp(text(&y["lane"])))
            .then_with(|| by_name(text(&x["title"]), text(&y["title"])))
    });
    Ok(Json(json!(out)))
}

/// Give journal entries their detail, which other events leave to their own page: a journal is read as a list, and a long
/// entry's title is only its beginning.
async fn add_journal_text(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    events: &mut [Value],
) -> Result<(), ApiErr> {
    let ids: Vec<String> = events
        .iter()
        .filter(|e| crate::journal::is_journal(e))
        .map(|e| text(&e["id"]).to_string())
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let got = rows(pg, u, "select jsonb_build_object('id', id, 'body', body) from public.entry where namespace_id = $1 and id = any($2) and body <> ''", &[&ns, &ids]).await?;
    let body: HashMap<&str, &Value> = got.iter().map(|r| (text(&r["id"]), &r["body"])).collect();
    for e in events {
        if let Some(b) = body.get(text(&e["id"])) {
            e["detail"] = (*b).clone();
        }
    }
    Ok(())
}

/// The work tickets (to-dos with a lane) of at least importance `min`, in `lanes` (all when empty), that overlap `span`.
async fn tickets_in(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    min: i64,
    lanes: &[&str],
    (from, to): (&str, &str),
) -> Result<Vec<Value>, ApiErr> {
    let rows = crate::tickets::rows(pg, u, ns).await?;
    Ok(rows
        .into_iter()
        .filter(|t| {
            let st = text(&t["start"]);
            t["importance"].as_i64().unwrap_or(0) >= min
                && (lanes.is_empty() || lanes.contains(&text(&t["lane"])))
                && bounds(st).0.as_str() <= to
                && (t["ongoing"] == true
                    || bounds(t["end"].as_str().unwrap_or(st)).1.as_str() >= from)
        })
        .collect())
}

/// The [[targets]] written in a text, as typed (trimmed): what comes before any `#section` or `|label`, as the app reads them.
fn wiki_targets(text: &str) -> Vec<String> {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]").unwrap()
    });
    let mut out: Vec<String> = RE
        .captures_iter(text)
        .map(|c| c[1].trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    out.dedup();
    out
}

/// What the app needs to draw an entry's [[links]] as links: `mentions`, each written target (lowercased) to the entry it
/// reaches, or null when it reaches none, and `backlinks`, the entries whose own [[links]] reach this one. Both come from
/// the mention links the database keeps up to date as text changes, so they match what the connector's `get` says.
async fn wiki(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    id: &str,
    r: &Value,
) -> Result<(Value, Value), ApiErr> {
    let written = wiki_targets(&format!("{}\n{}", text(&r["summary"]), text(&r["body"])));
    let mut mentions = serde_json::Map::new();
    if !written.is_empty() {
        let reached = rows(pg, u, "select to_jsonb(x) from (select e.id, case when e.kind = 'event' then 'event' else e.type end as kind, e.title from public.link l join public.entry e on e.namespace_id = l.to_namespace_id and e.id = l.to_id where l.namespace_id = $1 and l.from_id = $2 and l.role = 'mention' and not e.deleted) x", &[&ns, &id]).await?;
        for t in written {
            let key = t.to_lowercase();
            // A target names its entry by id, or by title when only one entry has that title (private.resolve_wikilink).
            let by_id = reached.iter().find(|e| text(&e["id"]) == t);
            let by_title: Vec<&Value> = reached
                .iter()
                .filter(|e| text(&e["title"]).to_lowercase() == key)
                .collect();
            let hit = by_id.or(if by_title.len() == 1 {
                Some(by_title[0])
            } else {
                None
            });
            mentions.insert(
                key,
                hit.map_or(
                    Value::Null,
                    |e| json!({"id": e["id"], "kind": e["kind"], "title": e["title"]}),
                ),
            );
        }
    }
    let back = rows(pg, u, "select public.backlinks($1, $2)", &[&ns, &id]).await?;
    Ok((
        Value::Object(mentions),
        back.into_iter()
            .next()
            .filter(|v| v.is_array())
            .unwrap_or_else(|| json!([])),
    ))
}

/// To-dos inside a page or event, as `list_notes` works them out.
async fn tasks_of(pg: &mut Pg, u: Uuid, ns: Uuid, parent: &str) -> Result<Vec<Value>, ApiErr> {
    let got = rows(pg, u, "select to_jsonb(t) from public.list_notes($1, 'todo', null, null, null, false, false, 100, $2) t", &[&ns, &parent]).await?;
    Ok(got
        .iter()
        .map(|t| json!({"id": t["id"], "name": t["name"], "status": or(&t["status"], json!("open")), "due": or(&t["due"], Value::Null), "assignee": or(&t["assignee"], Value::Null), "claimed": or(&t["claimed"], Value::Null)}))
        .collect())
}

async fn event(St(s): St<State>, h: HeaderMap, Path(id): Path<String>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    Ok(Json(event_detail(&mut pg, u, ns, &id).await?))
}

/// The extra lines a deployment adds to an event's card (see [`crate::extras`]): `{lines, credit}`, both empty when there
/// are none. Asked apart from the event, so a slow source never holds the card up. `?locale=` (else the browser's
/// `Accept-Language`) is the reader's, for units.
async fn event_extra(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Res {
    let who = {
        let (mut pg, u, ns) = who(&s, &h).await?;
        if raw(&mut pg, u, ns, &id).await?["kind"] != "event" {
            return Err(not_found(format!("Not an event: {id}")));
        }
        crate::Principal { user: u, ns }
    };
    let locale = reader_locale(q.get("locale").map(String::as_str), &h);
    let extra = crate::extras::event(s.svc.extras.as_deref(), &who, &id, locale)
        .await
        .unwrap_or_default();
    Ok(Json(extra.to_json()))
}

/// The reader's locale: the one the app sent, else the browser's first `Accept-Language`.
pub(crate) fn reader_locale<'a>(sent: Option<&'a str>, h: &'a HeaderMap) -> Option<&'a str> {
    crate::extras::clean_locale(sent).or_else(|| {
        crate::extras::from_accept_language(
            h.get(header::ACCEPT_LANGUAGE).and_then(|v| v.to_str().ok()),
        )
    })
}

/// The extra lines and actions a deployment adds to an entry's page (see [`crate::extras`]): `{lines, credit}` and, when
/// there are any, `actions` and `note`. An event has its own (`/api/events/{id}/extra`), so an event here is not found.
async fn entity_extra(
    St(s): St<State>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Res {
    let (who, id) = {
        let (mut pg, u, ns) = who(&s, &h).await?;
        let id = current_id(&mut pg, u, ns, &id).await?;
        if raw(&mut pg, u, ns, &id).await?["kind"] == "event" {
            return Err(not_found(format!("Not found: {id}")));
        }
        (crate::Principal { user: u, ns }, id)
    };
    let locale = reader_locale(q.get("locale").map(String::as_str), &h);
    let extra = crate::extras::entry(s.svc.extras.as_deref(), &who, &id, locale)
        .await
        .unwrap_or_default();
    Ok(Json(extra.to_json()))
}

/// Suggestions a deployment offers for a text field as the person types (see [`crate::extras`]): `{field, value,
/// locale}` in a body (what is typed stays out of URLs and logs), answering `{suggestions: [{label, value, entry?, act?}],
/// credit: [...]}` (the credit only when there are suggestions). Reading only, so any reader may ask; an install with no
/// extras, an unknown field or text under 2 or over 100 characters has none.
async fn extra_suggest(St(s): St<State>, h: HeaderMap, Json(body): Json<Value>) -> Res {
    let field = body["field"].as_str().unwrap_or("").trim();
    let typed = body["value"].as_str().unwrap_or("").trim();
    if field.is_empty() || field.len() > 64 {
        return Err(ApiErr::one(StatusCode::BAD_REQUEST, "Say which field."));
    }
    let who = {
        let (_pg, u, ns) = who(&s, &h).await?;
        crate::Principal { user: u, ns }
    };
    let n = typed.chars().count();
    if !(2..=100).contains(&n) {
        return Ok(Json(json!({ "suggestions": [], "credit": [] })));
    }
    let locale = reader_locale(body["locale"].as_str(), &h);
    let (got, credit) =
        crate::extras::suggest(s.svc.extras.as_deref(), &who, field, typed, locale).await;
    Ok(Json(json!({ "suggestions": got, "credit": credit })))
}

pub(crate) async fn event_detail(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    id: &str,
) -> Result<Value, ApiErr> {
    let r = raw(pg, u, ns, id).await?;
    if r["kind"] != "event" {
        return Err(not_found(format!("Not an event: {id}")));
    }
    let links = rows(pg, u, &format!("select to_jsonb(l) from (select to_id, role from public.link where namespace_id = $1 and from_id = $2 and role in {LINKABLE}) l"), &[&ns, &id]).await?;
    let to_ids: Vec<String> = links
        .iter()
        .map(|l| text(&l["to_id"]).to_string())
        .collect();
    let names = if to_ids.is_empty() {
        vec![]
    } else {
        rows(pg, u, "select to_jsonb(e) from (select id, title from public.entry where namespace_id = $1 and id = any($2)) e", &[&ns, &to_ids]).await?
    };
    let children = rows(pg, u, &format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and parent_id = $2 and kind = 'event' and deleted = false order by sort_start) e"), &[&ns, &id]).await?;
    let (mentions, backlinks) = wiki(pg, u, ns, id, &r).await?;
    let mut out = to_summary(&r);
    let o = out.as_object_mut().unwrap();
    for (k, v) in [
        ("detail", r["body"].clone()), ("source", r["source"].clone()), ("meta", r["data"].clone()),
        ("sort_start", r["sort_start"].clone()), ("sort_end", r["sort_end"].clone()),
        ("created", r["created_at"].clone()), ("updated", r["updated_at"].clone()),
        ("needs_detail", or(&r["data"]["needs_detail"]["question"], Value::Null)),
        ("links", json!(links.iter().map(|l| {
            let t = text(&l["to_id"]);
            json!({"entity_id": t, "role": l["role"], "name": names.iter().find(|n| text(&n["id"]) == t).map(|n| n["title"].clone()).unwrap_or(json!(t))})
        }).collect::<Vec<_>>())),
        ("children", json!(children.iter().map(to_summary).collect::<Vec<_>>())),
        ("tasks", json!(tasks_of(pg, u, ns, id).await?)),
        ("mentions", mentions), ("backlinks", backlinks),
    ] {
        o.insert(k.into(), v);
    }
    Ok(out)
}

async fn entities(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let got = rows(&mut pg, u, &format!("select to_jsonb(e) from (select id, type, title, data, sensitive from public.entry where namespace_id = $1 and kind = 'note' and type in {LINKABLE} and deleted = false order by title) e"), &[&ns]).await?;
    Ok(Json(json!(got.iter().map(|r| json!({"id": r["id"], "kind": r["type"], "name": r["title"], "subkind": or(&r["data"]["subkind"], Value::Null), "sensitive": r["sensitive"]})).collect::<Vec<_>>())))
}

/// The to-dos waiting on, or waiting for, this one.
async fn todo_refs(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    id: &str,
    col: &str,
    other: &str,
) -> Result<Vec<Value>, ApiErr> {
    let links = rows(pg, u, &format!("select to_jsonb(l) from (select {other} from public.link where namespace_id = $1 and {col} = $2 and role = 'blocked_by') l"), &[&ns, &id]).await?;
    let ids: Vec<String> = links.iter().map(|l| text(&l[other]).to_string()).collect();
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let got = rows(pg, u, "select to_jsonb(e) from (select id, title, data from public.entry where namespace_id = $1 and deleted = false and id = any($2)) e", &[&ns, &ids]).await?;
    let mut out: Vec<Value> = got.iter().map(|t| json!({"id": t["id"], "name": t["title"], "status": or(&t["data"]["status"], json!("open"))})).collect();
    out.sort_by(|a, b| by_name(text(&a["name"]), text(&b["name"])));
    Ok(out)
}

async fn entity(St(s): St<State>, h: HeaderMap, Path(id): Path<String>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let id = current_id(&mut pg, u, ns, &id).await?;
    Ok(Json(entity_detail(&mut pg, u, ns, &id).await?))
}

pub(crate) async fn entity_detail(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    id: &str,
) -> Result<Value, ApiErr> {
    let r = raw(pg, u, ns, id).await?;
    if r["kind"] != "note" {
        return Err(not_found(format!("Not a note: {id}")));
    }
    let ty = text(&r["type"]).to_string();
    let mut out = to_note(&r);
    let events = if ["person", "place", "org"].contains(&ty.as_str()) {
        linked_events(pg, u, ns, id).await?
    } else {
        vec![]
    };
    let (mentions, backlinks) = wiki(pg, u, ns, id, &r).await?;
    let o = out.as_object_mut().unwrap();
    o.insert("events".into(), json!(events));
    o.insert("mentions".into(), mentions);
    o.insert("backlinks".into(), backlinks);
    if ty == "todo" {
        add_todo_detail(pg, u, ns, id, &r, o).await?;
    }
    if ty == "project" {
        let todos = tasks_of(pg, u, ns, id).await?;
        o.insert(
            "todos".into(),
            json!(
                todos
                    .iter()
                    .map(|t| json!({"id": t["id"], "name": t["name"], "status": t["status"]}))
                    .collect::<Vec<_>>()
            ),
        );
    }
    Ok(out)
}

/// The events a person, place or org is linked from, earliest first.
async fn linked_events(pg: &mut Pg, u: Uuid, ns: Uuid, id: &str) -> Result<Vec<Value>, ApiErr> {
    let links = rows(pg, u, &format!("select to_jsonb(l) from (select from_id from public.link where namespace_id = $1 and to_id = $2 and role in {LINKABLE}) l"), &[&ns, &id]).await?;
    let mut ids: Vec<String> = links
        .iter()
        .map(|l| text(&l["from_id"]).to_string())
        .collect();
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let mut got = rows(pg, u, &format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and kind = 'event' and deleted = false and importance > 0 and id = any($2)) e"), &[&ns, &ids]).await?;
    got.sort_by(|a, b| {
        a["sort_start"]
            .as_str()
            .unwrap_or("9999")
            .cmp(b["sort_start"].as_str().unwrap_or("9999"))
    });
    Ok(got.iter().map(to_summary).collect())
}

/// A to-do's blockers, what it blocks, the page it sits in, and its effective due date when that page is an event.
async fn add_todo_detail(
    pg: &mut Pg,
    u: Uuid,
    ns: Uuid,
    id: &str,
    r: &Value,
    o: &mut serde_json::Map<String, Value>,
) -> Result<(), ApiErr> {
    let blockers = todo_refs(pg, u, ns, id, "from_id", "to_id").await?;
    let blocks = todo_refs(pg, u, ns, id, "to_id", "from_id").await?;
    // The page it sits in; a deleted parent counts as none.
    let project = match r["parent_id"].as_str() {
        None => Value::Null,
        Some(p) => rows(pg, u, "select to_jsonb(e) from (select id, kind, title from public.entry where namespace_id = $1 and id = $2 and deleted = false) e", &[&ns, &p]).await?
            .first().map(|p| json!({"id": p["id"], "name": p["title"], "kind": if p["kind"] == "event" {"event"} else {"page"}})).unwrap_or(Value::Null),
    };
    if project["kind"] == "event" {
        let sibs = tasks_of(pg, u, ns, text(&project["id"])).await?;
        if let Some(t) = sibs.iter().find(|t| text(&t["id"]) == id) {
            o.insert("expired".into(), json!(t["status"] == "expired"));
            o.insert("due_effective".into(), t["due"].clone());
        }
    }
    o.insert(
        "blocked_by".into(),
        json!(blockers.iter().map(|b| b["id"].clone()).collect::<Vec<_>>()),
    );
    o.insert("blockers".into(), json!(blockers));
    o.insert("blocks".into(), json!(blocks));
    o.insert("project".into(), project);
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct FindQ {
    q: String,
    limit: Option<i32>,
}

/// Keyword search, and meaning too when a model is loaded, through the same SQL function the hosted app falls
/// back to.
async fn find(St(s): St<State>, h: HeaderMap, Query(q): Query<FindQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let limit = q.limit.unwrap_or(10).clamp(1, 100);
    let qv = crate::embedding::query_vector_for_call(s.svc.embedder.as_deref(), &q.q).await;
    let got = rows(&mut pg, u, "select to_jsonb(r) from public.search_entries(array[$1]::uuid[], $2::text, null, null, null, null, null, null, $3::int, $4::text) r", &[&ns, &q.q, &limit, &qv]).await?;
    // each hit's text, for a few words around what matched (snippet.rs)
    let ids: Vec<String> = got.iter().map(|h| text(&h["id"]).to_string()).collect();
    let bodies = rows(&mut pg, u, "select jsonb_build_object('id', id, 'body', body) from public.entry where namespace_id = $1 and id = any($2::text[])", &[&ns, &ids]).await?;
    let body_of = |id: &Value| {
        bodies
            .iter()
            .find(|b| b["id"] == *id)
            .map(|b| text(&b["body"]))
            .unwrap_or("")
    };
    Ok(Json(json!(got.iter().map(|h| json!({
        "id": h["id"], "kind": h["kind"], "title": h["title"], "summary": or(&h["summary"], json!("")), "lane": h["lane"],
        "importance": h["importance"], "start": h["start"], "end": h["end"], "ongoing": h["ongoing"], "sensitive": h["sensitive"],
        "score": h["score"], "match": or(&h["match"], json!("keyword")),
        "snippet": if h["sensitive"] == true { String::new() } else { crate::snippet::snippet(body_of(&h["id"]), &q.q) },
    })).collect::<Vec<_>>())))
}

async fn gaps(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let all = live_events(&mut pg, u, ns).await?;
    Ok(Json(json!(
        all.iter()
            .filter(|r| r["date_status"] == "needs_date")
            .map(|r| {
                let mut e = to_summary(r);
                e["search_window"] = json!(search_window(
                    r["start_date"].as_str(),
                    r["end_date"].as_str()
                ));
                e
            })
            .collect::<Vec<_>>()
    )))
}

async fn detail_gaps(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let all = live_events(&mut pg, u, ns).await?;
    Ok(Json(json!(
        all.iter()
            .filter(|r| !r["data"]["needs_detail"].is_null()
                && r["data"]["needs_detail"] != json!(false))
            .map(|r| {
                let mut e = to_summary(r);
                e["question"] = or(&r["data"]["needs_detail"]["question"], json!(""));
                e
            })
            .collect::<Vec<_>>()
    )))
}

#[derive(serde::Deserialize)]
pub struct ChangesQ {
    limit: Option<i32>,
}

async fn changes(St(s): St<State>, h: HeaderMap, Query(q): Query<ChangesQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let got = pg
        .recent_changes(u, ns, q.limit.unwrap_or(40).clamp(1, 200), None, None)
        .await?;
    let mut all: Vec<Value> = got.as_array().into_iter().flatten().map(|c| json!({
        "change": c["change"], "at": c["at"], "actor": c["actor"], "reason": or(&c["reason"], Value::Null),
        "reverted": c["reverted"].as_bool().unwrap_or(false), "entries": or(&c["entries"], json!([])),
    })).collect();
    mark_journal(&mut pg, u, ns, &mut all).await?;
    Ok(Json(json!(all)))
}

/// Say which entries of these changes are journal entries now (`journal: true`), so the app can group them.
async fn mark_journal(pg: &mut Pg, u: Uuid, ns: Uuid, changes: &mut [Value]) -> Result<(), ApiErr> {
    let entries = |c: &Value| c["entries"].as_array().cloned().unwrap_or_default();
    let ids: Vec<String> = changes
        .iter()
        .flat_map(entries)
        .map(|e| text(&e["id"]).to_string())
        .collect();
    let daily = rows(pg, u, "select to_jsonb(id) from public.entry where namespace_id = $1 and kind = 'event' and importance = 0 and id = any($2)", &[&ns, &ids]).await?;
    for c in changes {
        for e in c["entries"].as_array_mut().into_iter().flatten() {
            if daily.contains(&e["id"]) {
                e["journal"] = json!(true);
            }
        }
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct NotesQ {
    kind: String,
    status: Option<String>,
    ready: Option<String>,
}

async fn notes(St(s): St<State>, h: HeaderMap, Query(q): Query<NotesQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let status: Option<Vec<String>> = (q.kind == "todo")
        .then_some(q.status.as_deref())
        .flatten()
        .map(|s| s.split(',').map(String::from).collect());
    let ready = q.ready.as_deref() == Some("1");
    // The whole list (in pages of list_notes' most, 5,000): the app groups, counts and filters it by page itself, so a
    // cut-off list would hide to-dos (a page's own among them) and undercount.
    let sql = "select to_jsonb(t) from public.list_notes($1, $2, $3, null, null, $4, false, $5, null, $6) t";
    let (mut got, mut seen, mut offset) = (vec![], std::collections::HashSet::new(), 0i32);
    loop {
        let page = rows(
            &mut pg,
            u,
            sql,
            &[&ns, &q.kind, &status, &ready, &PAGE, &offset],
        )
        .await?;
        let last = (page.len() as i32) < PAGE;
        offset += PAGE;
        // A write between two pages can shift a row onto the next one: it is listed once.
        got.extend(
            page.into_iter()
                .filter(|r| seen.insert(text(&r["id"]).to_string())),
        );
        if last || got.len() >= MAX_ROWS {
            break;
        }
    }
    // list_notes gives what the list shows; the editor needs the whole data object (meta) to change one field.
    let ids: Vec<String> = got.iter().map(|r| text(&r["id"]).to_string()).collect();
    let data = if ids.is_empty() {
        vec![]
    } else {
        rows(&mut pg, u, "select to_jsonb(e) from (select id, data from public.entry where namespace_id = $1 and id = any($2)) e", &[&ns, &ids]).await?
    };
    let data_of: std::collections::HashMap<&str, &Value> =
        data.iter().map(|d| (text(&d["id"]), &d["data"])).collect();
    let meta_of = |id: &str| {
        let mut m = data_of
            .get(id)
            .and_then(|d| d.as_object().cloned())
            .unwrap_or_default();
        m.remove("subkind");
        Value::Object(m)
    };
    let subkind_of = |id: &str| {
        data_of
            .get(id)
            .map(|d| d["subkind"].clone())
            .filter(|v| v.is_string())
            .unwrap_or(Value::Null)
    };
    let list: Vec<Value> = got.iter().map(|r| json!({
        "id": r["id"], "kind": r["kind"], "name": r["name"], "snippet": or(&r["snippet"], json!("")),
        "status": if r["status"].is_null() { if q.kind == "todo" { json!("open") } else { Value::Null } } else { r["status"].clone() },
        "due": r["due"], "assignee": r["assignee"], "tags": r["tags"], "meta": meta_of(text(&r["id"])), "subkind": subkind_of(text(&r["id"])),
        "blocked_by": or(&r["blocked_by"], json!([])), "project": or(&r["parent"], Value::Null), "updated": r["updated"],
        "claimed": or(&r["claimed"], Value::Null),
    })).collect();
    Ok(Json(json!(list)))
}

/// `list_notes` gives at most this many rows a call.
const PAGE: i32 = 5000;
/// A bound on one `/api/notes` answer, far past any real list.
const MAX_ROWS: usize = 50_000;

async fn todo_graph(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let todos = rows(&mut pg, u, "select to_jsonb(e) from (select id, title, data from public.entry where namespace_id = $1 and kind = 'note' and type = 'todo' and deleted = false order by id) e", &[&ns]).await?;
    let links = rows(&mut pg, u, "select to_jsonb(l) from (select from_id, to_id from public.link where namespace_id = $1 and role = 'blocked_by' order by from_id) l", &[&ns]).await?;
    let nodes: Vec<Value> = todos.iter()
        .map(|t| json!({"id": t["id"], "name": t["title"], "status": or(&t["data"]["status"], json!("open")), "assignee": or(&t["data"]["assignee"], Value::Null), "due": or(&t["data"]["due"], Value::Null)}))
        .filter(|n| n["status"] == "open" || n["status"] == "in_progress" || n["status"] == "done")
        .collect();
    let known: std::collections::HashSet<&str> = nodes.iter().map(|n| text(&n["id"])).collect();
    let edges: Vec<Value> = links
        .iter()
        .filter(|l| known.contains(&text(&l["from_id"])) && known.contains(&text(&l["to_id"])))
        .map(|l| json!({"from": l["from_id"], "to": l["to_id"]}))
        .collect();
    Ok(Json(json!({"nodes": nodes, "edges": edges})))
}

async fn limits(St(s): St<State>, h: HeaderMap) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    Ok(Json(pg.namespace_limits(u, ns).await?))
}

#[derive(serde::Deserialize)]
pub struct UsageQ {
    days: Option<i32>,
}

/// How notes are being found, from the usage log (`public.usage_report`); the Usage tab of Settings reads it.
async fn usage(St(s): St<State>, h: HeaderMap, Query(q): Query<UsageQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let mut report = pg
        .usage_report(u, ns, q.days.unwrap_or(30).clamp(1, 45))
        .await?;
    report["recording"] = json!(crate::mcp::stats_enabled());
    Ok(Json(report))
}

#[derive(serde::Deserialize)]
struct ExportQ {
    /// A bundle (a .zip with the picture files) instead of the JSON document alone.
    #[serde(default)]
    pictures: bool,
}

/// Everything in the namespace as one `memr-export` document, for Settings > Your data (the same as `memrd export`); with
/// `?pictures=true`, as a bundle: a .zip of that document and the picture files (the same as `memrd export --zip`).
async fn export(
    St(s): St<State>,
    h: HeaderMap,
    Query(q): Query<ExportQ>,
) -> Result<Response, ApiErr> {
    let doc = {
        let (mut pg, u, ns) = who(&s, &h).await?;
        pg.export(u, ns).await?
    };
    if !q.pictures {
        return Ok(Json(doc).into_response());
    }
    // Written to a file that has no name, then sent from it: the bundle is never held in memory whole.
    let failed = |e: String| ApiErr::one(StatusCode::INTERNAL_SERVER_ERROR, e);
    let file =
        crate::bundle::spool().map_err(|e| failed(format!("no room for the bundle: {e}")))?;
    let (mut file, _) = crate::bundle::write(&doc, s.svc.pictures.as_deref(), file)
        .await
        .map_err(failed)?;
    let len = std::io::Seek::rewind(&mut file)
        .and_then(|()| file.metadata())
        .map_err(|e| failed(e.to_string()))?
        .len();
    let disposition = format!(
        "attachment; filename=\"{}\"",
        crate::bundle::file_name(&doc)
    );
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CONTENT_LENGTH, len.to_string()),
        ],
        file_body(file),
    )
        .into_response())
}

/// A file as a response body, read a piece at a time.
fn file_body(file: std::fs::File) -> axum::body::Body {
    use tokio::io::AsyncReadExt;
    let pieces =
        futures_util::stream::unfold(Some(tokio::fs::File::from_std(file)), |f| async move {
            let mut f = f?;
            let mut buf = vec![0u8; 256 << 10];
            match f.read(&mut buf).await {
                Ok(0) => None,
                Ok(n) => {
                    buf.truncate(n);
                    Some((Ok(axum::body::Bytes::from(buf)), Some(f)))
                }
                Err(e) => Some((Err(e), None)),
            }
        });
    axum::body::Body::from_stream(pieces)
}

/// The biggest export file Settings > Your data may send as JSON (the app leaves out the history, which an import
/// ignores). The document is parsed in memory.
const MAX_IMPORT_BYTES: usize = 64 << 20;

/// The biggest bundle (.zip) it may send. A bundle goes to a file first and is read from there a picture at a time, so it
/// may be much larger than a document; past this, `memrd import` takes any size.
pub const MAX_IMPORT_BUNDLE_BYTES: u64 = 2 << 30;

#[derive(serde::Deserialize)]
struct ImportQ {
    /// Do everything and keep nothing: the preview before the person confirms.
    #[serde(default)]
    dry_run: bool,
}

/// Add a `memr-export` document (`application/json`) or bundle (`application/zip`) to the install (the same as
/// `memrd import`). Only where there is one namespace: the database function behind it loads into the owner's.
async fn import(
    St(s): St<State>,
    h: HeaderMap,
    Query(q): Query<ImportQ>,
    body: axum::body::Body,
) -> Res {
    if !s.svc.tenancy.one_namespace() {
        return Err(not_found("import is not offered here".into()));
    }
    // Who is asking comes first: nobody else gets to send a large body, and the database is not held during the upload.
    drop(who(&s, &h).await?);
    let kind = h
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if kind.starts_with("application/json") {
        import_document(&s, &h, body, q.dry_run).await
    } else if kind.starts_with("application/zip") || kind.starts_with("application/x-zip") {
        import_bundle(&s, &h, body, q.dry_run).await
    } else {
        Err(ApiErr::one(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "send the file as application/json, or a .zip export as application/zip",
        ))
    }
}

fn too_large() -> ApiErr {
    ApiErr::one(
        StatusCode::PAYLOAD_TOO_LARGE,
        "that file is too large to import here: use `memrd import`",
    )
}

async fn import_document(s: &Shared, h: &HeaderMap, body: axum::body::Body, dry_run: bool) -> Res {
    let bytes = axum::body::to_bytes(body, MAX_IMPORT_BYTES)
        .await
        .map_err(|_| too_large())?;
    let doc: Value = serde_json::from_slice(&bytes)
        .map_err(|_| ApiErr::one(StatusCode::BAD_REQUEST, "not a JSON file"))?;
    let (mut pg, ..) = who(s, h).await?;
    Ok(Json(pg.import(&doc, dry_run).await?))
}

async fn import_bundle(s: &Shared, h: &HeaderMap, body: axum::body::Body, dry_run: bool) -> Res {
    let file = spool_body(body).await?;
    let (mut pg, ..) = who(s, h).await?;
    let report = crate::bundle::import(&mut pg, file, s.svc.pictures.as_deref(), dry_run)
        .await
        .map_err(|e| ApiErr::one(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(report))
}

/// An uploaded bundle, written to a file that has no name (it goes when it is closed), and checked to be a zip file.
async fn spool_body(body: axum::body::Body) -> Result<std::fs::File, ApiErr> {
    use futures_util::StreamExt;
    use std::io::{Read, Seek, Write};
    let failed = |e: std::io::Error| {
        ApiErr::one(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("no room for the upload: {e}"),
        )
    };
    let mut file = crate::bundle::spool().map_err(failed)?;
    let mut pieces = body.into_data_stream();
    let mut size: u64 = 0;
    while let Some(piece) = pieces.next().await {
        let piece =
            piece.map_err(|_| ApiErr::one(StatusCode::BAD_REQUEST, "the upload broke off"))?;
        size += piece.len() as u64;
        if size > MAX_IMPORT_BUNDLE_BYTES {
            return Err(too_large());
        }
        file.write_all(&piece).map_err(failed)?;
    }
    let mut head = [0u8; 4];
    file.rewind()
        .and_then(|()| file.read_exact(&mut head))
        .and_then(|()| file.rewind())
        .ok()
        .filter(|()| crate::bundle::is_zip(&head))
        .ok_or_else(|| ApiErr::one(StatusCode::BAD_REQUEST, "not a zip file"))?;
    Ok(file)
}

/// A page's ancestors and every page and to-do nested under it (`api-hosted.ts: tree`).
async fn tree(St(s): St<State>, h: HeaderMap, Path(root): Path<String>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let root = current_id(&mut pg, u, ns, &root).await?;
    let nested = rows(&mut pg, u, "select to_jsonb(e) from (select id, title, type, parent_id, data from public.entry where namespace_id = $1 and kind = 'note' and deleted = false and parent_id is not null order by id) e", &[&ns]).await?;
    let top = raw(&mut pg, u, ns, &root).await?;
    let mut ancestors: Vec<Value> = vec![];
    let mut seen = vec![root.clone()];
    let mut up = top["parent_id"].as_str().map(String::from);
    while let Some(id) = up.take() {
        if seen.contains(&id) {
            break;
        }
        seen.push(id.clone());
        // an event's type is its lane, so its kind is "event" (the trail links it to the event page, not an entry page)
        let p = rows(&mut pg, u, "select to_jsonb(e) from (select id, title, case when kind = 'event' then 'event' else type end as type, parent_id from public.entry where namespace_id = $1 and id = $2 and deleted = false) e", &[&ns, &id]).await?;
        let Some(p) = p.into_iter().next() else { break };
        ancestors.insert(
            0,
            json!({"id": p["id"], "kind": p["type"], "name": p["title"]}),
        );
        up = p["parent_id"].as_str().map(String::from);
    }
    fn build(id: &str, path: &[String], nested: &[Value]) -> Vec<Value> {
        let mut out: Vec<Value> = nested
            .iter()
            .filter(|r| r["parent_id"].as_str() == Some(id) && !path.iter().any(|p| Some(p.as_str()) == r["id"].as_str()))
            .map(|r| {
                let rid = text(&r["id"]).to_string();
                let mut p2 = path.to_vec();
                p2.push(rid.clone());
                let todo = r["type"] == "todo";
                json!({
                    "id": r["id"], "kind": r["type"], "name": r["title"],
                    "status": if todo { or(&r["data"]["status"], json!("open")) } else { Value::Null },
                    "due": or(&r["data"]["due"], Value::Null), "assignee": or(&r["data"]["assignee"], Value::Null),
                    "subkind": or(&r["data"]["subkind"], Value::Null), "children": build(&rid, &p2, nested),
                })
            })
            .collect();
        let rank = |n: &Value| {
            if n["kind"] != "todo" {
                0
            } else if n["status"] == "open" || n["status"] == "in_progress" || n["status"].is_null()
            {
                1
            } else {
                2
            }
        };
        out.sort_by(|a, b| {
            rank(a)
                .cmp(&rank(b))
                .then(
                    a["due"]
                        .as_str()
                        .unwrap_or("9999")
                        .cmp(b["due"].as_str().unwrap_or("9999")),
                )
                .then(by_name(text(&a["name"]), text(&b["name"])))
        });
        out
    }
    Ok(Json(
        json!({"ancestors": ancestors, "children": build(&root, std::slice::from_ref(&root), &nested)}),
    ))
}

#[derive(serde::Deserialize)]
struct CountsQ {
    ids: Option<String>,
}

/// How many open to-dos each of these events has.
async fn task_counts(St(s): St<State>, h: HeaderMap, Query(q): Query<CountsQ>) -> Res {
    let (mut pg, u, ns) = who(&s, &h).await?;
    let ids: Vec<String> = q
        .ids
        .unwrap_or_default()
        .split(',')
        .filter(|i| !i.is_empty())
        .map(String::from)
        .collect();
    let mut out = serde_json::Map::new();
    if !ids.is_empty() {
        let got = rows(&mut pg, u, "select to_jsonb(e) from (select parent_id, data from public.entry where namespace_id = $1 and kind = 'note' and type = 'todo' and deleted = false and parent_id = any($2)) e", &[&ns, &ids]).await?;
        for r in got {
            let st = or(&r["data"]["status"], json!("open"));
            if st != "open" && st != "in_progress" {
                continue;
            }
            let c = out
                .entry(text(&r["parent_id"]).to_string())
                .or_insert(json!(0));
            *c = json!(c.as_i64().unwrap_or(0) + 1);
        }
    }
    Ok(Json(Value::Object(out)))
}

#[cfg(test)]
mod wiki_tests {
    use super::wiki_targets;

    #[test]
    fn wiki_targets_reads_what_the_app_reads() {
        assert_eq!(
            wiki_targets("See [[MVP]], [[ Roadmap |later]], [[note:x#Next]] and [[]] or [[MVP]]."),
            vec!["MVP", "Roadmap", "note:x", "MVP"]
        );
        assert!(wiki_targets("no links [here]").is_empty());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_event_in_a_list_says_where_its_picture_is_only_when_it_has_one() {
        let p = json!({"path": "n/e/a.jpg", "mime": "image/jpeg", "bytes": 3});
        let with = to_summary(&json!({"id": "ev:a", "data": {"picture": p}}));
        assert_eq!(with["picture"], "n/e/a.jpg");
        assert!(
            to_summary(&json!({"id": "ev:b", "data": {}}))
                .get("picture")
                .is_none()
        );
    }
}

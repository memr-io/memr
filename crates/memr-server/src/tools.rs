//! The MCP tools beyond the basics, ported from hosted `supabase/functions/mcp/tools.ts` (same names, arguments, results,
//! error words). Like hosted, a tool only validates, reads and shapes: the rules are the hosted SQL functions. Results are
//! compared against recorded transcripts of the real hosted tools (kept with the hosted service).

use crate::journal;
use crate::mcp::Ctx;
use memr_core::date::bounds;
use memr_core::kinds::PROJECT_ROLES;
use memr_core::spans::{SpanRow, effective_spans, spans_of};
use memr_core::text::{add_source, head_text, level_for, search_window, tail_text};
use serde_json::{Map, Value, json};

pub(crate) type R = Result<Value, String>;

pub const ENTRY_COLS: &str = "id, kind, type, title, summary, body, data, lane, importance, start_date, start_prec, end_date, end_prec, ongoing, sort_start, sort_end, date_status, parent_id, confidence, source, visibility, sensitive, private_to, deleted, created_at, updated_at";
pub const SUMMARY_COLS: &str = "id, parent_id, lane, importance, title, summary, start_date, start_prec, end_date, end_prec, ongoing, sort_start, date_status, confidence, visibility, sensitive, private_to, data";
const LINK_ROLES: [&str; 3] = ["person", "place", "org"];
pub const NOT_ON_PLAN: &str = "This namespace has no plan (there is no free plan), so nothing can be searched or added. Your data is kept: start the 14-day free trial of Personal at https://memr.io/billing to use it here again.";

// -- small helpers ---------------------------------------------------------------------------------------------------

pub(crate) fn s<'a>(a: &'a Value, k: &str) -> Option<&'a str> {
    a.get(k).and_then(Value::as_str)
}

fn b(a: &Value, k: &str) -> Option<bool> {
    a.get(k).and_then(Value::as_bool)
}

fn n(a: &Value, k: &str) -> Option<i64> {
    a.get(k).and_then(Value::as_i64)
}

fn txt(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// JavaScript truthiness of a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(x) => *x,
        Value::Number(x) => x.as_f64().is_some_and(|f| f != 0.0),
        Value::String(x) => !x.is_empty(),
        _ => true,
    }
}

fn or(v: &Value, d: Value) -> Value {
    if v.is_null() { d } else { v.clone() }
}

fn obj(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

fn merge(mut base: Value, extra: Value) -> Value {
    if let (Some(b), Some(e)) = (base.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            b.insert(k.clone(), v.clone());
        }
    }
    base
}

/// `{...row, ...extra}` where a key set to Null in `extra` is removed (JS `undefined`).
fn without(mut v: Value, keys: &[&str]) -> Value {
    if let Some(o) = v.as_object_mut() {
        for k in keys {
            o.remove(*k);
        }
    }
    v
}

fn cmp_str(a: &str, b: &str) -> std::cmp::Ordering {
    a.cmp(b)
}

/// `(x ?? '9999') < (y ?? '9999')`.
fn cmp_or_9999(x: &Value, y: &Value) -> std::cmp::Ordering {
    x.as_str()
        .unwrap_or("9999")
        .cmp(y.as_str().unwrap_or("9999"))
}

// -- row shapes (as hosted's tools show them) ----------------------------------------------------------------------------

/// The short row form for lists: enough to pick an event, then `get` for the rest.
pub(crate) fn brief(e: &Value) -> Value {
    let mut row = json!({"id": e["id"], "title": e["title"], "lane": e["lane"], "importance": e["importance"], "start": e["start"], "end": e["end"]});
    if truthy(&e["ongoing"]) {
        row["ongoing"] = json!(true);
    }
    if truthy(&e["parent_id"]) {
        row["parent_id"] = e["parent_id"].clone();
    }
    if truthy(&e["sensitive"]) {
        row["sensitive"] = json!(true);
    }
    if truthy(&e["private_to"]) {
        row["private"] = json!(true);
    }
    row
}

pub(crate) fn to_summary(r: &Value) -> Value {
    let mut o = json!({
        "id": r["id"], "parent_id": r["parent_id"], "lane": r["lane"], "importance": r["importance"], "title": r["title"],
        "summary": r["summary"], "start": r["start_date"], "start_precision": r["start_prec"], "end": r["end_date"],
        "end_precision": r["end_prec"], "ongoing": r["ongoing"], "date_status": r["date_status"], "confidence": r["confidence"],
        "visibility": r["visibility"], "sensitive": r["sensitive"], "level": level_for(r["importance"].as_i64().unwrap_or(0)),
    });
    if let Some(sp) = spans_of(&r["data"]) {
        o["spans"] = json!(sp);
    }
    if truthy(&r["private_to"]) {
        o["private"] = json!(true);
    }
    o
}

fn to_event(r: &Value) -> Value {
    merge(
        to_summary(r),
        json!({
            "detail": r["body"], "source": r["source"], "meta": r["data"], "sort_start": r["sort_start"], "sort_end": r["sort_end"],
            "created": r["created_at"], "updated": r["updated_at"],
        }),
    )
}

fn to_note(r: &Value) -> Value {
    let mut meta = obj(&r["data"]);
    let subkind = meta.remove("subkind").unwrap_or(Value::Null);
    let mut o = json!({
        "id": r["id"], "kind": r["type"], "name": r["title"], "subkind": subkind, "importance": r["importance"], "detail": r["body"],
        "confidence": r["confidence"], "source": r["source"], "visibility": r["visibility"], "sensitive": r["sensitive"],
        "meta": meta, "created": r["created_at"], "updated": r["updated_at"],
    });
    if truthy(&r["private_to"]) {
        o["private"] = json!(true);
    }
    o
}

/// A task shown to a person: blockers and parent only when there are some.
fn task_row(r: &Value) -> Value {
    let mut o = obj(r);
    let blocked = o.remove("blocked_by");
    let parent = o.remove("parent");
    let claimed = o.remove("claimed");
    for k in ["snippet", "tags", "updated", "importance"] {
        o.remove(k);
    }
    if o.get("start").is_some_and(|v| !truthy(v)) {
        o.remove("start");
    }
    if let Some(c) = claimed.filter(truthy) {
        o.insert("claimed".into(), c);
    }
    if blocked
        .as_ref()
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
    {
        o.insert("blocked_by".into(), blocked.unwrap());
    }
    if let Some(p) = parent.filter(truthy) {
        o.insert("parent".into(), p);
    }
    Value::Object(o)
}

fn done(id: &str, change: Option<i64>, extra: Value) -> Value {
    let mut o = json!({"id": id});
    if let Some(c) = change {
        o["change"] = json!(c);
    }
    o = merge(o, extra);
    if change.is_none() {
        o["note"] = json!("nothing changed");
    }
    o
}

// -- reads shared by the tools ------------------------------------------------------------------------------------------

impl Ctx<'_> {
    pub(crate) async fn q(
        &mut self,
        sql: &str,
        params: &[&dyn memr_pg::Arg],
    ) -> Result<Vec<Value>, String> {
        self.pg
            .json_rows(self.user, sql, params)
            .await
            .map_err(|e| e.to_string())
    }

    pub(crate) async fn raw(
        &mut self,
        id: &str,
        with_deleted: bool,
    ) -> Result<Option<Value>, String> {
        let del = if with_deleted {
            ""
        } else {
            " and deleted = false"
        };
        let ns = self.ns;
        Ok(self
            .q(&format!("select to_jsonb(e) from (select {ENTRY_COLS} from public.entry where namespace_id = $1 and id = $2{del}) e"), &[&ns, &id])
            .await?
            .into_iter()
            .next())
    }

    /// The current id of each of these that is an id an entry had before it was renamed.
    pub(crate) async fn renamed(&mut self, ids: &[String]) -> Result<Map<String, Value>, String> {
        let ns = self.ns;
        let ids = ids.to_vec();
        Ok(obj(&self
            .q("select public.resolve_entry_ids($1, $2)", &[&ns, &ids])
            .await?[0]))
    }

    /// The id an entry goes by now.
    pub(crate) async fn current_id(&mut self, id: &str) -> Result<String, String> {
        let found = self.renamed(&[id.to_string()]).await?;
        Ok(found
            .get(id)
            .and_then(Value::as_str)
            .unwrap_or(id)
            .to_string())
    }

    /// The arguments with every old id in them replaced by the current one, so an assistant that read an entry before
    /// it was renamed can go on using the id it knows.
    pub(crate) async fn with_current_ids(&mut self, a: &Value) -> Result<Value, String> {
        let mut ids = Vec::new();
        let mut out = a.clone();
        each_id(&mut out, &mut |id| ids.push(id.clone()));
        if ids.is_empty() {
            return Ok(out);
        }
        let now = self.renamed(&ids).await?;
        each_id(&mut out, &mut |id| {
            if let Some(n) = now.get(id.as_str()).and_then(Value::as_str) {
                *id = n.to_string();
            }
        });
        Ok(out)
    }

    pub(crate) async fn plan_allows(&mut self, kind: &str) -> Result<bool, String> {
        let l = self
            .pg
            .namespace_limits(self.user, self.ns)
            .await
            .map_err(|e| e.to_string())?;
        let allowed: Vec<&str> = l["allowed_kinds"]
            .as_array()
            .map(|a| a.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        Ok(allowed.contains(&"all") || allowed.contains(&kind))
    }

    pub(crate) async fn live_events(&mut self) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        self.q(&format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and kind = 'event' and deleted = false order by id) e"), &[&ns]).await
    }

    async fn lanes_of(&mut self) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        self.q("select to_jsonb(l) from (select key, label, color, position, hidden, builtin from public.lane where namespace_id = $1 order by position, key) l", &[&ns]).await
    }

    /// Notes of a kind as `list_notes` gives them.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn notes_of(
        &mut self,
        kind: &str,
        status: Option<Vec<String>>,
        parent: Option<&str>,
        assignee: Option<&str>,
        ready: bool,
        blocked: bool,
        limit: i32,
        tag: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.notes_from(
            kind, status, parent, assignee, ready, blocked, limit, tag, 0,
        )
        .await
    }

    /// The same, skipping the first `offset` rows of the list's order (for paging past 100).
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn notes_from(
        &mut self,
        kind: &str,
        status: Option<Vec<String>>,
        parent: Option<&str>,
        assignee: Option<&str>,
        ready: bool,
        blocked: bool,
        limit: i32,
        tag: Option<&str>,
        offset: i32,
    ) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        self.q("select to_jsonb(t) from public.list_notes($1, $2, $3::text[], $4, $5, $6, $7, $8, $9, $10) t", &[&ns, &kind, &status, &tag, &assignee, &ready, &blocked, &limit, &parent, &offset]).await
    }

    async fn today(&mut self) -> Result<String, String> {
        Ok(txt(&self
            .q(
                "select to_jsonb(to_char((now() at time zone 'utc')::date, 'YYYY-MM-DD'))",
                &[],
            )
            .await?[0])
        .to_string())
    }

    async fn events_for(&mut self, id: &str) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        let links = self.q("select to_jsonb(l) from (select from_id from public.link where namespace_id = $1 and to_id = $2 and role not in ('mention', 'blocked_by')) l", &[&ns, &id]).await?;
        let mut ids: Vec<String> = links
            .iter()
            .map(|l| txt(&l["from_id"]).to_string())
            .collect();
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut rows = self.q(&format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and kind = 'event' and deleted = false and id = any($2)) e"), &[&ns, &ids]).await?;
        rows.sort_by(|a, b| {
            cmp_or_9999(&a["sort_start"], &b["sort_start"])
                .then_with(|| cmp_str(txt(&a["id"]), txt(&b["id"])))
        });
        Ok(rows.iter().map(to_summary).collect())
    }

    async fn history(&mut self, id: &str, limit: i64) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        self.q("select to_jsonb(h) from (select id, at, actor, action from public.history where namespace_id = $1 and row_id = $2 and tbl in ('event', 'entity') order by id desc limit $3) h", &[&ns, &id, &limit]).await
    }

    async fn backlinks(&mut self, id: &str) -> Result<Value, String> {
        let ns = self.ns;
        Ok(or(
            &self
                .q("select public.backlinks($1, $2)", &[&ns, &id])
                .await?[0],
            json!([]),
        ))
    }

    async fn todo_links(&mut self, id: &str) -> Result<Value, String> {
        let ns = self.ns;
        let mut out = Map::new();
        for (key, col, other) in [
            ("blockers", "from_id", "to_id"),
            ("blocks", "to_id", "from_id"),
        ] {
            let links = self.q(&format!("select to_jsonb(l) from (select {other} from public.link where namespace_id = $1 and {col} = $2 and role = 'blocked_by') l"), &[&ns, &id]).await?;
            let ids: Vec<String> = links.iter().map(|l| txt(&l[other]).to_string()).collect();
            let mut rows = if ids.is_empty() {
                vec![]
            } else {
                self.q("select to_jsonb(e) from (select id, title, data from public.entry where namespace_id = $1 and deleted = false and id = any($2)) e", &[&ns, &ids]).await?
            };
            rows.sort_by(|a, b| cmp_str(txt(&a["title"]), txt(&b["title"])));
            out.insert(key.into(), json!(rows.iter().map(|t| json!({"id": t["id"], "name": t["title"], "status": or(&t["data"]["status"], json!("open"))})).collect::<Vec<_>>()));
        }
        Ok(Value::Object(out))
    }

    /// A note's parent page as { id, name, kind }, or null (a deleted parent counts as none).
    async fn parent_of(&mut self, parent_id: &Value) -> Result<Value, String> {
        let Some(pid) = parent_id.as_str() else {
            return Ok(Value::Null);
        };
        let ns = self.ns;
        let p = self.q("select to_jsonb(e) from (select id, kind, type, title from public.entry where namespace_id = $1 and id = $2 and deleted = false) e", &[&ns, &pid]).await?;
        Ok(p.first().map(|p| json!({"id": p["id"], "name": p["title"], "kind": if p["kind"] == "event" { json!("event") } else { p["type"].clone() }})).unwrap_or(Value::Null))
    }

    /// A page's children (pages and to-dos), open to-dos first.
    async fn children_of(&mut self, id: &str) -> Result<Value, String> {
        let ns = self.ns;
        let mut rows = self.q("select to_jsonb(e) from (select id, type, title, data, importance from public.entry where namespace_id = $1 and parent_id = $2 and kind = 'note' and deleted = false order by id) e", &[&ns, &id]).await?;
        let closed = |r: &Value| {
            (r["type"] == "todo"
                && !["open", "in_progress"]
                    .contains(&txt(&or(&r["data"]["status"], json!("open"))))) as u8
        };
        rows.sort_by(|x, y| {
            closed(x)
                .cmp(&closed(y))
                .then_with(|| cmp_str(txt(&x["title"]), txt(&y["title"])))
        });
        Ok(json!(
            rows.iter()
                .map(|r| {
                    let mut o = json!({"id": r["id"], "kind": r["type"], "name": r["title"]});
                    if r["type"] == "todo" {
                        o["status"] = or(&r["data"]["status"], json!("open"));
                        if truthy(&r["data"]["due"]) {
                            o["due"] = r["data"]["due"].clone();
                        }
                        if truthy(&r["data"]["assignee"]) {
                            o["assignee"] = r["data"]["assignee"].clone();
                        }
                    }
                    o
                })
                .collect::<Vec<_>>()
        ))
    }

    /// A page and the pages above it, nearest first (stops at an event, a missing page or a loop).
    pub(crate) async fn chain_of(&mut self, id: &str) -> Result<Vec<Value>, String> {
        let ns = self.ns;
        let mut out: Vec<Value> = vec![];
        let mut seen: Vec<String> = vec![];
        let mut cur = Some(id.to_string());
        while let Some(c) = cur.take() {
            if seen.contains(&c) || out.len() >= 8 {
                break;
            }
            seen.push(c.clone());
            let r = self.q("select to_jsonb(e) from (select id, kind, type, title, parent_id, data from public.entry where namespace_id = $1 and id = $2 and deleted = false) e", &[&ns, &c]).await?;
            let Some(r) = r.into_iter().next() else { break };
            if r["kind"] != "note" {
                break;
            }
            cur = r["parent_id"].as_str().map(String::from);
            out.push(r);
        }
        Ok(out)
    }

    /// Notes of one role (rules, decisions, log, scratch) directly under any of these pages.
    pub(crate) async fn role_notes(
        &mut self,
        parents: &[String],
        role: &str,
    ) -> Result<Vec<Value>, String> {
        if parents.is_empty() {
            return Ok(vec![]);
        }
        let ns = self.ns;
        self.q("select to_jsonb(e) from (select id, title, body, parent_id, updated_at from public.entry where namespace_id = $1 and kind = 'note' and deleted = false and data->>'subkind' = $2 and parent_id = any($3) order by id) e", &[&ns, &role, &parents]).await
    }

    /// The project rules that apply to an entry: those of its own page (if it is one) and of every page above it.
    pub(crate) async fn rules_for(
        &mut self,
        id: &str,
        chain: Option<Vec<Value>>,
    ) -> Result<Vec<Value>, String> {
        let pages = match chain {
            Some(c) => c,
            None => self.chain_of(id).await?,
        };
        let ids: Vec<String> = pages.iter().map(|p| txt(&p["id"]).to_string()).collect();
        let notes = self.role_notes(&ids, "rules").await?;
        Ok(notes.iter().filter(|n| txt(&n["id"]) != id).map(|n| {
            let from = pages.iter().find(|p| p["id"] == n["parent_id"]).map(|p| p["title"].clone()).unwrap_or(Value::Null);
            json!({"id": n["id"], "from": from, "parent_id": n["parent_id"], "detail": n["body"]})
        }).collect())
    }

    /// After a write: the rules of the project it sits in, so they reach the assistant at the moment it acts.
    pub(crate) async fn rules_echo(&mut self, id: &str) -> Result<Value, String> {
        let pages = self.chain_of(id).await?;
        if pages.is_empty() || pages[0]["data"]["subkind"] == "rules" {
            return Ok(json!({}));
        }
        let rules = self.rules_for(id, Some(pages)).await?;
        if rules.is_empty() {
            return Ok(json!({}));
        }
        Ok(json!({"project_rules": rules.iter().map(|r| {
            let (t, cut) = head_text(r["detail"].as_str(), 800);
            let mut o = json!({"id": r["id"], "project": r["from"], "rules": t});
            if cut { o["cut"] = json!(format!("get {} for the rest", txt(&r["id"]))); }
            o
        }).collect::<Vec<_>>()}))
    }

    pub(crate) async fn save(
        &mut self,
        row: &Value,
        links: &Value,
        roles: &[String],
        reason: Option<&str>,
    ) -> Result<Option<i64>, String> {
        self.pg
            .save_entry(self.user, self.ns, row, links, roles, reason)
            .await
            .map_err(|e| e.to_string())
    }

    /// An entry's row as `save_entry` takes it back.
    pub(crate) fn saveable(row: &Value) -> Value {
        without(row.clone(), &["created_at", "updated_at"])
    }

    /// Summaries with start, end and ongoing replaced by their effective dates (children widen a parent).
    fn with_effective(events: &[&Value], all: &[Value]) -> Vec<Value> {
        let rows: Vec<SpanRow> = all
            .iter()
            .map(|r| SpanRow {
                id: txt(&r["id"]).into(),
                parent_id: r["parent_id"].as_str().map(Into::into),
                start: r["start_date"].as_str().map(Into::into),
                end: r["end_date"].as_str().map(Into::into),
                ongoing: r["ongoing"].as_bool().unwrap_or(false),
            })
            .collect();
        let eff = effective_spans(&rows);
        events
            .iter()
            .map(|r| {
                let mut e = to_summary(r);
                if let Some(f) = eff.get(txt(&r["id"])) {
                    let same = f.start.as_deref() == r["start_date"].as_str()
                        && f.end.as_deref() == r["end_date"].as_str()
                        && f.ongoing == r["ongoing"].as_bool().unwrap_or(false);
                    if !same {
                        e["start"] = json!(f.start);
                        e["end"] = json!(f.end);
                        e["ongoing"] = json!(f.ongoing);
                        e["start_precision"] = json!(
                            f.start
                                .as_deref()
                                .map(|s| memr_core::date::precision(s).as_str())
                        );
                        e["end_precision"] = json!(
                            f.end
                                .as_deref()
                                .map(|s| memr_core::date::precision(s).as_str())
                        );
                    }
                }
                e
            })
            .collect()
    }

    /// Events in a date range, oldest first (hosted's `range`).
    async fn range(
        &mut self,
        from: Option<&str>,
        to: Option<&str>,
        min_importance: i64,
        lane: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        let all = self.live_events().await?;
        let picked: Vec<&Value> = all
            .iter()
            .filter(|r| {
                r["importance"].as_i64().unwrap_or(0) >= min_importance
                    && lane.is_none_or(|l| r["lane"] == l)
            })
            .collect();
        let (from, to) = (from.map(|f| bounds(f).0), to.map(|t| bounds(t).1));
        let mut out: Vec<Value> = Self::with_effective(&picked, &all)
            .into_iter()
            .filter(|e| {
                let Some(st) = e["start"].as_str().filter(|x| !x.is_empty()) else {
                    return false;
                };
                to.as_ref().is_none_or(|t| bounds(st).0 <= *t)
                    && from.as_ref().is_none_or(|f| {
                        e["ongoing"] == true
                            || bounds(e["end"].as_str().filter(|x| !x.is_empty()).unwrap_or(st)).1
                                >= *f
                    })
            })
            .collect();
        out.sort_by(|x, y| {
            bounds(txt(&x["start"]))
                .0
                .cmp(&bounds(txt(&y["start"])).0)
                .then_with(|| cmp_str(txt(&x["lane"]), txt(&y["lane"])))
                .then_with(|| cmp_str(txt(&x["title"]), txt(&y["title"])))
                .then_with(|| cmp_str(txt(&x["id"]), txt(&y["id"])))
        });
        Ok(out)
    }
}

/// Visit every entry id in a tool's arguments.
fn each_id(a: &mut Value, f: &mut impl FnMut(&mut String)) {
    const ID_ARGS: [&str; 12] = [
        "id",
        "parent_id",
        "project",
        "parent",
        "linked_to",
        "blocked_by",
        "person_ids",
        "place_ids",
        "org_ids",
        "add",
        "remove",
        "changes",
    ];
    for (k, v) in a.as_object_mut().into_iter().flatten() {
        if !ID_ARGS.contains(&k.as_str()) {
            continue;
        }
        match v {
            // A project may be named instead; every id has a colon.
            Value::String(id) if id.contains(':') => f(id),
            Value::Array(list) => {
                for x in list {
                    if let Value::String(id) = x {
                        f(id);
                    }
                }
            }
            Value::Object(_) if k == "changes" => each_id(v, f),
            _ => {}
        }
    }
}

// -- the tools ------------------------------------------------------------------------------------------------------------

pub(crate) async fn call(cx: &mut Ctx<'_>, name: &str, a: &Value) -> Option<R> {
    match name {
        "add" | "search" => Some(match three_kinds(a) {
            Ok(a) if a.get("kind").and_then(Value::as_str) == Some("memory") => {
                let year = match name {
                    "add" => match cx.today().await {
                        Ok(d) => d.get(..4).unwrap_or_default().to_string(),
                        Err(e) => return Some(Err(e)),
                    },
                    _ => String::new(),
                };
                call_entry_tool(cx, name, &memory_is_an_event(a, &year)).await
            }
            Ok(a) => call_entry_tool(cx, name, &a).await,
            Err(e) => Err(e),
        }),
        "get" | "update" | "link" | "lanes" => Some(call_entry_tool(cx, name, a).await),
        _ => call_project_tool(cx, name, a).await,
    }
}

/// The three kinds the tools present (todo, event, note with a type) as the kinds stored: `kind: note, type: place` is
/// `kind: place`, as the old names still say. A type with another kind is refused rather than guessed.
pub(crate) fn three_kinds(a: &Value) -> R {
    let Some(ty) = a.get("type").and_then(Value::as_str) else {
        return Ok(a.clone());
    };
    let mut a = a.clone();
    match a.get("kind").and_then(Value::as_str) {
        None | Some("note") => a["kind"] = json!(ty),
        Some(k) if k == ty => {}
        Some(k) => {
            return Err(format!(
                "type is for notes: give kind note with type {ty}, or kind {k} with no type. Nothing was done."
            ));
        }
    }
    a.as_object_mut().unwrap().remove("type");
    Ok(a)
}

/// A memory is an event: `kind memory` (or `kind note, type memory`) adds or finds events. A new one's name is its title,
/// its lane `life` unless one is given, and with no date it gets this year, flagged as needing a better one. (A lasting
/// fact or preference is a note with subkind rules.)
pub(crate) fn memory_is_an_event(mut a: Value, year: &str) -> Value {
    let o = a.as_object_mut().unwrap();
    o.insert("kind".into(), json!("event"));
    if year.is_empty() {
        return a;
    }
    if let Some(name) = o.remove("name") {
        o.entry("title").or_insert(name);
    }
    o.entry("lane").or_insert(json!("life"));
    o.remove("subkind");
    if !o.contains_key("start") && !o.contains_key("spans") {
        o.insert("start".into(), json!(year));
    }
    a
}

/// A journal entry, dated today where the person is unless it brings a date (see [`crate::journal`]).
async fn add_journal(cx: &mut Ctx<'_>, a: Value) -> R {
    let today = journal::today(cx).await?;
    let shared = journal::is_shared(cx.pg, cx.user, cx.ns).await?;
    add(cx, &journal::as_event(a, &today, shared)).await
}

/// The tools that read and write entries.
async fn call_entry_tool(cx: &mut Ctx<'_>, name: &str, a: &Value) -> R {
    match name {
        "get" => get(cx, a).await,
        "add" if s(a, "kind") == Some("journal") => add_journal(cx, a.clone()).await,
        "add" => add(cx, a).await,
        "update" => update(cx, a).await,
        "search" => search(cx, a).await,
        "link" => link(cx, a).await,
        _ => lanes(cx, a).await,
    }
}

/// The project, to-do and picture tools; None for a name that is no tool here.
async fn call_project_tool(cx: &mut Ctx<'_>, name: &str, a: &Value) -> Option<R> {
    Some(match name {
        "claim_task" => claim_task(cx, a).await,
        "open_project" => open_project(cx, a).await,
        "whats_next" => whats_next(cx, a).await,
        "set_picture" => set_picture(cx, a).await,
        "remove_picture" => remove_picture(cx, a).await,
        "delete" => delete(cx, a).await,
        "add_events" => add_events(cx, a).await,
        "on_this_day" => crate::on_this_day::on_this_day(cx, a).await,
        _ => return None,
    })
}

async fn get(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").unwrap_or("");
    let r = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    let kind = if r["kind"] == "note" {
        txt(&r["type"]).to_string()
    } else {
        "event".into()
    };
    if !cx.plan_allows(&kind).await? {
        return Err(NOT_ON_PLAN.into());
    }
    if r["kind"] == "note" {
        get_note(cx, id, &r).await
    } else {
        get_event(cx, id, &r).await
    }
}

async fn get_note(cx: &mut Ctx<'_>, id: &str, r: &Value) -> R {
    let eff = task_in_event(cx, id, r).await?;
    let (events, _) = journal::split(cx.events_for(id).await?);
    let mut out = merge(to_note(r), eff);
    out["events"] = json!(events.iter().map(brief).collect::<Vec<_>>());
    journal::count_on_page(cx, id, &mut out).await?;
    if r["type"] == "todo" {
        out = merge(out, cx.todo_links(id).await?);
        if truthy(&r["lane"]) {
            out["lane"] = r["lane"].clone(); // on the timeline
        }
    }
    shown_with(cx, id, r, &mut out).await;
    out["parent"] = cx.parent_of(&r["parent_id"]).await?;
    out["children"] = cx.children_of(id).await?;
    out["backlinks"] = cx.backlinks(id).await?;
    out["changes"] = json!(cx.history(id, 5).await?);
    Ok(out)
}

/// A task inside an event is due with the event and reads as expired once it has passed: the
/// status and due date it takes from the event, else nothing.
async fn task_in_event(cx: &mut Ctx<'_>, id: &str, r: &Value) -> R {
    let mut eff = json!({});
    if r["type"] != "todo" || !truthy(&r["parent_id"]) {
        return Ok(eff);
    }
    let sibs = cx
        .notes_of(
            "todo",
            None,
            r["parent_id"].as_str(),
            None,
            false,
            false,
            100,
            None,
        )
        .await?;
    if let Some(row) = sibs.iter().find(|x| txt(&x["id"]) == id)
        && row["parent"]["kind"] == "event"
    {
        eff["status"] = row["status"].clone();
        if truthy(&row["due"]) {
            eff["due"] = row["due"].clone();
        }
    }
    Ok(eff)
}

async fn get_event(cx: &mut Ctx<'_>, id: &str, r: &Value) -> R {
    let ns = cx.ns;
    let links = cx.q("select to_jsonb(l) from (select to_id, role from public.link where namespace_id = $1 and from_id = $2 and role in ('person','place','org')) l", &[&ns, &id]).await?;
    let to_ids: Vec<String> = links.iter().map(|l| txt(&l["to_id"]).to_string()).collect();
    let names = if to_ids.is_empty() {
        vec![]
    } else {
        cx.q("select to_jsonb(e) from (select id, title from public.entry where namespace_id = $1 and deleted = false and id = any($2)) e", &[&ns, &to_ids]).await?
    };
    let name_of = |id: &str| {
        names
            .iter()
            .find(|n| txt(&n["id"]) == id)
            .map(|n| n["title"].clone())
    };
    let all = cx.live_events().await?;
    let mut kids: Vec<&Value> = all.iter().filter(|e| e["parent_id"] == id).collect();
    kids.sort_by(|x, y| {
        cmp_or_9999(&x["sort_start"], &y["sort_start"])
            .then_with(|| cmp_str(txt(&x["title"]), txt(&y["title"])))
    });
    let span_rows: Vec<SpanRow> = all
        .iter()
        .map(|e| SpanRow {
            id: txt(&e["id"]).into(),
            parent_id: e["parent_id"].as_str().map(Into::into),
            start: e["start_date"].as_str().map(Into::into),
            end: e["end_date"].as_str().map(Into::into),
            ongoing: e["ongoing"].as_bool().unwrap_or(false),
        })
        .collect();
    let eff = effective_spans(&span_rows)
        .get(id)
        .map(|f| json!({"start": f.start, "end": f.end, "ongoing": f.ongoing}))
        .unwrap_or_else(
            || json!({"start": r["start_date"], "end": r["end_date"], "ongoing": r["ongoing"]}),
        );
    let mut out = to_event(r);
    out["links"] = json!(
        links
            .iter()
            .filter_map(|l| name_of(txt(&l["to_id"]))
                .map(|n| json!({"entity_id": l["to_id"], "role": l["role"], "name": n})))
            .collect::<Vec<_>>()
    );
    out["children"] = json!(Ctx::with_effective(&kids, &all));
    if cx.plan_allows("todo").await? {
        out["tasks"] = json!(
            cx.notes_of("todo", None, Some(id), None, false, false, 100, None)
                .await?
                .iter()
                .map(task_row)
                .collect::<Vec<_>>()
        );
    }
    out["effective"] = eff;
    shown_with(cx, id, r, &mut out).await;
    out["backlinks"] = cx.backlinks(id).await?;
    out["changes"] = json!(cx.history(id, 5).await?);
    Ok(out)
}

/// What shows with an event or a note besides its own fields: its picture, and the deployment's extra lines (see
/// [`crate::extras`]) if it adds any, without the page's actions. An assistant has no locale.
async fn shown_with(cx: &Ctx<'_>, id: &str, r: &Value, out: &mut Value) {
    if let Some(p) = crate::pictures::show(cx.pictures, &r["data"]) {
        out["picture"] = p;
    }
    let who = crate::Principal {
        user: cx.user,
        ns: cx.ns,
    };
    let extra = if r["kind"] == "event" {
        crate::extras::event(cx.extras, &who, id, None).await
    } else {
        crate::extras::entry(cx.extras, &who, id, None).await
    };
    if let Some(x) = extra.as_ref().and_then(crate::extras::Extra::shown) {
        out["extra"] = x;
    }
}

/// Which slice of a long list a search returns, and whether rows come back whole.
struct Paging {
    limit: i64,
    offset: i64,
    full: bool,
}

impl Paging {
    fn row(&self, e: &Value) -> Value {
        if self.full {
            return e.clone();
        }
        let mut o = brief(e);
        if truthy(&e["question"]) {
            o["question"] = e["question"].clone();
        }
        if truthy(&e["search_window"]) {
            o["search_window"] = e["search_window"].clone();
        }
        o
    }

    /// A list says when it is cut short, and how to get the rest, so nothing goes missing silently.
    fn page(&self, rows: Vec<Value>) -> Value {
        let (limit, offset) = (self.limit, self.offset);
        let total = rows.len() as i64;
        let events: Vec<Value> = rows
            .iter()
            .skip(offset as usize)
            .take(limit as usize)
            .map(|e| self.row(e))
            .collect();
        let next = offset + limit;
        let mut o = json!({"events": events});
        if total > events.len() as i64 {
            o["total"] = json!(total);
            if next < total {
                o["next_offset"] = json!(next);
                o["note"] = json!(format!(
                    "Showing {} of {total}. Call again with offset {next} for more, or narrow with from, to or lane.",
                    events.len()
                ));
            }
        }
        o
    }
}

async fn search(cx: &mut Ctx<'_>, a: &Value) -> R {
    let paging = Paging {
        limit: n(a, "limit").unwrap_or(25),
        offset: n(a, "offset").unwrap_or(0),
        full: b(a, "full").unwrap_or(false),
    };
    let kind = s(a, "kind");
    let query = s(a, "query");
    let lane = s(a, "lane");
    let timeline = cx.plan_allows("event").await?;
    let filtered = matches!(kind, Some("event" | "journal"))
        || b(a, "needs_detail") == Some(true)
        || b(a, "needs_date") == Some(true)
        || truthy(&a["linked_to"])
        || truthy(&a["from"])
        || truthy(&a["to"])
        || truthy(&a["lane"])
        || a["min_importance"].is_i64();
    if !timeline && filtered {
        return Ok(json!({"events": [], "note": NOT_ON_PLAN}));
    }
    if let Some(k) = kind.filter(|k| !matches!(*k, "event" | "journal")) {
        if !cx.plan_allows(k).await? {
            return Ok(json!({"notes": [], "note": NOT_ON_PLAN}));
        }
        if query.is_none() {
            return list_notes(cx, a, k, paging.limit, paging.offset).await;
        }
    }
    let needs_detail = b(a, "needs_detail") == Some(true);
    if needs_detail || b(a, "needs_date") == Some(true) {
        return list_flagged(cx, needs_detail, lane, &paging).await;
    }
    if let Some(l) = s(a, "linked_to") {
        return linked_events(cx, a, l, &paging).await;
    }
    if let Some(q) = query {
        return search_text(cx, a, q, paging.limit).await;
    }
    if truthy(&a["from"])
        || truthy(&a["to"])
        || a["min_importance"].is_i64()
        || truthy(&a["lane"])
        || kind == Some("journal")
    {
        return list_range(cx, a, &paging).await;
    }
    if !timeline {
        return Ok(json!({"namespace": cx.ns, "note": NOT_ON_PLAN}));
    }
    overview(cx).await
}

/// Events in a range or lane, oldest first: every importance unless min_importance is given, but for journal entries, which
/// show for a day or a week, or when asked for, and are only counted otherwise. The whole journal comes newest first.
async fn list_range(cx: &mut Ctx<'_>, a: &Value, paging: &Paging) -> R {
    let only_journal = s(a, "kind") == Some("journal");
    let min = if only_journal {
        0
    } else {
        journal::min_importance(cx, a).await?
    };
    let given = n(a, "min_importance").is_some();
    let read_from = if given { min } else { 0 };
    let rows = cx
        .range(s(a, "from"), s(a, "to"), read_from, s(a, "lane"))
        .await?;
    if min == 0 && !only_journal {
        // a day or a week, asked about without a level of detail: what happened then comes before what was going on
        let day = s(a, "from").filter(|_| !given);
        let from = day.map(|f| memr_core::date::bounds(f).0);
        return Ok(paging.page(match from {
            Some(f) => journal::begun_first(rows, &f),
            None => rows,
        }));
    }
    let (events, mut daily) = journal::split(rows);
    if only_journal {
        if !truthy(&a["from"]) && !truthy(&a["to"]) {
            daily.reverse();
        }
        return Ok(paging.page(daily));
    }
    let mut out = paging.page(events);
    if !daily.is_empty() {
        let how = "the same search with kind=journal, or a range of a week or less";
        out["journal"] = journal::left_out(daily.len(), how);
    }
    Ok(out)
}

/// The events linked to a person, place or org; with kind journal, the journal entries about it.
async fn linked_events(cx: &mut Ctx<'_>, a: &Value, id: &str, paging: &Paging) -> R {
    let daily = journal::about(cx, id).await?;
    if s(a, "kind") == Some("journal") {
        return Ok(paging.page(daily));
    }
    let events = cx.events_for(id).await?;
    if n(a, "min_importance") == Some(0) {
        return Ok(paging.page(events));
    }
    let mut out = paging.page(journal::split(events).0);
    if !daily.is_empty() {
        out["journal"] = journal::left_out(daily.len(), "the same search with kind=journal");
    }
    Ok(out)
}

/// One row of a note list as the search tool shows it: claim, blockers and parent only when there are any.
fn note_row(r: &Value) -> Value {
    let mut o = obj(r);
    let blocked_by = o.remove("blocked_by");
    let parent = o.remove("parent");
    let claimed = o.remove("claimed");
    if let Some(c) = claimed.filter(truthy) {
        o.insert("claimed".into(), c);
    }
    if blocked_by
        .as_ref()
        .and_then(Value::as_array)
        .is_some_and(|x| !x.is_empty())
    {
        o.insert("blocked_by".into(), blocked_by.unwrap());
    }
    if let Some(p) = parent.filter(truthy) {
        o.insert("parent".into(), p);
    }
    Value::Object(o)
}

/// A list of one kind of note (to-dos by default open, in progress and expired), filtered by status, parent, assignee and tag.
async fn list_notes(cx: &mut Ctx<'_>, a: &Value, k: &str, limit: i64, offset: i64) -> R {
    let status = s(a, "status").map(String::from).unwrap_or_else(|| {
        if k == "todo" {
            "open".into()
        } else {
            "all".into()
        }
    });
    let (ready, blocked) = (
        b(a, "ready").unwrap_or(false),
        b(a, "blocked").unwrap_or(false),
    );
    // A to-do list shows open, in-progress and expired together by default: an expired task still needs an answer.
    let wanted: Option<Vec<String>> = if status == "all" {
        None
    } else if status == "open" && !ready && !blocked {
        Some(vec!["open".into(), "in_progress".into(), "expired".into()])
    } else {
        Some(vec![status])
    };
    let parent = s(a, "parent").or(s(a, "project"));
    let (limit, offset) = (
        limit.clamp(1, 100) as i32,
        offset.clamp(0, i32::MAX as i64) as i32,
    );
    let (assignee, tag) = (s(a, "assignee"), s(a, "tag"));
    let notes = cx
        .notes_from(
            k,
            wanted.clone(),
            parent,
            assignee,
            ready,
            blocked,
            limit,
            tag,
            offset,
        )
        .await?;
    // A full page may be the last one: one row past it says whether there is more.
    let more = notes.len() as i32 == limit
        && !cx
            .notes_from(
                k,
                wanted,
                parent,
                assignee,
                ready,
                blocked,
                1,
                tag,
                offset + limit,
            )
            .await?
            .is_empty();
    let rows: Vec<Value> = notes.iter().map(note_row).collect();
    let mut out = json!({"notes": rows});
    if more {
        let next = offset + limit;
        out["next_offset"] = json!(next);
        out["note"] = json!(format!(
            "Showing {} from {}; call again with offset {next} for more, or narrow by status, assignee or tag.",
            notes.len(),
            offset + 1
        ));
    }
    Ok(out)
}

/// Events that need a better date or more detail, most important first.
async fn list_flagged(
    cx: &mut Ctx<'_>,
    needs_detail: bool,
    lane: Option<&str>,
    paging: &Paging,
) -> R {
    let all = cx.live_events().await?;
    let rank = |p: &Value| match p.as_str() {
        None => 0,
        Some("year") => 1,
        Some("month") => 2,
        _ => 3,
    };
    let mut picked: Vec<&Value> = all
        .iter()
        .filter(|r| {
            lane.is_none_or(|l| r["lane"] == l)
                && if needs_detail {
                    truthy(&r["data"]["needs_detail"])
                } else {
                    r["date_status"] == "needs_date"
                }
        })
        .collect();
    picked.sort_by(|x, y| {
        y["importance"]
            .as_i64()
            .cmp(&x["importance"].as_i64())
            .then_with(|| {
                if needs_detail {
                    std::cmp::Ordering::Equal
                } else {
                    rank(&x["start_prec"]).cmp(&rank(&y["start_prec"]))
                }
            })
            .then_with(|| cmp_or_9999(&x["sort_start"], &y["sort_start"]))
            .then_with(|| cmp_str(txt(&x["id"]), txt(&y["id"])))
    });
    let rows = picked.iter().map(|r| if needs_detail {
        merge(to_summary(r), json!({"question": txt(&r["data"]["needs_detail"]["question"])}))
    } else {
        merge(to_summary(r), json!({"search_window": search_window(r["start_date"].as_str(), r["end_date"].as_str())}))
    }).collect();
    Ok(paging.page(rows))
}

/// Keyword search, with meaning too when a model is ready (as hosted).
async fn search_text(cx: &mut Ctx<'_>, a: &Value, q: &str, limit: i64) -> R {
    // Keyword and meaning together when a model is ready (as hosted); keyword only otherwise.
    let qv = crate::embedding::query_vector_for_call(cx.embedder, q).await;
    let min = journal::min_importance(cx, a).await?;
    let asked = merge(a.clone(), json!({"min_importance": min}));
    let mut hits = search_hits(cx, &[cx.ns], &asked, q, limit, qv).await?;
    let mut daily = vec![];
    if n(a, "min_importance").is_none()
        && min > 0
        && matches!(s(a, "kind"), None | Some("event"))
        && cx.plan_allows("event").await?
    {
        let journal_only = merge(a.clone(), json!({"kind": "journal"}));
        daily = search_hits(cx, &[cx.ns], &journal_only, q, limit, None).await?;
    }
    let left_out = (!hits.is_empty() && !daily.is_empty()).then_some(daily.len());
    if hits.is_empty() {
        hits = daily; // nothing else matches, so the journal is the answer
    }
    if hits.is_empty() {
        return Ok(match matches_elsewhere(cx, a, q).await {
            Some(found) => found,
            None => json!({"results": []}),
        });
    }
    let results: Vec<Value> = hits
        .iter()
        .map(|h| {
            let mut o = brief(h);
            if h["kind"] != "event" {
                o = without(o, &["title", "lane", "start", "end"]);
                o["kind"] = h["kind"].clone();
                o["name"] = h["title"].clone();
            }
            if truthy(&h["summary"]) {
                o["summary"] = json!(txt(&h["summary"]).chars().take(160).collect::<String>());
            }
            o["score"] = h["score"].clone();
            o["match"] = h["match"].clone();
            o
        })
        .collect();
    let mut out = json!({"results": results});
    if let Some(count) = left_out {
        out["journal"] = journal::left_out(count, "the same search with kind=journal");
    }
    Ok(out)
}

/// What `search_entries` finds for a query in these namespaces, with the call's filters.
async fn search_hits(
    cx: &mut Ctx<'_>,
    namespaces: &[uuid::Uuid],
    a: &Value,
    q: &str,
    limit: i64,
    qv: Option<String>,
) -> Result<Vec<Value>, String> {
    let (kind, lane) = (s(a, "kind"), s(a, "lane"));
    let from = s(a, "from").map(|f| bounds(f).0);
    let to = s(a, "to").map(|t| bounds(t).1);
    let min = n(a, "min_importance").map(|m| m as i32);
    cx.q("select to_jsonb(r) from public.search_entries($1::uuid[], $2::text, $3::text, $4::text, $5::text::date, $6::text::date, $7::int, null, $8::int, $9::text) r",
        &[&namespaces, &q, &kind, &lane, &from, &to, &min, &(limit as i32), &qv]).await
}

/// A search that found nothing, in a namespace that is not the person's only one: which of the others have the words (by
/// keyword), so the assistant searches there instead of concluding there is nothing. `None` when none do. It names only
/// namespaces this deployment offers the person, and it is a hint: a failure here leaves the plain empty answer.
async fn matches_elsewhere(cx: &mut Ctx<'_>, a: &Value, q: &str) -> Option<Value> {
    let r = cx.resolver?;
    let mut others = r.tenancy.offered(cx.pg, r.who).await.ok()?;
    others.retain(|id| *id != cx.ns);
    if others.is_empty() {
        return None;
    }
    let hits = search_hits(cx, &others, a, q, 100, None).await.ok()?;
    if hits.is_empty() {
        return None;
    }
    let mine = cx.pg.my_namespaces(cx.user).await.ok()?;
    let mut found: Vec<Value> = mine
        .as_array()?
        .iter()
        .map(|g| {
            let n = hits.iter().filter(|h| h["namespace_id"] == g["id"]).count();
            json!({"namespace": g["id"], "name": g["name"], "matches": n})
        })
        .filter(|f| f["matches"] != 0)
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse(f["matches"].as_u64()));
    if found.is_empty() {
        return None;
    }
    Some(json!({
        "results": [], "elsewhere": found,
        "note": "Nothing in this namespace, but another of the person's namespaces has matches: search again with its namespace id (see elsewhere).",
    }))
}

/// The no-argument search: lanes, the overall span, life chapters and counts.
async fn overview(cx: &mut Ctx<'_>) -> R {
    let (all, daily) = journal::split(cx.live_events().await?);
    let counts = lane_counts(&all);
    let lane_rows = cx.lanes_of().await?;
    let lanes = overview_lanes(&lane_rows, &counts);
    let mut starts: Vec<String> = all
        .iter()
        .filter_map(|r| {
            r["sort_start"]
                .as_str()
                .filter(|x| !x.is_empty())
                .map(String::from)
        })
        .collect();
    starts.sort();
    let ends = sorted_ends(&all);
    let note_counts = note_type_counts(cx).await?;
    let today = cx.today().await?;
    let to = if all.iter().any(|r| truthy(&r["ongoing"])) {
        Some(today)
    } else {
        ends.last().cloned()
    };
    let chapters = cx.range(None, None, 8, None).await?;
    let mut out = json!({
        "namespace": cx.ns, "lanes": lanes, "span": {"from": starts.first(), "to": to},
        "chapters": chapters.iter().map(brief).collect::<Vec<_>>(),
        "counts": {
            "events": all.len(),
            "needs_date": all.iter().filter(|r| r["date_status"] == "needs_date").count(),
            "needs_detail": all.iter().filter(|r| truthy(&r["data"]["needs_detail"])).count(),
            "undated": all.iter().filter(|r| !truthy(&r["start_date"])).count(),
            "notes": note_counts,
        },
    });
    if !daily.is_empty() {
        out["counts"]["journal"] = json!(daily.len());
    }
    Ok(out)
}

/// Events per lane, in the order each lane is first seen.
fn lane_counts(all: &[Value]) -> Vec<(String, i64)> {
    let mut counts: Vec<(String, i64)> = vec![];
    for r in all {
        let l = txt(&r["lane"]).to_string();
        match counts.iter_mut().find(|(k, _)| *k == l) {
            Some((_, c)) => *c += 1,
            None => counts.push((l, 1)),
        }
    }
    counts
}

/// The overview's lane list: known lanes with their counts, plus lanes only events name,
/// keeping those with events and the custom ones, sorted by key.
fn overview_lanes(lane_rows: &[Value], counts: &[(String, i64)]) -> Vec<Value> {
    let count_of = |k: &str| {
        counts
            .iter()
            .find(|(l, _)| l == k)
            .map(|(_, c)| *c)
            .unwrap_or(0)
    };
    let mut lanes: Vec<Value> = lane_rows
        .iter()
        .map(|l| {
            let mut o =
                json!({"lane": l["key"], "label": l["label"], "count": count_of(txt(&l["key"]))});
            if truthy(&l["hidden"]) {
                o["hidden"] = json!(true);
            }
            if !truthy(&l["builtin"]) {
                o["custom"] = json!(true);
            }
            o
        })
        .collect();
    for (k, c) in counts {
        if !lane_rows.iter().any(|l| txt(&l["key"]) == k) {
            lanes.push(json!({"lane": k, "label": k, "count": c}));
        }
    }
    lanes.retain(|l| l["count"].as_i64().unwrap_or(0) > 0 || l.get("custom").is_some());
    lanes.sort_by(|x, y| cmp_str(txt(&x["lane"]), txt(&y["lane"])));
    lanes
}

/// The latest date each dated event reaches (its end, else its start), sorted.
fn sorted_ends(all: &[Value]) -> Vec<String> {
    let mut ends: Vec<String> = all
        .iter()
        .filter(|r| truthy(&r["sort_start"]))
        .filter_map(|r| {
            let e = if truthy(&r["end_date"]) {
                bounds(txt(&r["end_date"])).1
            } else {
                bounds(txt(&r["start_date"])).1
            };
            (!e.is_empty()).then_some(e)
        })
        .collect();
    ends.sort();
    ends
}

/// How many live notes there are of each type.
async fn note_type_counts(cx: &mut Ctx<'_>) -> Result<Map<String, Value>, String> {
    let ns = cx.ns;
    let notes = cx.q("select to_jsonb(e) from (select type from public.entry where namespace_id = $1 and kind = 'note' and deleted = false order by id) e", &[&ns]).await?;
    let mut note_counts = Map::new();
    for nt in &notes {
        let c = note_counts
            .get(txt(&nt["type"]))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        note_counts.insert(txt(&nt["type"]).into(), json!(c + 1));
    }
    Ok(note_counts)
}

async fn link(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").unwrap_or("");
    let cur = cx
        .raw(id, false)
        .await?
        .filter(|c| c["kind"] == "event")
        .ok_or_else(|| format!("not found: event {id}"))?;
    let strs = |k: &str| -> Vec<String> {
        a.get(k)
            .and_then(Value::as_array)
            .map(|v| {
                v.iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default()
    };
    let (add, remove) = (strs("add"), strs("remove"));
    // JavaScript: id.slice(0, id.indexOf(':')); with no colon indexOf is -1, which drops the last character.
    let role_of = |i: &str| -> String {
        match i.find(':') {
            Some(p) => i[..p].to_string(),
            None => {
                let mut c: Vec<char> = i.chars().collect();
                c.pop();
                c.into_iter().collect()
            }
        }
    };
    let bad: Vec<String> = add
        .iter()
        .chain(remove.iter())
        .filter(|i| !LINK_ROLES.contains(&role_of(i).as_str()))
        .map(|i| {
            format!(
                "{} isn't a person, place or org id",
                Value::String(i.clone())
            )
        })
        .collect();
    if !bad.is_empty() {
        return Err(format!("Not saved: {}", bad.join("; ")));
    }
    let ns = cx.ns;
    let now = cx.q("select to_jsonb(l) from (select to_id, role from public.link where namespace_id = $1 and from_id = $2 and role in ('person','place','org')) l", &[&ns, &id]).await?;
    let mut links: Vec<Value> = now
        .iter()
        .filter(|l| !remove.iter().any(|r| r == txt(&l["to_id"])))
        .map(|l| json!({"to_id": l["to_id"], "role": l["role"]}))
        .collect();
    for i in &add {
        if !links.iter().any(|l| txt(&l["to_id"]) == i) {
            links.push(json!({"to_id": i, "role": role_of(i)}));
        }
    }
    let mut row = Ctx::saveable(&cur);
    row["source"] = json!(add_source(
        txt(&cur["source"]),
        s(a, "source").unwrap_or("").trim()
    ));
    let roles: Vec<String> = LINK_ROLES.iter().map(|r| r.to_string()).collect();
    let change = cx.save(&row, &json!(links), &roles, s(a, "reason")).await?;
    Ok(done(id, change, json!({})))
}

async fn lanes(cx: &mut Ctx<'_>, a: &Value) -> R {
    let action = s(a, "action").unwrap_or("list");
    let rows = cx.lanes_of().await?;
    let present = |r: &Value| {
        let mut o = json!({"key": r["key"], "label": r["label"], "position": r["position"], "builtin": r["builtin"]});
        if truthy(&r["color"]) {
            o["color"] = r["color"].clone();
        }
        if truthy(&r["hidden"]) {
            o["hidden"] = json!(true);
        }
        o
    };
    let ns = cx.ns;
    if action == "list" {
        let all = cx.live_events().await?;
        let lanes: Vec<Value> = rows
            .iter()
            .map(|r| {
                let events = all.iter().filter(|e| e["lane"] == r["key"]).count();
                merge(present(r), json!({"events": events}))
            })
            .collect();
        return Ok(json!({"namespace": ns, "lanes": lanes}));
    }
    let key = s(a, "key")
        .filter(|k| !k.is_empty())
        .ok_or("Not saved: key is required")?;
    let cur = rows.iter().find(|r| txt(&r["key"]) == key);
    match action {
        "add" => {
            if cur.is_some() {
                return Err(format!("Not saved: lane \"{key}\" already exists here"));
            }
            let label = s(a, "label")
                .filter(|l| !l.is_empty())
                .ok_or("Not saved: label is required for a new lane")?;
            let position = n(a, "position").unwrap_or_else(|| {
                rows.iter()
                    .map(|r| r["position"].as_i64().unwrap_or(0))
                    .max()
                    .unwrap_or(0)
                    + 1
            });
            let color = s(a, "color");
            let hidden = b(a, "hidden").unwrap_or(false);
            cx.q("with i as (insert into public.lane (namespace_id, key, label, color, position, hidden) values ($1, $2, $3, $4, $5::int, $6) returning 1) select to_jsonb(x) from (select count(*) as n from i) x", &[&ns, &key, &label.trim(), &color, &(position as i32), &hidden]).await?;
        }
        _ if cur.is_none() => {
            return Err(format!(
                "not found: lane {key} in this namespace (lanes here: {})",
                rows.iter()
                    .map(|r| txt(&r["key"]))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        "update" => {
            let label = s(a, "label").map(|l| l.trim().to_string());
            let color_given = a.get("color").is_some();
            let color: Option<String> = a.get("color").and_then(Value::as_str).map(String::from);
            let position = n(a, "position").map(|p| p as i32);
            let hidden = b(a, "hidden");
            if label.is_none() && !color_given && position.is_none() && hidden.is_none() {
                return Err(
                    "Not saved: nothing to change: give label, color, position or hidden".into(),
                );
            }
            cx.q("with u as (update public.lane set label = coalesce($3::text, label), color = case when $4::boolean then $5::text else color end, position = coalesce($6::int, position), hidden = coalesce($7::boolean, hidden) where namespace_id = $1 and key = $2 returning 1) select to_jsonb(x) from (select count(*) as n from u) x",
                &[&ns, &key, &label, &color_given, &color, &position, &hidden]).await?;
        }
        _ => {
            cx.q("with d as (delete from public.lane where namespace_id = $1 and key = $2 returning 1) select to_jsonb(x) from (select count(*) as n from d) x", &[&ns, &key]).await?;
        }
    }
    let rows = cx.lanes_of().await?;
    Ok(json!({"namespace": ns, "lanes": rows.iter().map(present).collect::<Vec<_>>()}))
}

/// Every non-deleted note of a namespace, as the page rows open_project reads.
const PROJECT_PAGES: &str = "select id, title, type, body, summary, parent_id, data, updated_at from public.entry where namespace_id = $1 and kind = 'note' and deleted = false";

/// open_project with no project: the top-level projects, each with its open to-do count.
async fn list_projects(cx: &mut Ctx<'_>, pages: &str) -> R {
    let ns = cx.ns;
    let top = cx.q(&format!("select to_jsonb(e) from ({pages} and type = 'project' and parent_id is null order by title) e"), &[&ns]).await?;
    let open = cx
        .notes_of(
            "todo",
            Some(vec!["open".into()]),
            None,
            None,
            false,
            false,
            100,
            None,
        )
        .await?;
    let mut projects = vec![];
    for p in &top {
        let pid = txt(&p["id"]).to_string();
        let has_rules = !cx
            .role_notes(std::slice::from_ref(&pid), "rules")
            .await?
            .is_empty();
        projects.push(json!({"id": p["id"], "name": p["title"], "open_todos": open.iter().filter(|t| t["parent"]["id"] == p["id"]).count(), "has_rules": has_rules}));
    }
    Ok(
        json!({"projects": projects, "next": "Call open_project with one of these ids to see its rules, to-dos, log and decisions."}),
    )
}

enum Found {
    One(Value),
    /// Several pages match the name: the answer to give the caller.
    Ambiguous(Value),
}

/// The project page for an id or a name (a name matches case-insensitively, exactly or when it is the only match).
async fn find_project(cx: &mut Ctx<'_>, pages: &str, project: &str) -> Result<Found, String> {
    let ns = cx.ns;
    let mut proj = cx
        .q(
            &format!("select to_jsonb(e) from ({pages} and id = $2) e"),
            &[&ns, &project],
        )
        .await?
        .into_iter()
        .next();
    if proj.is_none() {
        let pat = format!("%{}%", project.replace(['%', '_'], " "));
        let want = project.trim().to_lowercase();
        // an exact name comes first, so the limit never cuts it off; then by title, so the answer is the same every time
        let found = cx.q(&format!("select to_jsonb(e) from ({pages} and type in ('project','topic','goal') and (title ilike $2 or lower(title) = $3) order by lower(title) = $3 desc, title, id limit 6) e"), &[&ns, &pat, &want]).await?;
        let exact: Vec<&Value> = found
            .iter()
            .filter(|p| txt(&p["title"]).to_lowercase() == want)
            .collect();
        if exact.len() == 1 {
            proj = Some(exact[0].clone());
        } else if found.len() == 1 {
            proj = Some(found[0].clone());
        } else if !found.is_empty() {
            return Ok(Found::Ambiguous(
                json!({"ambiguous": found.iter().map(|p| json!({"id": p["id"], "name": p["title"], "kind": p["type"]})).collect::<Vec<_>>(), "next": "Call open_project again with the id of the right one."}),
            ));
        } else {
            return Err(format!("not found: project {project}"));
        }
    }
    Ok(Found::One(proj.unwrap()))
}

async fn open_project(cx: &mut Ctx<'_>, a: &Value) -> R {
    if !cx.plan_allows("project").await? {
        return Err(NOT_ON_PLAN.into());
    }
    let ns = cx.ns;
    let pages = PROJECT_PAGES;
    let Some(project) = s(a, "project") else {
        return list_projects(cx, pages).await;
    };
    let proj = match find_project(cx, pages, project).await? {
        Found::One(p) => p,
        Found::Ambiguous(answer) => return Ok(answer),
    };
    let pid = txt(&proj["id"]).to_string();
    let chain = cx.chain_of(&pid).await?;
    let rules = cx.rules_for(&pid, Some(chain.clone())).await?;
    let kids = cx
        .q(
            &format!("select to_jsonb(e) from ({pages} and parent_id = $2 order by id) e"),
            &[&ns, &pid],
        )
        .await?;
    let log_chars = n(a, "log_chars").unwrap_or(2500) as usize;
    let today = cx.today().await?;
    let todos = cx
        .notes_of(
            "todo",
            Some(vec!["open".into(), "in_progress".into()]),
            Some(&pid),
            None,
            false,
            false,
            100,
            None,
        )
        .await?;
    let mut out = json!({
        "project": project_card(&proj, &chain),
        "rules": if rules.is_empty() { json!("none yet") } else { json!(rules.iter().map(|r| json!({"id": r["id"], "from": r["from"], "rules": r["detail"]})).collect::<Vec<_>>()) },
        "ready": open_todo_rows(&todos, false, &today),
        "blocked": open_todo_rows(&todos, true, &today),
        "log": tail_notes(&with_role(&kids, "log"), log_chars),
        "decisions": tail_notes(&with_role(&kids, "decisions"), log_chars),
    });
    add_project_extras(&mut out, &proj, &kids, &todos, log_chars);
    let mut later: Vec<Value> = todos
        .iter()
        .filter(|t| t["status"] == "open" && !is_blocked(t) && starts_after(t, &today))
        .map(task_row)
        .collect();
    later.sort_by(|x, y| txt(&x["start"]).cmp(txt(&y["start"])));
    if !later.is_empty() {
        out["starts_later"] = json!(later);
    }
    Ok(out)
}

/// The project itself, with the projects it sits inside when it is nested.
fn project_card(proj: &Value, chain: &[Value]) -> Value {
    let mut project_o = json!({"id": proj["id"], "name": proj["title"], "kind": proj["type"], "detail": proj["body"]});
    if chain.len() > 1 {
        project_o["inside"] = json!(
            chain[1..]
                .iter()
                .map(|p| json!({"id": p["id"], "name": p["title"]}))
                .collect::<Vec<_>>()
        );
    }
    project_o
}

/// A project's child pages that hold the given role (rules, log, decisions, scratch).
fn with_role<'a>(kids: &'a [Value], role: &str) -> Vec<&'a Value> {
    kids.iter()
        .filter(|k| k["data"]["subkind"] == role)
        .collect()
}

/// The end of each role note, cut to about `log_chars` characters.
fn tail_notes(rows: &[&Value], log_chars: usize) -> Vec<Value> {
    rows.iter()
        .map(|nn| {
            let (t, cut) = tail_text(nn["body"].as_str(), log_chars);
            let mut o = json!({"id": nn["id"], "name": nn["title"], "updated": nn["updated_at"]});
            if cut {
                o["earlier_cut"] = json!(true);
            }
            o["text"] = json!(t);
            o
        })
        .collect()
}

/// The open to-dos that are ready (`blocked` false) or wait on others (`blocked` true).
/// Open to-dos that wait on another (blocked), or that can be started today (not blocked, no start date after today).
fn open_todo_rows(todos: &[Value], blocked: bool, today: &str) -> Vec<Value> {
    todos
        .iter()
        .filter(|t| t["status"] == "open" && is_blocked(t) == blocked)
        .filter(|t| blocked || !starts_after(t, today))
        .map(task_row)
        .collect()
}

fn is_blocked(t: &Value) -> bool {
    t["blocked_by"].as_array().is_some_and(|x| !x.is_empty())
}

/// The parts of the open_project answer that only show when there is something in them:
/// work in progress, scratch notes, plain pages and the role notes still missing.
fn add_project_extras(
    out: &mut Value,
    proj: &Value,
    kids: &[Value],
    todos: &[Value],
    log_chars: usize,
) {
    let plain: Vec<&Value> = kids
        .iter()
        .filter(|k| k["type"] != "todo" && !PROJECT_ROLES.contains(&txt(&k["data"]["subkind"])))
        .collect();
    let missing: Vec<&str> = ["rules", "log", "decisions"]
        .into_iter()
        .filter(|r| with_role(kids, r).is_empty())
        .collect();
    if todos.iter().any(|t| t["status"] == "in_progress") {
        // Hosted puts it before ready; the key order of the answer is not part of the contract.
        out["in_progress"] = json!(
            todos
                .iter()
                .filter(|t| t["status"] == "in_progress")
                .map(task_row)
                .collect::<Vec<_>>()
        );
    }
    let scratch = with_role(kids, "scratch");
    if !scratch.is_empty() {
        out["scratch"] = json!(tail_notes(&scratch, log_chars));
    }
    out["pages"] = json!(
        plain
            .iter()
            .map(|k| json!({"id": k["id"], "name": k["title"], "kind": k["type"]}))
            .collect::<Vec<_>>()
    );
    if !missing.is_empty() {
        out["setup"] = json!(format!(
            "No {} note in this project yet. When there is something to record, add kind=note, subkind=<role>, parent_id={}, name e.g. \"{}: {}\", then keep it current with update append (one dated line per entry, newest last).",
            missing.join(", "),
            txt(&proj["id"]),
            txt(&proj["title"]),
            missing[0]
        ));
    }
}

async fn claim_task(cx: &mut Ctx<'_>, a: &Value) -> R {
    if !cx.plan_allows("todo").await? {
        return Err(NOT_ON_PLAN.into());
    }
    let id = s(a, "id").unwrap_or("");
    let ns = cx.ns;
    // named after the client that connected (cursor-3, claude-5); agent-N when it did not say
    let word = crate::mcp::session_client(cx.session.as_deref()).unwrap_or("agent");
    let by = Some(match n(a, "n") {
        Some(k) => format!("{word}-{k}"),
        None => format!("{word}-"),
    });
    let reason = s(a, "reason");
    let r = cx
        .q(
            "select to_jsonb(public.claim_todo($1, $2, $3, $4))",
            &[&ns, &id, &by.as_deref(), &reason],
        )
        .await?;
    let mut o = obj(r.first().ok_or_else(|| format!("not found: to-do {id}"))?);
    let change = o.shift_remove("change");
    let mut out = json!({"id": id});
    for (k, v) in o {
        out[k] = v;
    }
    if let Some(c) = change.filter(truthy) {
        out["change"] = c;
    }
    Ok(out)
}

async fn whats_next(cx: &mut Ctx<'_>, a: &Value) -> R {
    if !cx.plan_allows("todo").await? {
        return Ok(json!({"note": NOT_ON_PLAN}));
    }
    let days = n(a, "days").unwrap_or(14);
    let limit = n(a, "limit").unwrap_or(15) as usize;
    let assignee = s(a, "assignee");
    let today = cx.today().await?;
    let horizon = cx.date_in_days(days).await?;
    let open = cx.todos_with_status("open", assignee).await?;
    let expired = cx.todos_with_status("expired", assignee).await?;
    let taken = cx.todos_with_status("in_progress", assignee).await?;
    let overdue: Vec<&Value> = open
        .iter()
        .filter(|r| due_of(r).is_some_and(|d| bounds(&d).1 < today))
        .collect();
    let soon: Vec<&Value> = open
        .iter()
        .filter(|r| due_of(r).is_some_and(|d| bounds(&d).1 >= today && bounds(&d).0 <= horizon))
        .collect();
    let free: Vec<&Value> = open
        .iter()
        .filter(|r| r["blocked_by"].as_array().is_none_or(|x| x.is_empty()))
        .collect();
    let (mut later, ready): (Vec<&Value>, Vec<&Value>) =
        free.into_iter().partition(|r| starts_after(r, &today));
    later.sort_by(|x, y| txt(&x["start"]).cmp(txt(&y["start"])));
    let mut out = json!({"today": today});
    if !overdue.is_empty() {
        out["overdue"] = json!(first_tasks(&overdue, limit));
    }
    if !taken.is_empty() {
        out["in_progress"] = json!(in_progress_rows(&taken, limit));
    }
    out["due_soon"] = json!(first_tasks(&soon, limit));
    out["ready_now"] = json!(first_tasks(&ready, limit));
    if !later.is_empty() {
        out["starts_later"] = json!(first_tasks(&later, limit));
    }
    out["coming_up"] = json!(coming_up(&open, limit));
    out["needs_cleanup"] = needs_cleanup(&expired);
    out["totals"] = json!({"open": open.len(), "in_progress": taken.len(), "ready": ready.len(), "expired": expired.len()});
    if open.len() >= 100 {
        out["note"] = json!("Showing the first 100 open to-dos; narrow with assignee.");
    }
    Ok(out)
}

impl Ctx<'_> {
    /// Up to 100 to-dos in one status, as `list_notes` gives them.
    async fn todos_with_status(
        &mut self,
        status: &str,
        assignee: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        self.notes_of(
            "todo",
            Some(vec![status.into()]),
            None,
            assignee,
            false,
            false,
            100,
            None,
        )
        .await
    }

    /// The UTC date `days` from today, as YYYY-MM-DD.
    async fn date_in_days(&mut self, days: i64) -> Result<String, String> {
        Ok(txt(&self
            .q(
                "select to_jsonb(to_char(((now() at time zone 'utc')::date + $1::int), 'YYYY-MM-DD'))",
                &[&(days as i32)],
            )
            .await?[0])
        .to_string())
    }
}

/// True when a to-do has a start date after `today` (a start of only a year or a month counts from its first day).
fn starts_after(r: &Value, today: &str) -> bool {
    r["start"]
        .as_str()
        .is_some_and(|st| !st.is_empty() && st > today)
}

/// A to-do's due date, when it has one.
fn due_of(r: &Value) -> Option<String> {
    r["due"]
        .as_str()
        .filter(|d| !d.is_empty())
        .map(String::from)
}

/// The first `limit` tasks, shown as task rows.
fn first_tasks(rows: &[&Value], limit: usize) -> Vec<Value> {
    rows.iter().take(limit).map(|r| task_row(r)).collect()
}

/// The first `limit` claimed tasks, marked stale when their claim is.
fn in_progress_rows(taken: &[Value], limit: usize) -> Vec<Value> {
    taken
        .iter()
        .take(limit)
        .map(|r| {
            let mut o = task_row(r);
            if r["claimed"]["stale"] == true {
                o["stale"] = json!(true);
            }
            o
        })
        .collect()
}

/// Tasks under an event, grouped by that event in the order the events first appear.
fn by_event(rows: &[Value]) -> Vec<Value> {
    let mut groups: Vec<Value> = vec![];
    for r in rows.iter().filter(|x| x["parent"]["kind"] == "event") {
        let pid = &r["parent"]["id"];
        match groups.iter_mut().find(|g| g["event"]["id"] == *pid) {
            Some(g) => g["tasks"].as_array_mut().unwrap().push(task_row(r)),
            None => groups.push(json!({"event": r["parent"], "tasks": [task_row(r)]})),
        }
    }
    groups
}

/// Open tasks grouped by event, earliest event first (undated last), at most `limit` events.
fn coming_up(open: &[Value], limit: usize) -> Vec<Value> {
    let mut coming = by_event(open);
    coming.sort_by(|x, y| {
        let (sx, sy) = (
            x["event"]["start"].as_str().unwrap_or("9999"),
            y["event"]["start"].as_str().unwrap_or("9999"),
        );
        if sx < sy {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    coming.truncate(limit);
    coming
}

/// To-dos of past events that were never closed, grouped by event, with what to ask the person.
fn needs_cleanup(expired: &[Value]) -> Value {
    if expired.is_empty() {
        json!({"count": 0})
    } else {
        json!({"count": expired.len(),
            "for_the_person": "These tasks belong to events that have passed and were never marked done. They are kept, not deleted. Ask what to do with them: mark done, move the due date or the event, archive, or delete. Offer to go event by event.",
            "events": by_event(expired)})
    }
}

// -- add and update -------------------------------------------------------------------------------------------------------

const FROM_WHO: &str = "from-assistant";
const JOURNAL_IS_AN_EVENT: &str =
    "importance 0 is for journal entries, which are events; a note's is 1 to 10";

fn problems_err(p: Vec<String>) -> String {
    format!("Not saved: {}", p.join("; "))
}

/// `[a, b, c].join(' ')` in JavaScript: missing values read as empty text.
fn join_text(parts: &[&Value]) -> String {
    parts
        .iter()
        .map(|v| match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            o => o.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The four characters appended to an id that is taken. `MEMR_TEST_RAND=1` makes them a counter (`r001`, `r002`, ...) so the
/// parity replay can mask them the way the recorded hosted transcripts do; never set it outside tests.
fn rand4() -> String {
    static COUNTER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    if std::env::var_os("MEMR_TEST_RAND").is_some() {
        let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        return format!("r{n:03x}");
    }
    uuid::Uuid::new_v4().simple().to_string()[..4].to_string()
}

/// Viewer links inside markdown: `[Name](#entity=person:x)` or `[Title](#event=ev:y)`, in order of first appearance.
fn viewer_links(md: &Value) -> Vec<String> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"\]\(#(?:entity|event)=([^)\s]+)\)").unwrap());
    let mut out: Vec<String> = vec![];
    for c in re.captures_iter(md.as_str().unwrap_or("")) {
        let id = percent_decode(&c[1]);
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Some(v) = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn str_list(a: &Value, k: &str) -> Option<Vec<String>> {
    a.get(k).and_then(Value::as_array).map(|v| {
        v.iter()
            .filter_map(|x| x.as_str().map(String::from))
            .collect()
    })
}

impl Ctx<'_> {
    /// An id that is free (deleted entries keep theirs, renamed ones their old ids): `base`, or with a short random suffix while taken.
    async fn free(&mut self, base: &str) -> Result<String, String> {
        let mut id = base.to_string();
        while self.raw(&id, true).await?.is_some() || self.current_id(&id).await? != id {
            id = format!("{base}-{}", rand4());
        }
        Ok(id)
    }

    /// A task under a ranged event (several days) needs a due date the person chose, so ask.
    async fn needs_due_question(
        &mut self,
        parent: Option<&str>,
        todo: Option<&str>,
    ) -> Result<Option<String>, String> {
        let Some(pid) = parent.filter(|p| !p.is_empty()) else {
            return Ok(None);
        };
        let Some(p) = self.raw(pid, false).await? else {
            return Ok(None);
        };
        if p["kind"] != "event" || !truthy(&p["end_date"]) || p["end_date"] == p["start_date"] {
            return Ok(None);
        }
        Ok(Some(format!(
            "\"{}\" spans {} to {}. Ask the person which day {} is due (the start {}, the end {}, or a day before it), then pass due.",
            txt(&p["title"]),
            txt(&p["start_date"]),
            txt(&p["end_date"]),
            if todo.is_some() {
                "this task"
            } else {
                "the task"
            },
            txt(&p["start_date"]),
            txt(&p["end_date"])
        )))
    }

    /// `done()` plus any [[links]] in the entry's text that match nothing yet.
    async fn done_with_links(
        &mut self,
        id: &str,
        change: Option<i64>,
        extra: Value,
    ) -> Result<Value, String> {
        let ns = self.ns;
        let un = self
            .q(
                "select to_jsonb(public.unresolved_links($1, $2))",
                &[&ns, &id],
            )
            .await?;
        let un = or(&un[0], json!([]));
        let mut extra = extra;
        if un.as_array().is_some_and(|a| !a.is_empty()) {
            extra["unresolved_links"] = un;
        }
        Ok(done(id, change, extra))
    }

    async fn now_iso(&mut self) -> Result<String, String> {
        Ok(txt(&self.q("select to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", &[]).await?[0]).to_string())
    }

    /// Now to the minute, in UTC and saying so: `2026-12-14 14:05 UTC`. Log and decision lines start with it, so a day's lines
    /// keep their order and a reader can show them in their own time zone.
    async fn stamp(&mut self) -> Result<String, String> {
        Ok(txt(&self
            .q(
                "select to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI \"UTC\"'))",
                &[],
            )
            .await?[0])
        .to_string())
    }

    /// The stamp an update's `at` asks for its lines and a to-do's completion (see [`crate::backdate`]): None without
    /// one; refused when there is nothing to stamp, when it is not a date or a date and time, or when it is after now.
    async fn log_at(&mut self, a: &Value, stamps: bool) -> Result<Option<String>, String> {
        if !truthy(&a["at"]) {
            return Ok(None);
        }
        if !stamps {
            return Err(problems_err(vec![
                "at goes with log, decision, result or status done".into(),
            ]));
        }
        let now = self.stamp().await?;
        crate::backdate::stamp_for(&a["at"], &now).map_err(|e| problems_err(vec![e]))
    }

    /// Add one dated, attributed line to a project's log or decisions note, creating the note when it has none: stamped
    /// now and added at the end, or stamped `at` and filed in date order.
    async fn append_role_line(
        &mut self,
        project: &Value,
        role: &str,
        text_: &str,
        (by, at): (&str, Option<&str>),
        reason: Option<&str>,
    ) -> Result<(String, Option<i64>), String> {
        static WS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let ws = WS.get_or_init(|| regex::Regex::new(r"\s*\n\s*").unwrap());
        let stamp = match at {
            Some(at) => at.to_string(),
            None => self.stamp().await?,
        };
        let line = format!("{stamp} ({by}): {}", ws.replace_all(text_.trim(), " "));
        let problems = memr_core::text::common_problems(Some(false), None, &line);
        if !problems.is_empty() {
            return Err(problems_err(problems));
        }
        let pid = txt(&project["id"]).to_string();
        if let Some(note) = self
            .role_notes(std::slice::from_ref(&pid), role)
            .await?
            .first()
        {
            let nid = txt(&note["id"]).to_string();
            let row = self
                .raw(&nid, false)
                .await?
                .ok_or_else(|| format!("not found: entry {nid}"))?;
            let body = txt(&row["body"]).to_string();
            let mut next = Ctx::saveable(&row);
            next["body"] = json!(crate::backdate::file_line(&body, &line));
            return Ok((nid, self.save(&next, &json!([]), &[], reason).await?));
        }
        let id = self
            .free(&format!(
                "note:{}",
                memr_core::text::slug(&format!("{} {role}", txt(&project["title"])))
            ))
            .await?;
        let change = self.save(&json!({
            "id": id, "kind": "note", "type": "note", "title": format!("{}: {role}", txt(&project["title"])), "body": line,
            "data": {"subkind": role}, "importance": 5, "confidence": "confirmed", "source": FROM_WHO, "sensitive": false,
            "date_status": "needs_date", "parent_id": project["id"],
        }), &json!([]), &[], reason).await?;
        Ok((id, change))
    }
}

/// The links and roles for a note save: blocked_by, only when given.
fn note_links(blocked_by: Option<Vec<String>>) -> (Value, Vec<String>) {
    match blocked_by {
        None => (json!([]), vec![]),
        Some(b) => (
            json!(
                b.iter()
                    .map(|t| json!({"to_id": t, "role": "blocked_by"}))
                    .collect::<Vec<_>>()
            ),
            vec!["blocked_by".into()],
        ),
    }
}

/// Check the image first (a bad one refuses the whole add), add, then attach the picture; the entry is already saved by then,
/// so a failure to store the file is reported next to it instead of undoing it.
pub(crate) async fn add(cx: &mut Ctx<'_>, a: &Value) -> R {
    let img = match s(a, "image_base64") {
        Some(b64) => Some(crate::pictures::read_image(b64).map_err(|e| problems_err(vec![e]))?),
        None => None,
    };
    let mut result = add_entry(cx, a).await?;
    if let Some(img) = img {
        let id = txt(&result["id"]).to_string();
        match store_picture(cx, &id, img, s(a, "reason")).await {
            Ok((_, picture)) => result["picture"] = picture,
            Err(why) => {
                result["picture_error"] = json!(format!(
                    "the entry was saved but its picture was not: {why}. Try set_picture."
                ))
            }
        }
    }
    Ok(result)
}

/// Store the file, shrunk when it is big, and point the entry at it (one change). The entry must exist.
async fn store_picture(
    cx: &mut Ctx<'_>,
    id: &str,
    img: (Vec<u8>, &'static str),
    reason: Option<&str>,
) -> Result<(Option<i64>, Value), String> {
    let cur = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    let store = cx
        .pictures
        .ok_or("the picture could not be stored: this install has no picture storage")?;
    let (bytes, mime) = crate::shrink::for_storage(img.0, img.1)
        .await
        .map_err(|e| problems_err(vec![e]))?;
    let path = format!(
        "{}/{id}/{}.{}",
        cx.ns,
        uuid::Uuid::new_v4(),
        crate::pictures::extension(mime)
    );
    store
        .put(&path, &bytes, mime)
        .await
        .map_err(|e| format!("the picture could not be stored: {e}"))?;
    let mut row = Ctx::saveable(&cur);
    let mut data = obj(&row["data"]);
    data.insert(
        "picture".into(),
        json!({"path": path, "mime": mime, "bytes": bytes.len()}),
    );
    row["data"] = Value::Object(data);
    let change = cx.save(&row, &Value::Null, &[], reason).await?;
    let picture = crate::pictures::show(cx.pictures, &row["data"]).unwrap_or(Value::Null);
    Ok((change, picture))
}

/// The web app's "add a picture": any size the app allows (it shrinks big ones first), its type read from the bytes.
pub(crate) async fn set_picture_bytes(
    cx: &mut Ctx<'_>,
    id: &str,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let Some(mime) = crate::pictures::sniff_image(&bytes) else {
        return Err(problems_err(vec![
            "the image must be a JPEG, PNG, WebP or GIF file (other types, SVG included, are not accepted)".into(),
        ]));
    };
    store_picture(cx, id, (bytes, mime), None).await.map(|_| ())
}

/// The web app's "remove the picture".
pub(crate) async fn remove_picture_of(cx: &mut Ctx<'_>, id: &str) -> Result<(), String> {
    remove_picture(cx, &json!({"id": id})).await.map(|_| ())
}

async fn set_picture(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").unwrap_or("");
    let cur = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    let kind = if cur["kind"] == "note" {
        txt(&cur["type"]).to_string()
    } else {
        "event".into()
    };
    if !cx.plan_allows(&kind).await? {
        return Err(NOT_ON_PLAN.into());
    }
    let img = crate::pictures::read_image(s(a, "image_base64").unwrap_or(""))
        .map_err(|e| problems_err(vec![e]))?;
    let (change, picture) = store_picture(cx, id, img, s(a, "reason")).await?;
    Ok(done(id, change, json!({"picture": picture})))
}

async fn remove_picture(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").unwrap_or("");
    let cur = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    if crate::pictures::pointer_of(&cur["data"]).is_none() {
        return Ok(json!({"id": id, "note": "this entry has no picture"}));
    }
    let mut row = Ctx::saveable(&cur);
    let mut data = obj(&row["data"]);
    data.shift_remove("picture");
    row["data"] = Value::Object(data);
    let change = cx.save(&row, &Value::Null, &[], s(a, "reason")).await?;
    Ok(done(id, change, json!({})))
}

async fn add_entry(cx: &mut Ctx<'_>, a: &Value) -> R {
    if s(a, "kind") == Some("event") {
        add_event(cx, a).await
    } else {
        add_note(cx, a).await
    }
}

/// Everything but an event: a person, place, org, note, to-do and the rest.
async fn add_note(cx: &mut Ctx<'_>, a: &Value) -> R {
    let kind = s(a, "kind").unwrap_or("");
    let sensitive = b(a, "sensitive").unwrap_or(false);
    let reason = s(a, "reason");
    let name = s(a, "name")
        .filter(|x| !x.is_empty())
        .ok_or_else(|| problems_err(vec!["name is required".into()]))?;
    let blocked_by = str_list(a, "blocked_by");
    check_new_note(cx, a, kind, sensitive, blocked_by.as_deref()).await?;
    // a to-do with a lane is drawn on the timeline; other notes have none (a lane given for one is left out, as before)
    let lane = match a.get("lane") {
        Some(l) if kind == "todo" => cx.todo_lane(l).await?,
        _ => None,
    };
    let id = new_note_id(cx, kind, name).await?;
    let data = new_note_data(a, kind);
    let mut row = json!({
        "id": id, "kind": "note", "type": kind, "title": name.trim(), "body": s(a, "detail").unwrap_or(""), "data": data,
        "importance": n(a, "importance").unwrap_or(6), "confidence": s(a, "confidence").unwrap_or("confirmed"),
        "source": s(a, "source").map(str::trim).filter(|x| !x.is_empty()).unwrap_or(FROM_WHO), "sensitive": sensitive,
        "date_status": "needs_date", "parent_id": s(a, "parent_id").or(s(a, "project")), "lane": lane,
    });
    if let Some(p) = b(a, "private") {
        row["private"] = json!(p);
    }
    let (links, roles) = note_links(blocked_by);
    let change = cx.save(&row, &links, &roles, reason).await?;
    let mut out = cx.done_with_links(&id, change, json!({})).await?;
    out = merge(out, cx.rules_echo(&id).await?);
    Ok(out)
}

/// Refuse a new note that can't be added as given: blockers on something that isn't a to-do,
/// a to-do that must ask for its due date first, or text that breaks the common rules.
async fn check_new_note(
    cx: &mut Ctx<'_>,
    a: &Value,
    kind: &str,
    sensitive: bool,
    blocked_by: Option<&[String]>,
) -> Result<(), String> {
    use memr_core::text::common_problems;
    if n(a, "importance") == Some(0) {
        return Err(problems_err(vec![JOURNAL_IS_AN_EVENT.into()]));
    }
    if blocked_by.is_some_and(|v| !v.is_empty()) && kind != "todo" {
        return Err(problems_err(vec![
            "only a to-do can be blocked by other to-dos".into(),
        ]));
    }
    if kind == "todo"
        && !truthy(&a["due"])
        && let Some(ask) = cx
            .needs_due_question(s(a, "parent_id").or(s(a, "project")), None)
            .await?
    {
        return Err(problems_err(vec![ask]));
    }
    let problems = common_problems(
        Some(sensitive),
        None,
        &join_text(&[&a["name"], &a["detail"], &a["source"]]),
    );
    if !problems.is_empty() {
        return Err(problems_err(problems));
    }
    Ok(())
}

/// The id for a new note: its kind and slugged name, made unique unless it is a person, place or org.
async fn new_note_id(cx: &mut Ctx<'_>, kind: &str, name: &str) -> Result<String, String> {
    use memr_core::text::slug;
    let id = format!("{kind}:{}", slug(name));
    // Two to-dos can share a name; only people, places and orgs must be unique (a deleted one comes back).
    if !LINK_ROLES.contains(&kind) {
        return cx.free(&id).await;
    }
    if let Some(existing) = cx.raw(&id, false).await? {
        return Err(problems_err(vec![format!(
            "already exists as {id} ({}); update it instead",
            txt(&existing["title"])
        )]));
    }
    // Free, unless it is the old id of one that was renamed.
    cx.free(&id).await
}

/// The data fields a new note takes from the arguments; a to-do always gets a status.
fn new_note_data(a: &Value, kind: &str) -> Map<String, Value> {
    let mut data = Map::new();
    if let Some(v) = s(a, "subkind").filter(|v| !v.is_empty()) {
        data.insert("subkind".into(), json!(v));
    }
    if truthy(&a["tags"]) {
        data.insert("tags".into(), a["tags"].clone());
    }
    if let Some(v) = s(a, "due").filter(|v| !v.is_empty()) {
        data.insert("due".into(), json!(v));
    }
    // a to-do's start: the day it can be started (not ready before then)
    if let Some(v) = s(a, "start").filter(|v| !v.is_empty() && kind == "todo") {
        data.insert("start".into(), json!(v));
    }
    if let Some(v) = s(a, "assignee").filter(|v| !v.is_empty()) {
        data.insert("assignee".into(), json!(v.trim().to_lowercase()));
    }
    if a.get("embed").is_some_and(|v| !v.is_null()) {
        data.insert("embed".into(), a["embed"].clone());
    }
    if s(a, "status").is_some() || kind == "todo" {
        data.insert("status".into(), json!(s(a, "status").unwrap_or("open")));
    }
    data
}

async fn add_event(cx: &mut Ctx<'_>, a: &Value) -> R {
    use memr_core::text::slug;
    let reason = s(a, "reason");
    let (mut row, links) = event_row(a).map_err(problems_err)?;
    let title = txt(&row["title"]).to_string();
    let ns = cx.ns;
    // a journal entry is a line of its day, not a twin of an event with the same words
    let similar = if journal::is_journal(&row) {
        vec![]
    } else {
        cx.q("select to_jsonb(r) from public.search_entries(array[$1]::uuid[], $2::text, 'event', null, null, null, null, null, 3, null) r", &[&ns, &title]).await?
    };
    let id = cx
        .free(&format!(
            "ev:{}",
            slug(&format!("{} {title}", s(a, "start").unwrap_or("undated")))
        ))
        .await?;
    row["id"] = json!(id);
    let roles: Vec<String> = LINK_ROLES.iter().map(|r| r.to_string()).collect();
    let change = cx.save(&row, &json!(links), &roles, reason).await?;
    let extra = if similar.is_empty() {
        json!({})
    } else {
        json!({"similar": similar.iter().map(|e| json!({"id": e["id"], "title": e["title"], "start": e["start"]})).collect::<Vec<_>>()})
    };
    cx.done_with_links(&id, change, extra).await
}

/// The most events one add_events call takes.
const MAX_EVENTS: usize = 500;

/// Event fields an update compares: when none of them differ (and no links are given), the event is left as it is.
const EVENT_FIELDS: [&str; 17] = [
    "type",
    "lane",
    "title",
    "summary",
    "body",
    "importance",
    "start_date",
    "start_prec",
    "end_date",
    "end_prec",
    "ongoing",
    "date_status",
    "parent_id",
    "confidence",
    "source",
    "sensitive",
    "data",
];

/// A caller's own id for an event: ev: and then lowercase letters, digits, dots, dashes and underscores.
fn good_event_id(id: &str) -> bool {
    id.strip_prefix("ev:").is_some_and(|rest| {
        !rest.is_empty()
            && rest.len() <= 200
            && rest
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && rest.chars().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_')
            })
    })
}

/// One event of an add_events list, ready to save: its row (id set), its links (null: leave them as they are), and
/// whether it is added, updated or unchanged.
struct Listed {
    row: Value,
    links: Value,
    verdict: &'static str,
}

/// Many events in one call and one transaction: each is checked as add checks one, and if any is refused nothing is
/// saved. An event may bring its own id (ev:...): an id that exists is updated in place, or left alone when nothing
/// changed, so running the same list again adds nothing twice.
async fn add_events(cx: &mut Ctx<'_>, a: &Value) -> R {
    let list = a
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if list.is_empty() || list.len() > MAX_EVENTS {
        return Err(problems_err(vec![format!(
            "events must list 1 to {MAX_EVENTS} events"
        )]));
    }
    if !cx.plan_allows("event").await? {
        return Err(NOT_ON_PLAN.into());
    }
    let mut problems: Vec<String> = vec![];
    let mut taken: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut listed: Vec<Listed> = vec![];
    for (i, e) in list.iter().enumerate() {
        let label = match s(e, "id") {
            Some(id) => format!("event {} ({id})", i + 1),
            None => format!("event {}", i + 1),
        };
        match list_event(cx, e, &taken).await? {
            Ok(l) => {
                taken.insert(txt(&l.row["id"]).to_string());
                listed.push(l);
            }
            Err(p) => problems.push(format!("{label}: {p}")),
        }
    }
    if !problems.is_empty() {
        let n = problems.len();
        problems.truncate(20);
        if n > 20 {
            problems.push(format!("and {} more", n - 20));
        }
        return Err(format!("Nothing was saved. {}", problems.join("; ")));
    }
    let saves: Vec<(Value, Value)> = listed
        .iter()
        .filter(|l| l.verdict != "unchanged")
        .map(|l| (l.row.clone(), l.links.clone()))
        .collect();
    let roles: Vec<String> = LINK_ROLES.iter().map(|r| r.to_string()).collect();
    let changes = cx
        .pg
        .save_entries(cx.user, cx.ns, &saves, &roles, s(a, "reason"))
        .await
        .map_err(|e| format!("Nothing was saved. {e}"))?;
    let count = |v: &str| listed.iter().filter(|l| l.verdict == v).count();
    let numbers: Vec<i64> = changes.iter().flatten().copied().collect();
    let mut out = json!({
        "added": count("added"), "updated": count("updated"), "unchanged": count("unchanged"),
        "ids": listed.iter().map(|l| json!({"id": l.row["id"], "result": l.verdict})).collect::<Vec<_>>(),
    });
    if let (Some(first), Some(last)) = (numbers.iter().min(), numbers.iter().max()) {
        out["changes"] = json!(format!("{first}-{last}"));
    }
    Ok(out)
}

/// One event of the list as it would be saved, or (inner error) the problem with it.
async fn list_event(
    cx: &mut Ctx<'_>,
    e: &Value,
    taken: &std::collections::HashSet<String>,
) -> Result<Result<Listed, String>, String> {
    use memr_core::text::slug;
    let (mut row, links) = match event_row(e) {
        Ok(r) => r,
        Err(p) => return Ok(Err(p.join("; "))),
    };
    let given_links = ["person_ids", "place_ids", "org_ids"]
        .iter()
        .any(|k| e.get(*k).is_some());
    let links = if given_links {
        json!(links)
    } else {
        Value::Null
    };
    let (id, verdict) = match s(e, "id") {
        Some(id) if !good_event_id(id) => {
            return Ok(Err(
                "id must be ev: then lowercase letters, digits, dots, dashes or underscores".into(),
            ));
        }
        Some(id) if taken.contains(id) => return Ok(Err("the id is given twice".into())),
        Some(id) => match cx.raw(id, true).await? {
            Some(cur) if cur["kind"] != "event" => {
                return Ok(Err("the id belongs to a note, not an event".into()));
            }
            Some(cur) => {
                let same =
                    merge_kept_data(&cur, &mut row) && !given_links && e.get("private").is_none();
                (id.to_string(), if same { "unchanged" } else { "updated" })
            }
            None => {
                let now = cx.current_id(id).await?;
                if now != id {
                    return Ok(Err(format!("the id was renamed; use {now}")));
                }
                (id.to_string(), "added")
            }
        },
        None => {
            let base = format!(
                "ev:{}",
                slug(&format!(
                    "{} {}",
                    s(e, "start").unwrap_or("undated"),
                    txt(&row["title"])
                ))
            );
            let mut id = cx.free(&base).await?;
            while taken.contains(&id) {
                id = cx.free(&format!("{base}-{}", taken.len())).await?;
            }
            (id, "added")
        }
    };
    row["id"] = json!(id);
    Ok(Ok(Listed {
        row,
        links,
        verdict,
    }))
}

/// Give an update what the stored event keeps beside its spans (a picture, say), and say whether nothing differs.
fn merge_kept_data(cur: &Value, row: &mut Value) -> bool {
    let mut data = obj(&cur["data"]);
    data.shift_remove("spans");
    for (k, v) in obj(&row["data"]) {
        data.insert(k, v);
    }
    row["data"] = Value::Object(data);
    cur["deleted"] != json!(true) && EVENT_FIELDS.iter().all(|f| same_value(&cur[*f], &row[*f]))
}

/// Two stored values that mean the same: null and an empty text, or numbers of either type.
fn same_value(a: &Value, b: &Value) -> bool {
    let empty = |v: &Value| v.is_null() || v == "" || v == &json!({});
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b || (empty(a) && empty(b)),
    }
}

/// A new event's row (all but its id) and links, from add's arguments, or every problem with them.
fn event_row(a: &Value) -> Result<(Value, Vec<Value>), Vec<String>> {
    use memr_core::date::{date_status, normalize_dates};
    use memr_core::spans::normalize_spans;
    use memr_core::text::common_problems;
    let sensitive = b(a, "sensitive").unwrap_or(false);
    let (title, lane, source, confidence) = required_event_fields(a).map_err(|e| vec![e])?;
    let mut problems = common_problems(
        Some(sensitive),
        None,
        &join_text(&[&a["title"], &a["summary"], &a["detail"], &a["source"]]),
    );
    let sp = normalize_spans(a.get("spans").unwrap_or(&Value::Null), &mut problems);
    if sp.dates.is_some()
        && (a.get("start").is_some() || a.get("end").is_some() || a.get("ongoing").is_some())
    {
        problems.push("pass spans or start, end and ongoing, not both".into());
    }
    let dates = match sp.dates.clone() {
        Some(d) => d,
        None => normalize_dates(
            a.get("start").unwrap_or(&Value::Null),
            a.get("end").unwrap_or(&Value::Null),
            a.get("ongoing").unwrap_or(&Value::Null),
            &mut problems,
        ),
    };
    let links = new_event_links(a, &mut problems);
    if !problems.is_empty() {
        return Err(problems);
    }
    let mut row = json!({
        "kind": "event", "type": lane, "lane": lane, "title": title.trim(), "summary": s(a, "summary").unwrap_or(""), "body": s(a, "detail").unwrap_or(""),
        "data": match &sp.spans { Some(l) => json!({"spans": l}), None => json!({}) },
        "importance": n(a, "importance").unwrap_or(5), "start_date": dates.start, "start_prec": dates.start_precision, "end_date": dates.end,
        "end_prec": dates.end_precision, "ongoing": dates.ongoing, "sort_start": dates.sort_start, "sort_end": dates.sort_end,
        "date_status": date_status(dates.start.as_deref(), dates.end.as_deref(), None).as_str(), "parent_id": s(a, "parent_id"),
        "confidence": confidence, "source": source.trim(), "sensitive": sensitive,
    });
    if let Some(p) = b(a, "private") {
        row["private"] = json!(p);
    }
    Ok((row, links))
}

/// A new event's title, lane, source and confidence, which it can't be added without (else the problem).
fn required_event_fields(a: &Value) -> Result<(&str, &str, &str, &str), String> {
    let (title, lane) = (
        s(a, "title").filter(|x| !x.is_empty()),
        s(a, "lane").filter(|x| !x.is_empty()),
    );
    let (Some(title), Some(lane)) = (title, lane) else {
        return Err("title and lane are required for an event".into());
    };
    let (source, confidence) = (
        s(a, "source").filter(|x| !x.is_empty()),
        s(a, "confidence").filter(|x| !x.is_empty()),
    );
    let (Some(source), Some(confidence)) = (source, confidence) else {
        return Err("source and confidence are required for an event".into());
    };
    Ok((title, lane, source, confidence))
}

/// The place, person and org links a new event names, noting any id of the wrong kind.
fn new_event_links(a: &Value, problems: &mut Vec<String>) -> Vec<Value> {
    let mut links: Vec<Value> = vec![];
    for (key, role) in [
        ("place_ids", "place"),
        ("person_ids", "person"),
        ("org_ids", "org"),
    ] {
        for to in str_list(a, key).unwrap_or_default() {
            if !to.starts_with(&format!("{role}:")) {
                problems.push(format!("{} isn't a {role} id", Value::String(to.clone())));
            }
            links.push(json!({"to_id": to, "role": role}));
        }
    }
    links
}

pub(crate) async fn update(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").unwrap_or("");
    let cur = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    let c = a.get("changes").cloned().unwrap_or_else(|| json!({}));
    let is_note = cur["kind"] == "note";
    let blocked_by = str_list(&c, "blocked_by");
    check_update_fits(a, &c, &cur, blocked_by.as_deref())?;

    // Log, decision and result lines go to the project's notes (a ticket's log and result lines to its own log, see
    // [`own_log`]); check they can before changing anything.
    let (own_lines, lines, mut project, at) = cx.lines_for(id, &cur, &c, a).await?;

    let mut row = Ctx::saveable(&cur);
    let reason = s(a, "reason");
    if b(a, "delete") == Some(true) {
        let change = hide(cx, &cur, reason).await?;
        return Ok(done(id, change, json!({})));
    }
    apply_shared_changes(a, &c, &cur, &mut row)?;
    let problems = apply_kind_changes(cx, id, &cur, &c, &mut row).await?;
    if !problems.is_empty() {
        return Err(problems_err(problems));
    }
    crate::backdate::mark_done_at(&cur, &c, at.as_deref(), &mut row["data"]);
    // Only the roles given are replaced (save_entry leaves the others alone).
    let (links, roles) = note_links(blocked_by);
    let change = cx.save(&row, &links, &roles, reason).await?;
    let now = cx.id_after(id, &cur, &row, project.as_mut()).await?;
    let own = json!({"id": now, "title": row["title"]});
    let logged = cx
        .log_lines(
            project.as_ref(),
            &lines,
            (&own, &own_lines),
            (&log_author(a), at.as_deref()),
            reason,
        )
        .await?;
    let mut out = cx
        .done_with_links(&now, change, renamed_from(id, &now))
        .await?;
    if !logged.is_empty() {
        out["logged"] = json!(logged);
    }
    if is_note {
        out = merge(out, cx.rules_echo(&now).await?);
    }
    Ok(out)
}

/// The delete tool: hides an event or note (a person, place, page, to-do...), the same as update with delete. It stays in
/// history, so revert brings it back.
pub(crate) async fn delete(cx: &mut Ctx<'_>, a: &Value) -> R {
    let id = s(a, "id").ok_or("id is required")?;
    let cur = cx
        .raw(id, false)
        .await?
        .ok_or_else(|| format!("not found: entry {id}"))?;
    let change = hide(cx, &cur, s(a, "reason")).await?;
    let mut out = done(id, change, json!({}));
    if change.is_some() {
        out["deleted"] = json!(txt(&cur["title"]));
        out["undo"] = json!("revert this change");
    }
    Ok(out)
}

/// Marks an entry deleted; the change number, or None when nothing changed.
async fn hide(cx: &mut Ctx<'_>, cur: &Value, reason: Option<&str>) -> Result<Option<i64>, String> {
    let mut row = Ctx::saveable(cur);
    row["deleted"] = json!(true);
    cx.save(&row, &json!([]), &[], reason).await
}

impl Ctx<'_> {
    /// The id an entry has once `row` is saved: a note that was renamed has a new one. So does the project its lines go
    /// to, when that is the note itself.
    async fn id_after(
        &mut self,
        id: &str,
        cur: &Value,
        row: &Value,
        project: Option<&mut Value>,
    ) -> Result<String, String> {
        if row["title"] == cur["title"] {
            return Ok(id.to_string());
        }
        let now = self.current_id(id).await?;
        if let Some(p) = project.filter(|p| p["id"] == id) {
            p["id"] = json!(now);
        }
        Ok(now)
    }
}

/// What an update says when the entry's id is not the one it was called with.
fn renamed_from(id: &str, now: &str) -> Value {
    if now == id {
        json!({})
    } else {
        json!({"renamed_from": id})
    }
}

/// Refuse an update that doesn't fit the entry: a field its kind lacks, an event change without a source, or
/// blockers on something that isn't a to-do.
fn check_update_fits(
    a: &Value,
    c: &Value,
    cur: &Value,
    blocked_by: Option<&[String]>,
) -> Result<(), String> {
    let is_note = cur["kind"] == "note";
    // a to-do takes a lane (it is then drawn on the timeline) and a start (the day it can be started); no other note does
    let c_fit = if cur["type"] == "todo" {
        without(c.clone(), &["lane", "start"])
    } else {
        c.clone()
    };
    check_fields_fit(&c_fit, is_note)?;
    if is_note && n(c, "importance") == Some(0) {
        return Err(problems_err(vec![JOURNAL_IS_AN_EVENT.into()]));
    }
    if !is_note && !truthy(&a["source"]) {
        return Err(problems_err(vec![
            "source is required to update an event".into(),
        ]));
    }
    if blocked_by.is_some_and(|v| !v.is_empty()) && cur["type"] != "todo" {
        return Err(problems_err(vec![
            "only a to-do can be blocked by other to-dos".into(),
        ]));
    }
    Ok(())
}

/// The changes for the entry's kind (note or event), then the text checks every entry gets; the problems found.
async fn apply_kind_changes(
    cx: &mut Ctx<'_>,
    id: &str,
    cur: &Value,
    c: &Value,
    row: &mut Value,
) -> Result<Vec<String>, String> {
    use memr_core::text::common_problems;
    let mut data = obj(&cur["data"]);
    let mut problems: Vec<String> = vec![];
    if cur["kind"] == "note" {
        edit_note(cx, id, cur, c, row, &mut data, &mut problems).await?;
    } else {
        edit_event(cx, id, cur, c, row, &mut data, &mut problems).await?;
    }
    row["data"] = Value::Object(data);
    problems.extend(common_problems(
        row["sensitive"].as_bool(),
        row["visibility"].as_str(),
        &join_text(&[&row["title"], &row["summary"], &row["body"], &row["source"]]),
    ));
    Ok(problems)
}

/// The changes every kind of entry takes: detail, source, flags and visibility.
fn apply_shared_changes(a: &Value, c: &Value, cur: &Value, row: &mut Value) -> Result<(), String> {
    if let Some(body) = new_detail(a, c, cur)? {
        row["body"] = json!(body);
    }
    if let Some(src) = s(a, "source").filter(|x| !x.is_empty()) {
        row["source"] = json!(add_source(txt(&cur["source"]), src.trim()));
    }
    for k in ["importance", "confidence", "sensitive", "private"] {
        if let Some(v) = c.get(k) {
            row[k] = v.clone();
        }
    }
    if let Some(v) = c.get("visibility") {
        row["visibility"] = if v == "shared" {
            json!("family")
        } else {
            v.clone()
        };
    }
    Ok(())
}

/// A to-do keeps its own log (a `log` note under it) when it is on the timeline (it has a lane, or is given one): then its
/// log and result lines go there, not to a project's log. One entry per work ticket, with its history.
fn own_log(cur: &Value, c: &Value) -> bool {
    cur["type"] == "todo"
        && match c.get("lane") {
            Some(l) => truthy(l),
            None => truthy(&cur["lane"]),
        }
}

impl Ctx<'_> {
    /// An update's lines for the to-do's own log, those for its project, the project (see [`own_log`]), and the stamp
    /// `at` asks for them.
    #[allow(clippy::type_complexity)]
    async fn lines_for(
        &mut self,
        id: &str,
        cur: &Value,
        c: &Value,
        a: &Value,
    ) -> Result<
        (
            Vec<(&'static str, String)>,
            Vec<(&'static str, String)>,
            Option<Value>,
            Option<String>,
        ),
        String,
    > {
        let lines = project_lines(a, c, cur)?;
        // a ticket's log lines go to its own log; the rest to its project
        let (own, lines) = if own_log(cur, c) {
            lines.into_iter().partition(|(r, _)| *r == "log")
        } else {
            (vec![], lines)
        };
        let project = self.project_for_lines(id, &lines).await?;
        let done = cur["type"] == "todo" && c["status"] == "done";
        let at = self
            .log_at(a, done || !(lines.is_empty() && own.is_empty()))
            .await?;
        Ok((own, lines, project, at))
    }

    /// A lane a to-do may be put in: one of this namespace's lanes. None clears it.
    async fn todo_lane(&mut self, lane: &Value) -> Result<Option<String>, String> {
        let Some(key) = lane.as_str().map(str::trim).filter(|k| !k.is_empty()) else {
            return Ok(None);
        };
        let lanes = self.lanes_of().await?;
        if lanes.iter().any(|l| l["key"] == key) {
            return Ok(Some(key.to_string()));
        }
        let here: Vec<&str> = lanes.iter().map(|l| txt(&l["key"])).collect();
        Err(problems_err(vec![format!(
            "unknown lane \"{key}\": add it with the lanes tool first (lanes here: {})",
            here.join(", ")
        )]))
    }

    /// The project that log, decision and result lines go to: none when there are no lines, an error when there are
    /// lines but the entry is in no project.
    async fn project_for_lines(
        &mut self,
        id: &str,
        lines: &[(&'static str, String)],
    ) -> Result<Option<Value>, String> {
        if lines.is_empty() {
            return Ok(None);
        }
        let project = self
            .chain_of(id)
            .await?
            .into_iter()
            .find(|p| p["type"] == "project");
        if project.is_none() {
            return Err(problems_err(vec!["log, decision and result need a project: this entry is not in one (move it into a project first)".into()]));
        }
        Ok(project)
    }

    /// [`log_project_lines`](Self::log_project_lines) for the project's lines, then the to-do's own lines to its own log.
    async fn log_lines(
        &mut self,
        project: Option<&Value>,
        lines: &[(&'static str, String)],
        (own, own_lines): (&Value, &[(&'static str, String)]),
        by: (&str, Option<&str>),
        reason: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        let mut logged = self.log_project_lines(project, lines, by, reason).await?;
        if !own_lines.is_empty() {
            logged.extend(
                self.log_project_lines(Some(own), own_lines, by, reason)
                    .await?,
            );
        }
        Ok(logged)
    }

    /// Add each line to the project's note for its role; what was logged where. `by`: who, and the stamp `at` asked for.
    async fn log_project_lines(
        &mut self,
        project: Option<&Value>,
        lines: &[(&'static str, String)],
        by: (&str, Option<&str>),
        reason: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        let mut logged: Vec<Value> = vec![];
        for (role, text_) in lines {
            let (nid, ch) = self
                .append_role_line(project.unwrap(), role, text_, by, reason)
                .await?;
            let mut o = json!({"role": role, "id": nid});
            if let Some(ch) = ch {
                o["change"] = json!(ch);
            }
            logged.push(o);
        }
        Ok(logged)
    }
}

/// Refuse a change to a field the entry's kind doesn't have (a note has no lane, an event no due date).
fn check_fields_fit(c: &Value, is_note: bool) -> Result<(), String> {
    let event_only = [
        "title",
        "summary",
        "start",
        "end",
        "ongoing",
        "lane",
        "date_status",
        "needs_detail",
    ];
    let note_only = [
        "name",
        "subkind",
        "status",
        "due",
        "assignee",
        "tags",
        "embed",
        "blocked_by",
        "project",
    ];
    let wrong = if is_note {
        &event_only[..]
    } else {
        &note_only[..]
    };
    let bad: Vec<&str> = c
        .as_object()
        .map(|o| o.keys().map(String::as_str).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|k| wrong.contains(k))
        .collect();
    if bad.is_empty() {
        return Ok(());
    }
    Err(problems_err(vec![if is_note {
        format!("can't edit {} on a note", bad.join(", "))
    } else {
        format!("{} are for notes, not events", bad.join(", "))
    }]))
}

/// Who an update's log, decision and result lines are written as.
fn log_author(a: &Value) -> String {
    let by = s(a, "by").unwrap_or("assistant").trim().to_lowercase();
    let by = by.strip_prefix("from-").unwrap_or(&by);
    if by.is_empty() { "assistant" } else { by }.to_string()
}

/// The (role, text) lines an update asks to add to its project's log and decisions notes.
fn project_lines(a: &Value, c: &Value, cur: &Value) -> Result<Vec<(&'static str, String)>, String> {
    let mut lines: Vec<(&'static str, String)> = vec![];
    if let Some(l) = s(a, "log").filter(|x| !x.is_empty()) {
        lines.push(("log", l.to_string()));
    }
    if let Some(d) = s(a, "decision").filter(|x| !x.is_empty()) {
        lines.push((
            "decisions",
            match s(a, "why").filter(|x| !x.is_empty()) {
                Some(w) => format!("{} Why: {}", d.trim(), w.trim()),
                None => d.to_string(),
            },
        ));
    }
    if truthy(&a["why"]) && !truthy(&a["decision"]) {
        return Err(problems_err(vec!["why goes with decision".into()]));
    }
    if let Some(r) = s(a, "result").filter(|x| !x.is_empty()) {
        if cur["type"] != "todo" || c["status"] != "done" {
            return Err(problems_err(vec![
                "result goes with status done on a to-do".into(),
            ]));
        }
        lines.push(("log", format!("Done: {}: {r}", txt(&cur["title"]))));
    }
    Ok(lines)
}

/// The detail an update leaves the entry with: `changes.detail`, or the old one plus `append`.
/// None when neither is given. Refuses to drop viewer links unless `drop_links` says so.
fn new_detail(a: &Value, c: &Value, cur: &Value) -> Result<Option<String>, String> {
    let mut detail: Option<String> = c["detail"].as_str().map(String::from);
    if let Some(app) = s(a, "append").filter(|x| !x.is_empty()) {
        let base = detail
            .clone()
            .unwrap_or_else(|| txt(&cur["body"]).to_string());
        detail = Some(format!(
            "{base}{}{app}",
            if base.is_empty() { "" } else { "\n" }
        ));
    }
    if let Some(d) = &detail {
        let kept = viewer_links(&json!(d));
        let lost: Vec<String> = viewer_links(&cur["body"])
            .into_iter()
            .filter(|i| !kept.contains(i))
            .collect();
        if b(a, "drop_links") != Some(true) && !lost.is_empty() {
            return Err(problems_err(vec![format!(
                "the new detail drops links to {}. Edit the existing detail (get) and keep its links; if they really should go, pass drop_links: true and say why in reason",
                lost.join(", ")
            )]));
        }
    }
    Ok(detail)
}

/// Apply the note-only fields of an update's changes to the row being saved.
async fn edit_note(
    cx: &mut Ctx<'_>,
    id: &str,
    cur: &Value,
    c: &Value,
    row: &mut Value,
    data: &mut Map<String, Value>,
    problems: &mut Vec<String>,
) -> Result<(), String> {
    if let Some(v) = c["name"].as_str() {
        row["title"] = json!(v.trim());
    }
    edit_note_data(c, data);
    if let Some(l) = c.get("lane")
        && cur["type"] == "todo"
    {
        row["lane"] = json!(cx.todo_lane(l).await?);
    }
    let parent = c.get("parent_id").or_else(|| c.get("project"));
    if let Some(p) = parent {
        if p.as_str() == Some(id) {
            problems.push("a page can't be its own parent".into());
        }
        if truthy(p)
            && cur["type"] == "todo"
            && !truthy(data.get("due").unwrap_or(&Value::Null))
            && let Some(ask) = cx.needs_due_question(p.as_str(), Some(id)).await?
        {
            problems.push(ask);
        }
        row["parent_id"] = p.clone();
    }
    Ok(())
}

/// The note data fields an update changes: subkind, status (which ends a claim), due, start, assignee, tags and embed.
fn edit_note_data(c: &Value, data: &mut Map<String, Value>) {
    if let Some(sk) = c.get("subkind") {
        if truthy(sk) {
            data.insert("subkind".into(), sk.clone());
        } else {
            data.remove("subkind");
        }
    }
    if let Some(v) = c.get("status") {
        data.insert("status".into(), v.clone());
        // Only claim_task makes a to-do in progress; any other status ends the claim.
        data.shift_remove("claimed_by");
        data.shift_remove("claimed_at");
        data.shift_remove("claimed_seen");
    }
    for k in ["due", "start"] {
        if let Some(d) = c.get(k) {
            if d.is_null() || d == "" {
                data.remove(k);
            } else {
                data.insert(k.into(), d.clone());
            }
        }
    }
    edit_note_tail(c, data);
}

/// The assignee, tags and embed of an update to a note.
fn edit_note_tail(c: &Value, data: &mut Map<String, Value>) {
    if let Some(asg) = c.get("assignee") {
        match asg.as_str().map(str::trim) {
            Some(t) if !t.is_empty() => {
                data.insert("assignee".into(), json!(t.to_lowercase()));
            }
            _ => {
                data.remove("assignee");
            }
        }
    }
    if let Some(v) = c.get("tags") {
        data.insert("tags".into(), v.clone());
    }
    if let Some(v) = c.get("embed") {
        data.insert("embed".into(), v.clone());
    }
}

/// Apply the event-only fields of an update's changes (title, lane, dates, spans) to the row being saved.
async fn edit_event(
    cx: &mut Ctx<'_>,
    id: &str,
    cur: &Value,
    c: &Value,
    row: &mut Value,
    data: &mut Map<String, Value>,
    problems: &mut Vec<String>,
) -> Result<(), String> {
    use memr_core::date::normalize_dates;
    use memr_core::spans::normalize_spans;
    edit_event_fields(id, c, row, problems);
    let sp = normalize_spans(c.get("spans").unwrap_or(&Value::Null), problems);
    edit_event_spans(c, &sp, data, problems);
    let pick = |k: &str, col: &str| c.get(k).cloned().unwrap_or_else(|| cur[col].clone());
    let dates = match sp.dates.clone() {
        Some(d) => d,
        None => normalize_dates(
            &pick("start", "start_date"),
            &pick("end", "end_date"),
            &pick("ongoing", "ongoing"),
            problems,
        ),
    };
    set_event_dates(cur, c, &dates, row);
    if let Some(nd) = c["needs_detail"].as_str() {
        if !nd.trim().is_empty() {
            let flagged = cx.now_iso().await?;
            data.insert("needs_detail".into(), json!({"question": nd.trim(), "flagged": flagged, "by": format!("user:{}", cx.user)}));
        } else {
            data.remove("needs_detail");
        }
    }
    Ok(())
}

/// The title, summary, lane and parent of an update to an event.
fn edit_event_fields(id: &str, c: &Value, row: &mut Value, problems: &mut Vec<String>) {
    if let Some(v) = c["title"].as_str() {
        row["title"] = json!(v.trim());
    }
    if let Some(v) = c.get("summary") {
        row["summary"] = v.clone();
    }
    if let Some(l) = c.get("lane") {
        row["lane"] = l.clone();
        row["type"] = l.clone();
    }
    if let Some(p) = c.get("parent_id") {
        if p.as_str() == Some(id) {
            problems.push("an event can't be its own parent".into());
        }
        row["parent_id"] = p.clone();
    }
}

/// Store or drop the spans an update gives, refusing spans together with plain dates, and plain
/// dates on an event that has several spans.
fn edit_event_spans(
    c: &Value,
    sp: &memr_core::spans::NormalizedSpans,
    data: &mut Map<String, Value>,
    problems: &mut Vec<String>,
) {
    let dates_given = ["start", "end", "ongoing"]
        .iter()
        .any(|k| c.get(*k).is_some());
    if c.get("spans").is_some() {
        match &sp.spans {
            Some(l) => {
                data.insert("spans".into(), json!(l));
            }
            None => {
                data.remove("spans");
            }
        }
        if sp.dates.is_some() && dates_given {
            problems.push("pass spans or start, end and ongoing, not both".into());
        }
    } else if memr_core::spans::spans_of(&Value::Object(data.clone())).is_some() && dates_given {
        problems.push("this event has several spans: pass spans to change its dates (spans: [] goes back to one start and end)".into());
    }
}

/// Write the event's dates and date status into the row being saved.
fn set_event_dates(
    cur: &Value,
    c: &Value,
    dates: &memr_core::date::NormalizedDates,
    row: &mut Value,
) {
    use memr_core::date::date_status;
    let st = date_status(
        dates.start.as_deref(),
        dates.end.as_deref(),
        c["date_status"].as_str().or(cur["date_status"].as_str()),
    );
    for (k, v) in [
        ("start_date", json!(dates.start)),
        ("start_prec", json!(dates.start_precision)),
        ("end_date", json!(dates.end)),
        ("end_prec", json!(dates.end_precision)),
        ("ongoing", json!(dates.ongoing)),
        ("sort_start", json!(dates.sort_start)),
        ("sort_end", json!(dates.sort_end)),
        ("date_status", json!(st.as_str())),
    ] {
        row[k] = v;
    }
}

#[cfg(test)]
mod memory_tests {
    use super::memory_is_an_event;
    use serde_json::json;

    #[test]
    fn a_memory_is_an_event() {
        let m = json!({"kind": "memory", "name": "First gig", "subkind": "x", "source": "from-sam", "confidence": "confirmed"});
        assert_eq!(
            memory_is_an_event(m, "2026"),
            json!({"kind": "event", "title": "First gig", "lane": "life", "start": "2026", "source": "from-sam", "confidence": "confirmed"})
        );
        let dated = memory_is_an_event(
            json!({"kind": "memory", "title": "Tour", "lane": "band", "start": "1999-06"}),
            "2026",
        );
        assert_eq!(
            dated,
            json!({"kind": "event", "title": "Tour", "lane": "band", "start": "1999-06"})
        );
        // searching: only the kind changes
        assert_eq!(
            memory_is_an_event(json!({"kind": "memory", "query": "gig"}), ""),
            json!({"kind": "event", "query": "gig"})
        );
    }
}

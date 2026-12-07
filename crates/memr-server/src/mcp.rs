//! MCP over JSON-RPC: the one place tool calls are answered. The tunnel feeds it frames from the relay; a local
//! interface (stdio or localhost) can feed it the same way. It knows nothing about transports.
//!
//! Tool names and argument names match the hosted service (`supabase/functions/mcp/tools.ts`), and the hosted differences
//! says which are ported. Data semantics are not re-implemented here: they are the hosted SQL functions, called through
//! `memr-pg`. This file only parses arguments and shapes answers.

use memr_pg::{Pg, PgError};
use serde_json::{Value, json};
use uuid::Uuid;

/// The assistant instructions every connected assistant is given (text/instructions.txt).
pub const INSTRUCTIONS: &str = include_str!("../text/instructions.txt");

/// The guides' scripts (start a project, plan an event, start a timeline) and the server version.
mod hosted {
    include!("guides.rs");
}

/// What one call needs: the database, who the install belongs to, and what the license allows right now.
pub struct Ctx<'a> {
    pub pg: &'a mut Pg,
    pub user: Uuid,
    pub ns: Uuid,
    pub writes: bool,
    pub pictures: Option<&'a dyn crate::pictures::Pictures>,
    pub embedder: Option<&'a dyn crate::embedding::Embeds>,
    /// How a call that names another namespace is resolved. `None`: the context's one namespace is all there is.
    pub resolver: Option<Resolver<'a>>,
    /// The client's own session id for this call (the `Mcp-Session-Id` header), if it sent one: it only groups the usage log.
    pub session: Option<String>,
}

/// What a call needs to move to the namespace it names: who is asking, which namespaces they may use, and what the
/// plan allows in each.
#[derive(Clone, Copy)]
pub struct Resolver<'a> {
    pub tenancy: &'a dyn crate::Tenancy,
    pub entitlements: &'a dyn crate::Entitlements,
    pub who: &'a crate::Identity,
}

impl Ctx<'_> {
    /// Act in the namespace a call names (`raw` is how the call spelled it). On failure nothing changes.
    async fn enter(&mut self, raw: &str) -> Result<(), String> {
        let not_found = || format!("not found: namespace {raw}");
        let (Some(r), Ok(id)) = (self.resolver, raw.parse::<Uuid>()) else {
            return Err(not_found());
        };
        if id == self.ns {
            return Ok(());
        }
        let p = r
            .tenancy
            .resolve(self.pg, r.who, Some(id))
            .await
            .map_err(|e| e.replace(&id.to_string(), raw))?;
        let ent = r.entitlements.entitlement(&p).await;
        (self.user, self.ns, self.writes) = (p.user, p.ns, ent.writes);
        Ok(())
    }
}

/// The tool list, word for word as hosted lists it (names, descriptions, input schemas). `hosted-tools.json` is the
/// `tools/list` the parity oracle recorded from the hosted tools (`parity/oracle`); the replay checks it entry by entry.
fn tools() -> Value {
    static TOOLS: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    TOOLS
        .get_or_init(|| {
            serde_json::from_str(include_str!("../hosted-tools.json"))
                .expect("hosted-tools.json is valid")
        })
        .clone()
}

/// Every tool hosted lists, for a client that asks while the database is not answering (a plan can hide `start_timeline`).
pub fn all_tools() -> Value {
    tools()
}

/// The answers that need no database. `None` means "not a static method".
pub fn handle_static(req: &Value) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "initialize" => json!({
            "protocolVersion": req.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-06-18")),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "memr.io", "title": "memr.io", "version": hosted::SERVER_VERSION, "description": "Your tasks, notes and life events, shared with your AI assistant."},
            "instructions": INSTRUCTIONS,
        }),
        "ping" => json!({}),
        "tools/list" => return None, // which tools are listed depends on the person's plan
        m if m.starts_with("notifications/") => return Some(Value::Null),
        "tools/call" => return None,
        _ => {
            return Some(match id {
                None => Value::Null,
                Some(id) => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("method not found: {method}")}})
                }
            });
        }
    };
    Some(match id {
        None => Value::Null, // a request with no id is a notification
        Some(id) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
    })
}

/// Answer one JSON-RPC message. `Value::Null` means "send nothing" (a notification).
pub async fn handle(cx: &mut Ctx<'_>, req: &Value) -> Value {
    if let Some(v) = handle_static(req) {
        return v;
    }
    let Some(id) = req.get("id").cloned() else {
        return Value::Null;
    };
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    if method == "tools/list" {
        let paid = paid_namespaces(cx).await;
        let list: Vec<Value> = tools()
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|t| paid || t["name"] != "start_timeline")
            .collect();
        return json!({"jsonrpc": "2.0", "id": id, "result": {"tools": list}});
    }
    let name = req
        .pointer("/params/name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let args = req
        .pointer("/params/arguments")
        .cloned()
        .unwrap_or(json!({}));
    // Unknown tool, then arguments checked against the tool's schema: refused before any tool code runs, as hosted's SDK does.
    let found = tools()
        .as_array()
        .and_then(|a| a.iter().find(|t| t["name"] == name))
        .cloned();
    let tool = match found {
        Some(t) if name != "start_timeline" || paid_namespaces(cx).await => t,
        _ => {
            return json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32602, "message": format!("Tool {name} not found")}});
        }
    };
    let (result, acted_in) = match crate::validate::arguments(name, &tool["inputSchema"], &args) {
        Err(msg) => (Err(msg), cx.ns),
        Ok(args) => call(cx, name, &args).await,
    };
    let (text, shape) = match &result {
        Ok(v) => (render(v), Some(v)),
        Err(msg) => (msg.clone(), None),
    };
    if stats_enabled() {
        let s = summarize(name, &args, shape);
        // Bookkeeping must never fail or slow a call: a refusal or an error here is dropped.
        let _ = cx
            .pg
            .record_tool_call(
                cx.user,
                acted_in,
                name,
                cx.session.as_deref(),
                i32::try_from(text.len()).unwrap_or(i32::MAX),
                s.count,
                s.empty_search,
                result.is_err(),
                &s.ids,
            )
            .await;
    }
    let result = match result {
        Ok(_) => json!({"content": [{"type": "text", "text": text}]}),
        Err(_) => json!({"isError": true, "content": [{"type": "text", "text": text}]}),
    };
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

/// Whether any of the person's namespaces has a plan that allows every kind (hosted `paidNamespaces`): it decides whether
/// `start_timeline` is listed and whether a new person is told to start a project or to get a plan.
async fn paid_namespaces(cx: &mut Ctx<'_>) -> bool {
    let Ok(rows) = cx.pg.my_namespaces(cx.user).await else {
        return false;
    };
    for g in rows.as_array().cloned().unwrap_or_default() {
        if matches!(g["plan"].as_str(), None | Some("none")) {
            continue;
        }
        let Some(id) = g["id"].as_str().and_then(|s| s.parse::<Uuid>().ok()) else {
            continue;
        };
        if let Ok(limits) = cx.pg.namespace_limits(cx.user, id).await
            && limits["allowed_kinds"]
                .as_array()
                .is_some_and(|k| k.iter().any(|x| x == "all"))
        {
            return true;
        }
    }
    false
}

/// The `email` claim of a verified token, if it has a non-empty one.
fn claim_email(claims: &Value) -> Option<String> {
    claims
        .get("email")
        .and_then(Value::as_str)
        .filter(|e| !e.is_empty())
        .map(str::to_string)
}

async fn whoami(cx: &mut Ctx<'_>) -> Result<Value, String> {
    let user = cx.user;
    let mut namespaces = cx.pg.my_namespaces(user).await.map_err(err)?;
    // only what this deployment's Tenancy offers
    if let Some(r) = cx.resolver {
        let offered = r.tenancy.offered(cx.pg, r.who).await?;
        if let Some(list) = namespaces.as_array_mut() {
            list.retain(|g| {
                g["id"]
                    .as_str()
                    .and_then(|s| s.parse::<Uuid>().ok())
                    .is_some_and(|id| offered.contains(&id))
            });
        }
    }
    for g in namespaces.as_array_mut().into_iter().flatten() {
        if let Some(id) = g["id"].as_str().and_then(|s| s.parse::<Uuid>().ok()) {
            g["limits"] = cx.pg.namespace_limits(user, id).await.map_err(err)?;
        }
    }
    let paid = paid_namespaces(cx).await;
    let first_run = cx.pg.entry_count(user).await.map_err(err)? == 0;
    // The person's address: from the verified token claims when the call has them (the standard `email` claim; absent
    // there means absent in the answer), otherwise from the install's own lookup.
    let email = match cx.pg.claims() {
        Some(claims) => claim_email(claims).map(Value::from),
        None => Some(json!(cx.pg.owner_email().await.map_err(err)?)),
    };
    let mut out = serde_json::Map::new();
    if !paid {
        out.insert("no_plan".into(), json!(true));
        out.insert("next_step".into(), json!("This account has no plan (there is no free plan), so nothing can be added yet. Tell the person to start their 14-day free trial of Personal at https://memr.io/billing, or to request beta access there while the beta is closed. Do not try to add anything until they have a plan."));
    } else if first_run {
        out.insert("first_run".into(), json!(true));
        out.insert("next_step".into(), json!("Nothing is saved yet. Offer to start their first project: call start_project and follow it."));
    }
    out.insert("product".into(), json!({"name": "memr.io", "pronounced": "mem'ry'oh (MEM'ree'oh): three syllables, like 'memory' with the middle 'o' dropped, said as one word"}));
    let mut person = serde_json::Map::new();
    person.insert("id".into(), json!(user));
    if let Some(email) = email {
        person.insert("email".into(), email);
    }
    out.insert("user".into(), Value::Object(person));
    out.insert("connector_client_id".into(), Value::Null);
    out.insert("namespaces".into(), namespaces);
    Ok(json!({PRETTY: Value::Object(out)}))
}

/// The three interview scripts (hosted `registerGuide`): any namespace whose plan allows every kind gets one.
async fn guide(cx: &mut Ctx<'_>, name: &str, a: &Value) -> Result<Value, String> {
    // A namespace that is not the person's has no limits: the same "no plan" answer hosted gives.
    let entered = match s(a, "namespace") {
        Some(x) => cx.enter(x).await.is_ok(),
        None => true,
    };
    let limits = if entered {
        cx.pg.namespace_limits(cx.user, cx.ns).await.map_err(err)?
    } else {
        Value::Null
    };
    let plan = limits["plan"].as_str().unwrap_or("none").to_string();
    let full = limits["allowed_kinds"]
        .as_array()
        .is_some_and(|k| k.iter().any(|x| x == "all"));
    if !full {
        return Err(hosted::NO_PLAN.to_string());
    }
    let text = match name {
        "start_project" => format!(
            "{}{}{}\n(Plan: {plan}.)",
            hosted::PROJECT,
            hosted::PROJECT_PAID,
            hosted::WRAP
        ),
        "plan_event" => format!("{}{}\n(Plan: {plan}.)", hosted::PLAN_EVENT, hosted::WRAP),
        _ => format!("{}{}\n(Plan: {plan}.)", hosted::TIMELINE, hosted::WRAP),
    };
    Ok(json!({RAW: text}))
}

fn s<'a>(a: &'a Value, k: &str) -> Option<&'a str> {
    a.get(k).and_then(Value::as_str)
}

/// How hosted words a failure: a rule broken is "Not saved: a; b"; anything else is the message itself.
fn err(e: PgError) -> String {
    match e {
        PgError::Invalid(v) => format!("Not saved: {v}"),
        other => other.to_string(),
    }
}

/// Hosted sends compact JSON with empty values dropped (`JSON.stringify` with a replacer that turns null and "" into
/// undefined): such keys vanish from objects, and become null inside arrays. Agents pay for every token.
pub fn compact(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(_, x)| !(x.is_null() || x.as_str() == Some("")))
                .map(|(k, x)| (k.clone(), compact(x)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(
            a.iter()
                .map(|x| {
                    if x.as_str() == Some("") {
                        Value::Null
                    } else {
                        compact(x)
                    }
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Most tools answer compact JSON ([`ok_text`]); whoami is pretty-printed as it is, and the guides are plain text.
const RAW: &str = "\u{0}raw";
const PRETTY: &str = "\u{0}pretty";
fn render(v: &Value) -> String {
    if let Some(t) = v.get(RAW).and_then(Value::as_str) {
        return t.to_string();
    }
    if let Some(p) = v.get(PRETTY) {
        return serde_json::to_string_pretty(p).unwrap_or_default();
    }
    ok_text(v)
}

fn ok_text(v: &Value) -> String {
    if v.is_null() || v.as_str() == Some("") {
        return "null".into();
    }
    compact(v).to_string()
}

/// One tool call. A namespace it names applies to that call only: the context is back where it was afterwards.
/// The answer, and the namespace the call acted in (the one it named, or the context's own).
async fn call(cx: &mut Ctx<'_>, name: &str, a: &Value) -> (Result<Value, String>, Uuid) {
    let home = (cx.user, cx.ns, cx.writes);
    let r = call_in(cx, name, a).await;
    let acted_in = cx.ns;
    (cx.user, cx.ns, cx.writes) = home;
    (r, acted_in)
}

/// Whether tool calls are logged (see db/migrations/20261206120000_tool_call_stats.sql). On unless the service is started
/// with `MEMR_TOOL_STATS=off` (also `0`, `false`, `no`): a self-hosted install that wants no log sets it, and then nothing
/// is sent to the database for it.
pub(crate) fn stats_enabled() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| !stats_switched_off(&std::env::var("MEMR_TOOL_STATS").unwrap_or_default()))
}

fn stats_switched_off(setting: &str) -> bool {
    matches!(
        setting.trim().to_ascii_lowercase().as_str(),
        "off" | "0" | "false" | "no"
    )
}

/// What the usage log keeps of one call: how many entries it returned, whether a search came back empty, and their ids.
/// Never any text: not a name, a detail, a snippet or the query.
struct CallSummary {
    count: i32,
    empty_search: bool,
    ids: Vec<String>,
}

const MAX_LOGGED_IDS: usize = 200;

fn summarize(tool: &str, args: &Value, answer: Option<&Value>) -> CallSummary {
    let mut ids: Vec<String> = Vec::new();
    if let Some(v) = answer {
        collect_ids(v, 0, tool == "get", &mut ids);
    }
    let count = ids.len();
    ids.truncate(MAX_LOGGED_IDS);
    // a search that was given something to look for (or filters) and found nothing; an error is not an empty search
    let empty_search = tool == "search" && answer.is_some() && count == 0 && has_search_terms(args);
    CallSummary {
        count: i32::try_from(count).unwrap_or(i32::MAX),
        empty_search,
        ids,
    }
}

/// A search with no arguments is the overview, which has no entries to find; everything else looks for something.
fn has_search_terms(args: &Value) -> bool {
    args.as_object().is_some_and(|o| {
        o.iter()
            .any(|(k, v)| !matches!(k.as_str(), "namespace" | "limit" | "offset") && !v.is_null())
    })
}

/// The entry ids in an answer: the `id` of the answer itself, and of the objects in its lists (results, notes, ready, ...). Entry ids look like `note:probe-note`; other `id` values (a change number, a namespace) are not them.
fn collect_ids(v: &Value, depth: usize, is_get: bool, out: &mut Vec<String>) {
    let mut take = |o: &Value| {
        if let Some(id) = o.get("id").and_then(Value::as_str)
            && id.contains(':')
            && !out.iter().any(|x| x == id)
        {
            out.push(id.to_string());
        }
    };
    match v {
        Value::Object(m) if depth == 0 => {
            take(v);
            for (k, x) in m {
                // what hangs off a fetched entry (its children, links, history) is not what the call returned
                if is_get && matches!(k.as_str(), "children" | "backlinks" | "events" | "changes") {
                    continue;
                }
                if x.is_array() {
                    collect_ids(x, 1, is_get, out);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(take),
        _ => {}
    }
}

async fn call_in(cx: &mut Ctx<'_>, name: &str, a: &Value) -> Result<Value, String> {
    // The call acts in the namespace it names (the guides handle theirs); a non-member gets "not found".
    if let Some(x) = s(a, "namespace")
        && !matches!(name, "start_project" | "plan_event" | "start_timeline")
    {
        cx.enter(x).await?;
    }
    if matches!(name, "add" | "update" | "revert") && !cx.writes {
        return Err("read-only: this install's license has lapsed. Renew at memr.io; nothing has been hidden or deleted.".into());
    }
    if let Some(r) = crate::tools::call(cx, name, a).await {
        return r;
    }
    let (user, ns) = (cx.user, cx.ns);
    let limit = a
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 100) as i32;
    match name {
        "whoami" => whoami(cx).await,
        "start_project" | "plan_event" | "start_timeline" => guide(cx, name, a).await,
        "search" => {
            let rows = cx
                .pg
                .search_entries(user, ns, s(a, "query"), s(a, "kind"), s(a, "lane"), limit)
                .await
                .map_err(err)?;
            Ok(json!({"count": rows.as_array().map_or(0, Vec::len), "results": rows}))
        }
        "get" => {
            let id = s(a, "id").ok_or("id is required")?;
            cx.pg
                .get_entry(user, ns, id)
                .await
                .map_err(err)?
                .ok_or_else(|| format!("not found: {id}"))
        }
        "usage_report" => {
            let days = a
                .get("days")
                .and_then(Value::as_i64)
                .unwrap_or(30)
                .clamp(1, 365) as i32;
            let mut report = cx.pg.usage_report(user, ns, days).await.map_err(err)?;
            // an install that keeps no log says so, instead of showing a report that looks like nobody used it
            report["recording"] = json!(stats_enabled());
            Ok(report)
        }
        "recent_changes" => cx
            .pg
            .recent_changes(user, ns, limit, s(a, "actor"), s(a, "since"))
            .await
            .map_err(err),
        "revert" => {
            let n = a
                .get("change")
                .and_then(Value::as_i64)
                .ok_or("change is required")?;
            let force = a.get("force").and_then(Value::as_bool).unwrap_or(false);
            cx.pg.revert_change(user, ns, n, force).await.map_err(err)
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rpc(method: &str, params: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    }

    #[test]
    fn handshake_and_tool_list_need_no_database() {
        let init =
            handle_static(&rpc("initialize", json!({"protocolVersion": "2025-06-18"}))).unwrap();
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
    /// project has to sit in that first part, not in the detail after it.
    #[test]
    fn project_work_guidance_fits_in_the_part_clients_keep() {
        let seen: String = INSTRUCTIONS.chars().take(2048).collect();
        for word in [
            "open_project",
            "whats_next",
            "claim_task",
            "parent_id",
            "blocked_by",
            "Titles are the status",
            "revert",
            "namespace",
        ] {
            assert!(
                seen.contains(word),
                "{word} is past the first 2048 characters"
            );
        }
        assert!(
            seen.contains("More detail:"),
            "the core grew past the cut: shorten it"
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
        assert!(
            summarize(
                "search",
                &json!({"kind": "todo", "ready": true}),
                Some(&none)
            )
            .empty_search
        );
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
        // the 17 hosted tools plus usage_report (db/migrations/20261206130000_usage_report.sql)
        let listed = handle(&mut cx, &rpc("tools/list", json!({}))).await;
        assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 18);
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
        // a year no other run is likely to use, so a range search finds exactly this run's event
        let year = format!("{}", 1000 + u32::from_str_radix(&tag, 16).unwrap() % 8000);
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
            resolver: None,
            session: None,
        };
        let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
        let (_, proj) = call_tool(&mut cx, "add", json!({"kind": "project", "name": format!("Numbers {tag}")})).await;
        let mut ids = vec![];
        for name in ["One", "Two", "Three"] {
            let (_, t) = call_tool(&mut cx, "add", json!({"kind": "todo", "name": name, "parent_id": proj["id"]})).await;
            ids.push(t["id"].clone());
        }
        // a chat with no number is given one
        let (e, first) = call_tool(&mut cx, "claim_task", json!({"id": ids[0]})).await;
        let by1 = first["by"].as_str().unwrap_or("").to_string();
        let num = |by: &str| by.strip_prefix("claude-").and_then(|k| k.parse::<i64>().ok());
        assert!(!e && first["claimed"] == true && num(&by1).is_some(), "{first}");
        // another chat is given a different one, while the first still holds its to-do
        let (_, second) = call_tool(&mut cx, "claim_task", json!({"id": ids[1]})).await;
        let by2 = second["by"].as_str().unwrap_or("").to_string();
        assert!(second["claimed"] == true && num(&by2).is_some() && by2 != by1, "{second}");
        // the first chat passes its number back: its second to-do is held under the same id, not a new one
        let (_, third) = call_tool(&mut cx, "claim_task", json!({"id": ids[2], "n": num(&by1)})).await;
        assert!(third["claimed"] == true && third["by"] == by1.as_str(), "{third}");
        // it can still renew the first
        let (_, again) = call_tool(&mut cx, "claim_task", json!({"id": ids[0], "n": num(&by1)})).await;
        assert!(again["already_yours"] == true, "{again}");
        // a name the agent picks itself is refused
        let (e, v) = call_tool(&mut cx, "claim_task", json!({"id": ids[0], "by": "mine"})).await;
        assert!(e && v.as_str().unwrap_or("").contains("Unknown argument"), "{v}");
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
            resolver: None,
            session: None,
        };
        let tag = Uuid::new_v4().simple().to_string()[..6].to_string();
        let (_, proj) = call_tool(
            &mut cx,
            "add",
            json!({"kind": "project", "name": format!("Claims {tag}")}),
        )
        .await;
        let todo =
            |name: &'static str| json!({"kind": "todo", "name": name, "parent_id": proj["id"]});
        let (_, a) = call_tool(&mut cx, "add", todo("First")).await;
        let (_, b) = call_tool(&mut cx, "add", todo("Second")).await;
        let (_, c) = call_tool(&mut cx, "add", json!({"kind": "todo", "name": "Third", "parent_id": proj["id"], "blocked_by": [a["id"]]})).await;

        // the first claim wins; the by name is lowercased
        let (e, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": a["id"], "n": 1}),
        )
        .await;
        assert!(
            !e && v["claimed"] == true && v["by"] == "claude-1" && v["change"].is_i64(),
            "{v}"
        );
        // the second is told who has it, and nothing changes
        let (e, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": a["id"], "n": 2}),
        )
        .await;
        assert!(
            !e && v["claimed"] == false
                && v["reason"] == "in_progress"
                && v["held_by"] == "claude-1",
            "{v}"
        );
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": a["id"], "n": 1}),
        )
        .await;
        assert!(v["claimed"] == true && v["already_yours"] == true, "{v}");
        // a blocked to-do cannot be claimed, also while its blocker is only in progress
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": c["id"], "n": 2}),
        )
        .await;
        assert!(
            v["claimed"] == false
                && v["reason"] == "blocked"
                && v["blocked_by"][0]["id"] == a["id"],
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
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": a["id"], "n": 2}),
        )
        .await;
        assert!(v["claimed"] == true && v["by"] == "claude-2", "{v}");
        // finishing it frees what waits on it and ends the claim; a finished to-do cannot be claimed
        let (e, v) = call_tool(
            &mut cx,
            "update",
            json!({"id": a["id"], "changes": {"status": "done"}, "result": "Did it"}),
        )
        .await;
        assert!(!e, "{v}");
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": a["id"], "n": 2}),
        )
        .await;
        assert!(v["claimed"] == false && v["reason"] == "done", "{v}");
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": c["id"], "n": 2}),
        )
        .await;
        assert!(v["claimed"] == true, "{v}");
        // watchdog: a claim nobody renewed for 6 hours is stale, flagged, and only then can another assistant take it over
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": b["id"], "n": 1}),
        )
        .await;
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
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": b["id"], "n": 1}),
        )
        .await;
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
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": b["id"], "n": 2}),
        )
        .await;
        assert!(v["claimed"] == false && v["reason"] == "in_progress", "{v}");
        // lapsed again: now claude-2 may have it, and is told whose it was
        cx.q(&age(7), &[&bid]).await.unwrap();
        let (_, v) = call_tool(
            &mut cx,
            "claim_task",
            json!({"id": b["id"], "n": 2}),
        )
        .await;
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
}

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
    /// Extra lines for an event (see [`crate::extras`]); the `get` tool adds them as `extra`.
    pub extras: Option<&'a dyn crate::extras::Extras>,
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

/// The client's name as one short lowercase word, for the ids claim_task hands out: "Cursor" and "cursor-vscode" are
/// cursor, "Claude Code" and "claude-ai" are claude. `None` when the name has no letters to make one from.
pub fn client_word(name: &str) -> Option<String> {
    let w: String = name
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .take(16)
        .collect::<String>()
        .to_ascii_lowercase();
    (!w.is_empty()).then_some(w)
}

/// The session id given to a client that connects (`initialize`): its name as [`client_word`] makes it, a dot and a
/// fresh uuid; just the uuid when it sent no usable name.
pub fn session_for(initialize: &Value) -> String {
    let id = Uuid::new_v4();
    match initialize
        .pointer("/params/clientInfo/name")
        .and_then(Value::as_str)
        .and_then(client_word)
    {
        Some(w) => format!("{w}.{id}"),
        None => id.to_string(),
    }
}

/// The client's word from the session id it sent back (see [`session_for`]), if it has one.
pub fn session_client(session: Option<&str>) -> Option<&str> {
    let (w, rest) = session?.split_once('.')?;
    (!rest.is_empty() && (1..=16).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_lowercase()))
        .then_some(w)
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
        let _ = crate::diag::timed(
            "stats",
            cx.pg.record_tool_call(
                cx.user,
                acted_in,
                name,
                cx.session.as_deref(),
                i32::try_from(text.len()).unwrap_or(i32::MAX),
                s.count,
                s.empty_search,
                result.is_err(),
                &s.ids,
                s.words.as_deref(),
            ),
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
    let namespaces = offered_namespaces(cx).await?;
    let paid = paid_namespaces(cx).await;
    let first_run = cx.pg.entry_count(user).await.map_err(err)? == 0;
    // The person's address: from the verified token claims when the call has them (the standard `email` claim; absent
    // there means absent in the answer), otherwise from the install's own lookup.
    let email = match cx.pg.claims() {
        Some(claims) => claim_email(claims).map(Value::from),
        None => Some(json!(cx.pg.owner_email().await.map_err(err)?)),
    };
    let mut out = whoami_next_step(paid, first_run);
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

/// The person's namespaces that this deployment offers, each with its limits.
async fn offered_namespaces(cx: &mut Ctx<'_>) -> Result<Value, String> {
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
    Ok(namespaces)
}

/// The start of the whoami answer: what to do next when there is no plan yet, or nothing saved yet.
fn whoami_next_step(paid: bool, first_run: bool) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    if !paid {
        out.insert("no_plan".into(), json!(true));
        out.insert("next_step".into(), json!("This account has no plan (there is no free plan), so nothing can be added yet. Tell the person to start their 14-day free trial of Personal at https://memr.io/billing, or to request beta access there while the beta is closed. Do not try to add anything until they have a plan."));
    } else if first_run {
        out.insert("first_run".into(), json!(true));
        out.insert("next_step".into(), json!("Nothing is saved yet. Offer to start their first project: call start_project and follow it."));
    }
    out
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

/// What the usage log keeps of one call: how many entries it returned, whether a search came back empty, and their ids;
/// for a search that found nothing, also the words it looked for. Never any other text: not a name, a detail or a snippet,
/// nor the query of a search that found something.
struct CallSummary {
    count: i32,
    empty_search: bool,
    ids: Vec<String>,
    words: Option<String>,
}

/// The most of an empty search's words the log keeps.
const MAX_LOGGED_WORDS: usize = 200;

const MAX_LOGGED_IDS: usize = 200;

fn summarize(tool: &str, args: &Value, answer: Option<&Value>) -> CallSummary {
    let mut ids: Vec<String> = Vec::new();
    if let Some(v) = answer {
        if tool == "open_project" {
            served_by_open_project(v, &mut ids);
        } else {
            collect_ids(v, 0, tool == "get", &mut ids);
        }
    }
    let count = ids.len();
    ids.truncate(MAX_LOGGED_IDS);
    // a search that was given something to look for (or filters) and found nothing; an error is not an empty search, and
    // neither is one that was asked of the wrong namespace and said which has matches: no note here lacks those words
    let empty_search = tool == "search"
        && answer.is_some_and(|v| v.get("elsewhere").is_none())
        && count == 0
        && has_search_terms(args);
    let words = empty_search
        .then(|| args.get("query").and_then(Value::as_str))
        .flatten()
        .map(|q| q.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|q| !q.is_empty())
        .map(|q| q.chars().take(MAX_LOGGED_WORDS).collect());
    CallSummary {
        count: i32::try_from(count).unwrap_or(i32::MAX),
        empty_search,
        ids,
        words,
    }
}

/// What open_project serves in full, so the usage report can count it as read: the project page, then its rules (and
/// those of the projects above it), log, decisions and scratch notes. The to-dos and pages it only lists are left out.
fn served_by_open_project(v: &Value, out: &mut Vec<String>) {
    let ids = std::iter::once(&v["project"]).chain(
        ["rules", "log", "decisions", "scratch"]
            .iter()
            .filter_map(|k| v[*k].as_array())
            .flatten(),
    );
    for id in ids.filter_map(|o| o["id"].as_str()) {
        if id.contains(':') && !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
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
    if matches!(name, "add" | "add_events" | "update" | "delete" | "revert") && !cx.writes {
        return Err("read-only: this install's license has lapsed. Renew at memr.io; nothing has been hidden or deleted.".into());
    }
    let a = &cx.with_current_ids(a).await?;
    if let Some(r) = crate::tools::call(cx, name, a).await {
        return r;
    }
    call_basic(cx, name, a).await
}

/// The tools the tools module doesn't answer: whoami, the guides, and the basic reads, history and revert.
async fn call_basic(cx: &mut Ctx<'_>, name: &str, a: &Value) -> Result<Value, String> {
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
                .clamp(1, 45) as i32;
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
mod tests;

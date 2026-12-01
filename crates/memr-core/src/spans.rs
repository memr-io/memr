//! Events that happen in pieces, and the dates a parent displays. A faithful port of `normalizeSpans`, `spansOf` and
//! `effectiveSpans` from hosted `core.ts`, checked against golden vectors (parity/vectors/core.json).

use crate::date::{NormalizedDates, bounds, normalize_dates, truthy};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// One stretch of an event that happens in pieces.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventSpan {
    pub start: String,
    pub end: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedSpans {
    /// The pieces to store in `data.spans`: sorted, and only when there are two or more.
    pub spans: Option<Vec<EventSpan>>,
    /// start, end and ongoing for the whole event: the first piece's start to the last piece's end.
    pub dates: Option<NormalizedDates>,
}

const NONE: NormalizedSpans = NormalizedSpans {
    spans: None,
    dates: None,
};

/// Check a list of spans. Each has a start; only the last may leave its end out (then the event is ongoing); they must
/// not overlap. Problems are appended to `out` with a `spans[i]` prefix, as hosted words them.
pub fn normalize_spans(input: &Value, out: &mut Vec<String>) -> NormalizedSpans {
    let items = match input {
        Value::Null => return NONE,
        Value::Array(a) if a.is_empty() => return NONE,
        Value::Array(a) => a,
        _ => {
            out.push("spans: must be a list of {start, end}".into());
            return NONE;
        }
    };
    let mut problems = Vec::new();
    let mut list: Vec<EventSpan> = Vec::new();
    for (i, raw) in items.iter().enumerate() {
        // A non-object piece reads like an empty one: no start.
        let get = |k: &str| raw.get(k).cloned().unwrap_or(Value::Null);
        let mut own = Vec::new();
        let d = normalize_dates(&get("start"), &get("end"), &Value::Bool(false), &mut own);
        if d.start.is_none() {
            own.push("start is required".into());
        }
        for m in own {
            problems.push(format!("spans[{i}]: {m}"));
        }
        if let Some(start) = d.start {
            list.push(EventSpan { start, end: d.end });
        }
    }
    if !problems.is_empty() {
        out.extend(problems);
        return NONE;
    }
    list.sort_by(|a, b| bounds(&a.start).0.cmp(&bounds(&b.start).0)); // stable, like hosted
    for (i, s) in list.iter().enumerate() {
        if s.end.is_none() && i < list.len() - 1 {
            problems.push(format!(
                "spans[{i}]: only the last span can be open; give an end"
            ));
        }
        if i > 0 {
            if let Some(pe) = &list[i - 1].end {
                if bounds(&s.start).1 < bounds(pe).0 {
                    problems.push(format!(
                        "spans[{i}] {} starts before the span before it ends ({pe})",
                        s.start
                    ));
                }
            }
        }
    }
    if !problems.is_empty() {
        out.extend(problems);
        return NONE;
    }
    let (first, last) = (&list[0], &list[list.len() - 1]);
    let dates = normalize_dates(
        &Value::String(first.start.clone()),
        &last.end.clone().map_or(Value::Null, Value::String),
        &Value::Bool(last.end.is_none()),
        &mut problems,
    );
    out.extend(problems.iter().cloned());
    if !problems.is_empty() {
        return NONE;
    }
    NormalizedSpans {
        spans: (list.len() > 1).then_some(list),
        dates: Some(dates),
    }
}

/// JavaScript's `String(v)` for the values a stored span can hold (a missing field reads "undefined").
fn js_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{}", f as i64),
            _ => n.to_string(),
        },
        Some(Value::Array(_)) => String::new(), // not stored by anyone; vectors do not cover it
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// The spans stored with an event (two or more), as read from its data.
pub fn spans_of(data: &Value) -> Option<Vec<EventSpan>> {
    let s = data.get("spans")?.as_array()?;
    if s.len() < 2 {
        return None;
    }
    Some(
        s.iter()
            .map(|x| EventSpan {
                start: js_string(x.get("start")),
                end: x
                    .get("end")
                    .filter(|e| truthy(e))
                    .map(|e| js_string(Some(e))),
            })
            .collect(),
    )
}

/// An event row as `effective_spans` reads it.
#[derive(Debug, Clone)]
pub struct SpanRow {
    pub id: String,
    pub parent_id: Option<String>,
    pub start: Option<String>,
    pub end: Option<String>,
    pub ongoing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Span {
    pub start: Option<String>,
    pub end: Option<String>,
    pub ongoing: bool,
}

fn some(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty()) // JavaScript truthiness of a string
}

/// Effective dates: a parent displays as spanning its children (earliest start, latest end; an ongoing child makes it
/// ongoing), never narrower than what is stored. For display only.
pub fn effective_spans(rows: &[SpanRow]) -> HashMap<String, Span> {
    let mut kids: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, r) in rows.iter().enumerate() {
        if let Some(p) = r.parent_id.as_deref().filter(|p| !p.is_empty()) {
            kids.entry(p).or_default().push(i);
        }
    }
    let mut out: HashMap<String, Span> = HashMap::new();
    fn walk(
        i: usize,
        rows: &[SpanRow],
        kids: &HashMap<&str, Vec<usize>>,
        out: &mut HashMap<String, Span>,
        seen: &mut HashSet<String>,
    ) -> Span {
        let r = &rows[i];
        if let Some(done) = out.get(&r.id) {
            return done.clone();
        }
        let mut span = Span {
            start: r.start.clone(),
            end: r.end.clone(),
            ongoing: r.ongoing,
        };
        if !seen.insert(r.id.clone()) {
            return span;
        }
        for &c in kids.get(r.id.as_str()).into_iter().flatten() {
            let k = walk(c, rows, kids, out, seen);
            if let Some(ks) = some(&k.start) {
                if some(&span.start).is_none_or(|ss| bounds(ks).0 < bounds(ss).0) {
                    span.start = k.start.clone();
                }
            }
            if k.ongoing {
                span.ongoing = true;
                span.end = None;
            } else {
                let k_end = some(&k.end).or(some(&k.start));
                if let Some(ke) = k_end {
                    if !span.ongoing && some(&span.end).is_none_or(|se| bounds(ke).1 > bounds(se).1)
                    {
                        span.end = Some(ke.to_string());
                    }
                }
            }
        }
        out.insert(r.id.clone(), span.clone());
        span
    }
    for i in 0..rows.len() {
        walk(i, rows, &kids, &mut out, &mut HashSet::new());
    }
    out
}

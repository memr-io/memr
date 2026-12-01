//! Replays the golden vectors generated from the hosted `core.ts` (`node parity/gen-vectors.mjs`).
//! Every case must match exactly, including error messages. A failure means this port drifted from hosted, or hosted
//! changed: decide which is right (hosted is the reference), then fix the port or regenerate the vectors.

use memr_core::{date, kinds, spans, text};
use serde_json::{Value, json};

const VECTORS: &str = include_str!("vectors/core.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors parse")
}

/// Run every case of one function; collect all mismatches so one run shows the whole drift.
fn check(v: &Value, name: &str, f: impl Fn(&Value) -> Result<Value, String>) {
    let cases = v[name]
        .as_array()
        .unwrap_or_else(|| panic!("no vectors for {name}"));
    assert!(!cases.is_empty(), "{name}: empty");
    let mut bad = Vec::new();
    for c in cases {
        let got = f(&c["in"]);
        let want: Result<Value, String> = match c.get("error") {
            Some(e) => Err(e.as_str().unwrap().to_string()),
            None => Ok(c["out"].clone()),
        };
        if got != want {
            bad.push(format!(
                "  in {}\n    hosted: {:?}\n    rust:   {:?}",
                c["in"], want, got
            ));
        }
    }
    assert!(
        bad.is_empty(),
        "{name}: {} of {} cases differ\n{}",
        bad.len(),
        cases.len(),
        bad.join("\n")
    );
}

fn opt(v: &Value) -> Option<&str> {
    v.as_str()
}

#[test]
fn constants() {
    let c = &vectors()["constants"];
    let list = |k: &str| -> Vec<String> {
        c[k].as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_string())
            .collect()
    };
    let rs = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(list("LANES"), rs(kinds::LANES));
    assert_eq!(list("LINKABLE_KINDS"), rs(kinds::LINKABLE_KINDS));
    assert_eq!(list("DURABLE_NOTE_KINDS"), rs(kinds::DURABLE_NOTE_KINDS));
    assert_eq!(list("SHORT_LIVED_KINDS"), rs(kinds::SHORT_LIVED_KINDS));
    assert_eq!(list("NOTE_KINDS"), rs(kinds::NOTE_KINDS));
    assert_eq!(list("PROJECT_ROLES"), rs(kinds::PROJECT_ROLES));
}

#[test]
fn parse_date() {
    check(&vectors(), "parseDate", |i| {
        date::parse_date(i).map(Value::String).map_err(|e| e.0)
    });
}

#[test]
fn precision() {
    check(&vectors(), "precision", |i| {
        Ok(json!(date::precision(i.as_str().unwrap()).as_str()))
    });
}

#[test]
fn bounds() {
    check(&vectors(), "bounds", |i| {
        let (a, b) = date::bounds(i.as_str().unwrap());
        Ok(json!([a, b]))
    });
}

#[test]
fn date_status() {
    check(&vectors(), "dateStatus", |i| {
        Ok(json!(
            date::date_status(opt(&i[0]), opt(&i[1]), opt(&i[2])).as_str()
        ))
    });
}

#[test]
fn normalize_dates() {
    check(&vectors(), "normalizeDates", |i| {
        let mut problems = Vec::new();
        let d = date::normalize_dates(&i[0], &i[1], &i[2], &mut problems);
        Ok(json!({"dates": d, "problems": problems}))
    });
}

#[test]
fn level_for() {
    check(&vectors(), "levelFor", |i| {
        Ok(json!(text::level_for(i.as_i64().unwrap())))
    });
}

#[test]
fn slug() {
    check(&vectors(), "slug", |i| {
        Ok(json!(text::slug(i.as_str().unwrap())))
    });
}

#[test]
fn add_source() {
    check(&vectors(), "addSource", |i| {
        Ok(json!(text::add_source(
            i[0].as_str().unwrap(),
            i[1].as_str().unwrap()
        )))
    });
}

#[test]
fn search_window() {
    check(&vectors(), "searchWindow", |i| {
        Ok(json!(text::search_window(opt(&i[0]), opt(&i[1]))))
    });
}

#[test]
fn tail_and_head_text() {
    check(&vectors(), "tailText", |i| {
        let (t, cut) = text::tail_text(opt(&i[0]), i[1].as_u64().unwrap() as usize);
        Ok(json!({"text": t, "cut": cut}))
    });
    check(&vectors(), "headText", |i| {
        let (t, cut) = text::head_text(opt(&i[0]), i[1].as_u64().unwrap() as usize);
        Ok(json!({"text": t, "cut": cut}))
    });
}

#[test]
fn common_problems() {
    check(&vectors(), "commonProblems", |i| {
        Ok(json!(text::common_problems(
            i[0]["sensitive"].as_bool(),
            i[0]["visibility"].as_str(),
            i[1].as_str().unwrap()
        )))
    });
}

#[test]
fn normalize_spans() {
    check(&vectors(), "normalizeSpans", |i| {
        let mut problems = Vec::new();
        let r = spans::normalize_spans(i, &mut problems);
        Ok(json!({"spans": r.spans, "dates": r.dates, "problems": problems}))
    });
}

#[test]
fn spans_of() {
    check(&vectors(), "spansOf", |i| Ok(json!(spans::spans_of(i))));
}

#[test]
fn effective_spans() {
    check(&vectors(), "effectiveSpans", |i| {
        let rows: Vec<spans::SpanRow> = i
            .as_array()
            .unwrap()
            .iter()
            .map(|r| spans::SpanRow {
                id: r["id"].as_str().unwrap().into(),
                parent_id: r["parent_id"].as_str().map(Into::into),
                start: r["start"].as_str().map(Into::into),
                end: r["end"].as_str().map(Into::into),
                ongoing: r["ongoing"].as_bool().unwrap(),
            })
            .collect();
        Ok(json!(spans::effective_spans(&rows)))
    });
}

/// The functions the generator knows about but this crate has not ported yet. The test fails if the list changes
/// without someone looking: a new hosted export must get vectors and a port (or an explicit entry here).
#[test]
fn known_unported() {
    let v = vectors();
    let pending: Vec<&str> = v["not_yet_covered"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap())
        .collect();
    assert_eq!(
        pending,
        Vec::<&str>::new(),
        "core.ts exports changed: port them and add vectors, or list them here"
    );
}

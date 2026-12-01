//! Small text helpers, ported from hosted `core.ts` with the same results.
//! Lengths and cuts are in UTF-16 units, as JavaScript counts them.

use crate::date::{bounds, is_js_space, js_trim};
use regex::Regex;
use std::sync::OnceLock;

pub fn level_for(importance: i64) -> u8 {
    if importance >= 8 {
        1
    } else if importance >= 5 {
        2
    } else {
        3
    }
}

pub fn slug(text: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for c in text.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(c);
        } else {
            pending_dash = true;
        }
    }
    if out.is_empty() { "x".to_string() } else { out }
}

/// Append a source to a "; "-separated list, unless it's already there.
pub fn add_source(current: &str, more: &str) -> String {
    if js_trim(current).is_empty() {
        return more.to_string();
    }
    if current.split(';').any(|s| js_trim(s) == more) {
        current.to_string()
    } else {
        format!("{current}; {more}")
    }
}

/// Where to look for a better date: each date that isn't day-precise, as a range. Inputs must be valid dates.
pub fn search_window(start: Option<&str>, end: Option<&str>) -> String {
    let Some(start) = start else {
        return match end {
            Some(e) => format!("start: before {e}"),
            None => "start: no dates yet".to_string(),
        };
    };
    let mut parts = Vec::new();
    for (name, value) in [("start", Some(start)), ("end", end)] {
        if let Some(v) = value.filter(|v| v.len() != 10) {
            let (lo, hi) = bounds(v);
            parts.push(format!("{name}: {lo}..{hi}"));
        }
    }
    parts.join(", ")
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn from_units(u: &[u16]) -> String {
    String::from_utf16_lossy(u) // a cut inside a surrogate pair would be a lone surrogate in JavaScript; not reproduced
}

/// The last `max` units of a running note, cut at a line start so no entry is half shown.
pub fn tail_text(text: Option<&str>, max: usize) -> (String, bool) {
    let t = js_trim(text.unwrap_or(""));
    let u = units(t);
    if u.len() <= max {
        return (t.to_string(), false);
    }
    let slice = &u[u.len() - max..];
    let body = match slice.iter().position(|&c| c == b'\n' as u16) {
        Some(nl) => &slice[nl + 1..],
        None => slice,
    };
    (js_trim(&from_units(body)).to_string(), true)
}

/// The start of a note, cut at a word, for echoing rules next to a write.
pub fn head_text(text: Option<&str>, max: usize) -> (String, bool) {
    let t = js_trim(text.unwrap_or(""));
    let u = units(t);
    if u.len() <= max {
        return (t.to_string(), false);
    }
    let slice = &u[..max];
    let cut = match slice.iter().rposition(|&c| c == b' ' as u16) {
        Some(sp) if sp as f64 > max as f64 / 2.0 => &slice[..sp],
        _ => slice,
    };
    (format!("{}…", js_trim(&from_units(cut))), true)
}

fn email() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // `(?-u:\b)`: JavaScript's \b is ASCII-only.
    RE.get_or_init(|| {
        Regex::new(
            r"(?-u:\b)[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?-u:\b)",
        )
        .unwrap()
    })
}

pub fn common_problems(
    sensitive: Option<bool>,
    visibility: Option<&str>,
    text: &str,
) -> Vec<String> {
    let mut problems = Vec::new();
    if sensitive == Some(true) && visibility == Some("public") {
        problems.push("a sensitive record can't be public".to_string());
    }
    if email().is_match(text) {
        problems.push("contains an email address".to_string());
    }
    problems
}

#[allow(dead_code)]
fn _keep(_: char) -> bool {
    is_js_space(' ')
}

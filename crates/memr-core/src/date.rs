//! Fuzzy dates: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, only as precise as the evidence.
//! A faithful port of `parseDate`, `precision`, `bounds`, `dateStatus` and `normalizeDates` from hosted `core.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Precision {
    Year,
    Month,
    Day,
}

impl Precision {
    pub fn as_str(self) -> &'static str {
        match self {
            Precision::Year => "year",
            Precision::Month => "month",
            Precision::Day => "day",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DateStatus {
    Exact,
    NeedsDate,
    GoodEnough,
}

impl DateStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            DateStatus::Exact => "exact",
            DateStatus::NeedsDate => "needs_date",
            DateStatus::GoodEnough => "good_enough",
        }
    }
}

/// The message is part of the contract: assistants read it, and the vectors pin it.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct DateError(pub String);

/// What JavaScript's `String.prototype.trim` removes (not the same set as Rust's `char::is_whitespace`:
/// JS trims U+FEFF and keeps U+0085).
pub(crate) fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// `Date.UTC(year, month, 0)`'s day of month. Quirk kept on purpose: JavaScript reads years 0 to 99 as 1900 to 1999,
/// so `0004-02-29` is accepted (1904 was a leap year) and `0050-02-29` is not (1950 was not).
fn days_in_month(year: u32, month: u32) -> u32 {
    let y = if year < 100 { 1900 + year } else { year };
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

fn ascii_digits(s: &str, len: usize) -> Option<u32> {
    (s.len() == len && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok())?
}

/// Normalize a date to text. Takes any JSON value, like the hosted tools do: a string, or an integer year.
pub fn parse_date(value: &Value) -> Result<String, DateError> {
    let as_string = match value {
        Value::Number(n) => {
            let int = n
                .as_i64()
                .map(|i| i.to_string())
                .or_else(|| n.as_u64().map(|u| u.to_string()))
                .or_else(|| {
                    n.as_f64()
                        .filter(|f| f.fract() == 0.0 && f.abs() < 1e15)
                        .map(|f| (f as i64).to_string())
                });
            match int {
                Some(s) => s,
                None => return Err(DateError(format!("not a date: {value}"))),
            }
        }
        Value::String(s) => s.clone(),
        other => return Err(DateError(format!("not a date: {other}"))),
    };
    // Messages quote the value as given (untrimmed), like `JSON.stringify(value)` does in hosted.
    let quoted = Value::String(as_string.clone()).to_string();
    let text = js_trim(&as_string);
    let bad_pattern = || DateError(format!("not YYYY, YYYY-MM or YYYY-MM-DD: {quoted}"));
    let parts: Vec<&str> = text.split('-').collect();
    if parts.is_empty() || parts.len() > 3 {
        return Err(bad_pattern());
    }
    let y = ascii_digits(parts[0], 4).ok_or_else(bad_pattern)?;
    let mo = match parts.get(1) {
        Some(p) => Some(ascii_digits(p, 2).ok_or_else(bad_pattern)?),
        None => None,
    };
    let d = match parts.get(2) {
        Some(p) => Some(ascii_digits(p, 2).ok_or_else(bad_pattern)?),
        None => None,
    };
    if let Some(mo) = mo {
        if !(1..=12).contains(&mo) {
            return Err(DateError(format!("bad month: {quoted}")));
        }
        if let Some(d) = d {
            if d < 1 || d > days_in_month(y, mo) {
                return Err(DateError(format!("bad day: {quoted}")));
            }
        }
    }
    Ok(text.to_string())
}

/// Precision by length, as hosted does. `text` must come from [`parse_date`].
pub fn precision(text: &str) -> Precision {
    match text.len() {
        10 => Precision::Day,
        7 => Precision::Month,
        _ => Precision::Year,
    }
}

/// Earliest and latest full day a partial date can mean. `text` must come from [`parse_date`].
pub fn bounds(text: &str) -> (String, String) {
    let parts: Vec<&str> = text.split('-').collect();
    match parts.len() {
        3 => (text.to_string(), text.to_string()),
        2 => {
            let last = days_in_month(parts[0].parse().unwrap_or(0), parts[1].parse().unwrap_or(0));
            (format!("{text}-01"), format!("{text}-{last:02}"))
        }
        _ => (format!("{text}-01-01"), format!("{text}-12-31")),
    }
}

/// `exact` when every date given is day-precise; otherwise `needs_date` unless marked `good_enough`.
pub fn date_status(start: Option<&str>, end: Option<&str>, current: Option<&str>) -> DateStatus {
    if let Some(s) = start {
        if precision(s) == Precision::Day && end.is_none_or(|e| precision(e) == Precision::Day) {
            return DateStatus::Exact;
        }
        if current == Some("good_enough") {
            return DateStatus::GoodEnough;
        }
    }
    DateStatus::NeedsDate
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NormalizedDates {
    pub start: Option<String>,
    pub start_precision: Option<Precision>,
    pub end: Option<String>,
    pub end_precision: Option<Precision>,
    pub ongoing: bool,
    pub sort_start: Option<String>,
    pub sort_end: Option<String>,
}

/// JavaScript truthiness of an arbitrary JSON value (`Boolean(ongoing)` in hosted).
pub(crate) fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// Problems are appended to `problems` (never thrown), so one call reports everything wrong.
pub fn normalize_dates(
    start: &Value,
    end: &Value,
    ongoing: &Value,
    problems: &mut Vec<String>,
) -> NormalizedDates {
    let mut parse = |name: &str, v: &Value| -> Option<String> {
        if v.is_null() || v.as_str() == Some("") {
            return None;
        }
        match parse_date(v) {
            Ok(t) => Some(t),
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                None
            }
        }
    };
    let s = parse("start", start);
    let e = parse("end", end);
    let on = truthy(ongoing);
    if e.is_some() && on {
        problems.push("an ongoing event can't have an end".to_string());
    }
    if let (Some(s), Some(e)) = (&s, &e) {
        if bounds(e).1 < bounds(s).0 {
            problems.push(format!("end {e} is before start {s}"));
        }
    }
    NormalizedDates {
        start_precision: s.as_deref().map(precision),
        end_precision: e.as_deref().map(precision),
        sort_start: s.as_deref().map(|s| bounds(s).0),
        // A point in time ends where it starts; an ongoing event has no end.
        sort_end: match (&e, on, &s) {
            (Some(e), _, _) => Some(bounds(e).1),
            (None, true, _) => None,
            (None, false, Some(s)) => Some(bounds(s).1),
            (None, false, None) => None,
        },
        start: s,
        end: e,
        ongoing: on,
    }
}

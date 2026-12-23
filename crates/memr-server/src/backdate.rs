//! Backdated log lines: `update`'s `at` stamps its log, decision and result lines with an earlier date (or date and time,
//! in UTC) instead of now, and files each line in date order in its note rather than at the end. A work ticket's activity
//! days (see `tickets`) are read from these stamps, so a backdated line counts for its own day.
//!
//! With status done, `at` also backdates the to-do's completion: it is kept as `data.done_at` (the same stamp), a work
//! ticket's bar ends on that day, and the ticket's activity stops there (see `tickets`). Setting any other status clears
//! it; done again without `at` keeps the one it has.

use serde_json::Value;

/// A line's stamp: `YYYY-MM-DD HH:MM UTC`, or `YYYY-MM-DD` for a line backdated to a day.
pub(crate) fn stamp_of(line: &str) -> Option<&str> {
    let date = line.get(..10).filter(|d| is_day(d))?;
    let timed = line.get(..20).filter(|s| {
        s.get(10..11) == Some(" ")
            && s.get(11..16).is_some_and(is_hhmm)
            && s.get(16..) == Some(" UTC")
    });
    Some(timed.unwrap_or(date))
}

fn is_day(s: &str) -> bool {
    s.len() == 10
        && s.bytes().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
        && memr_core::date::parse_date(&Value::String(s.to_string())).is_ok()
}

fn is_hhmm(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |r: std::ops::Range<usize>| {
        r.clone()
            .all(|i| b[i].is_ascii_digit())
            .then(|| s[r].parse::<u32>().ok())
            .flatten()
    };
    b.len() == 5
        && b[2] == b':'
        && digits(0..2).is_some_and(|h| h < 24)
        && digits(3..5).is_some_and(|m| m < 60)
}

/// The stamp `at` asks for: None when it is not given; an error when it is not a date (YYYY-MM-DD) or a date and time
/// (YYYY-MM-DD HH:MM, or with a T, seconds or a trailing Z or UTC; read as UTC), or when it is after `now` (a stamp).
pub(crate) fn stamp_for(at: &Value, now: &str) -> Result<Option<String>, String> {
    let raw = match at {
        Value::Null => return Ok(None),
        Value::String(s) if s.trim().is_empty() => return Ok(None),
        Value::String(s) => s.trim(),
        other => {
            return Err(format!(
                "at is a date (YYYY-MM-DD) or a date and time (YYYY-MM-DD HH:MM, UTC), not {other}"
            ));
        }
    };
    let bad = || {
        format!(
            "at is a date (YYYY-MM-DD) or a date and time (YYYY-MM-DD HH:MM, UTC), not \"{raw}\""
        )
    };
    let stamp = parse(raw).ok_or_else(bad)?;
    if stamp.as_str() > now {
        return Err(format!(
            "at is in the future ({stamp}; now is {now}): it can only be backdated"
        ));
    }
    Ok(Some(stamp))
}

fn parse(raw: &str) -> Option<String> {
    let date = raw.get(..10).filter(|d| is_day(d))?;
    let rest = &raw[10..];
    if rest.is_empty() {
        return Some(date.to_string());
    }
    let rest = rest.strip_prefix([' ', 'T'])?;
    let rest = rest
        .strip_suffix(" UTC")
        .or_else(|| rest.strip_suffix('Z'))
        .unwrap_or(rest);
    let hhmm = rest.get(..5).filter(|t| is_hhmm(t))?;
    let secs = &rest[5..];
    let secs_ok = secs.is_empty()
        || (secs.len() == 3
            && secs.starts_with(':')
            && secs[1..].parse::<u32>().is_ok_and(|s| s < 60));
    secs_ok.then(|| format!("{date} {hhmm} UTC"))
}

/// Keeps a to-do's backdated completion in step with an update's status: done with `at` sets `data.done_at`, any
/// other status clears it, and done without `at` leaves it as it is.
pub(crate) fn mark_done_at(cur: &Value, c: &Value, at: Option<&str>, data: &mut Value) {
    let Some(status) = c["status"].as_str().filter(|_| cur["type"] == "todo") else {
        return;
    };
    let Some(d) = data.as_object_mut() else {
        return;
    };
    match (status, at) {
        ("done", Some(at)) => {
            d.insert("done_at".into(), Value::String(at.to_string()));
        }
        ("done", None) => {}
        _ => {
            d.shift_remove("done_at");
        }
    }
}

/// `body` with `line` filed in date order: before the first dated line stamped later than it, else at the end. Undated
/// lines (a heading, a paragraph) stay where they are.
pub(crate) fn file_line(body: &str, line: &str) -> String {
    if body.is_empty() {
        return line.to_string();
    }
    let Some(new) = stamp_of(line) else {
        return format!("{body}\n{line}");
    };
    let mut lines: Vec<&str> = body.split('\n').collect();
    match lines
        .iter()
        .position(|l| stamp_of(l).is_some_and(|s| s > new))
    {
        Some(i) => {
            lines.insert(i, line);
            lines.join("\n")
        }
        None => format!("{body}\n{line}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: &str = "2026-12-15 19:40 UTC";

    #[test]
    fn at_takes_a_day_or_a_utc_time_and_never_the_future() {
        assert_eq!(
            stamp_for(&json!("2026-11-02"), NOW).unwrap().as_deref(),
            Some("2026-11-02")
        );
        for t in [
            "2026-11-02 09:05",
            "2026-11-02T09:05",
            "2026-11-02T09:05:59Z",
            "2026-11-02 09:05 UTC",
        ] {
            assert_eq!(
                stamp_for(&json!(t), NOW).unwrap().as_deref(),
                Some("2026-11-02 09:05 UTC"),
                "{t}"
            );
        }
        assert_eq!(stamp_for(&json!(null), NOW).unwrap(), None);
        assert_eq!(stamp_for(&json!(" "), NOW).unwrap(), None);
        assert_eq!(
            stamp_for(&json!("2026-12-15"), NOW).unwrap().as_deref(),
            Some("2026-12-15"),
            "today is fine"
        );
        for bad in [
            "2026-11",
            "2026-02-30",
            "2026-11-02 25:00",
            "2026-11-02 9:05",
            "2026-11-02T09:05+02:00",
            "yesterday",
        ] {
            assert!(
                stamp_for(&json!(bad), NOW)
                    .unwrap_err()
                    .starts_with("at is a date"),
                "{bad}"
            );
        }
        assert!(stamp_for(&json!(20261102), NOW).is_err());
        assert!(
            stamp_for(&json!("2026-12-15 19:41"), NOW)
                .unwrap_err()
                .contains("future")
        );
        assert!(
            stamp_for(&json!("2027-01-01"), NOW)
                .unwrap_err()
                .contains("future")
        );
    }

    #[test]
    fn a_line_is_filed_in_date_order() {
        let body = "Notes on the work.\n2026-11-01 10:00 UTC (claude): one\n2026-11-03 (sam): three\n2026-11-05 08:00 UTC (claude): five";
        let filed = file_line(body, "2026-11-02 12:00 UTC (kyle): two");
        assert_eq!(
            filed,
            "Notes on the work.\n2026-11-01 10:00 UTC (claude): one\n2026-11-02 12:00 UTC (kyle): two\n2026-11-03 (sam): three\n2026-11-05 08:00 UTC (claude): five"
        );
        // a day's line goes before that day's timed lines; a later one at the end
        assert!(file_line(body, "2026-11-05 (kyle): x").ends_with(
            "2026-11-03 (sam): three\n2026-11-05 (kyle): x\n2026-11-05 08:00 UTC (claude): five"
        ));
        assert!(
            file_line(body, "2026-12-15 19:40 UTC (claude): now")
                .ends_with("five\n2026-12-15 19:40 UTC (claude): now")
        );
        // a line older than all of them goes before the first dated line, after the heading
        assert!(
            file_line(body, "2025-01-01 (kyle): first")
                .starts_with("Notes on the work.\n2025-01-01 (kyle): first\n")
        );
        assert_eq!(
            file_line("", "2026-11-02 (kyle): a"),
            "2026-11-02 (kyle): a"
        );
    }

    #[test]
    fn a_stamp_is_read_from_the_start_of_a_line() {
        assert_eq!(
            stamp_of("2026-11-02 09:05 UTC (claude): x"),
            Some("2026-11-02 09:05 UTC")
        );
        assert_eq!(stamp_of("2026-11-02 (claude): x"), Some("2026-11-02"));
        assert_eq!(stamp_of("2026-11-02: shipped"), Some("2026-11-02"));
        assert_eq!(stamp_of("2026-13-02 (claude): x"), None);
        assert_eq!(stamp_of("Done: thing"), None);
        assert_eq!(stamp_of("2026"), None);
    }
}

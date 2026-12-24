//! Journal entries: small daily history, kept as events at importance 0. They are hidden by default, not removed: a
//! question about a day (or up to a week) includes them, a longer range or a plain word search only says how many there
//! are, and raising an entry's importance makes it an ordinary event.

use crate::mcp::Ctx;
use crate::tools::{SUMMARY_COLS, s, to_summary};
use memr_core::date::{bounds, parse_date};
use memr_pg::Pg;
use serde_json::{Value, json};
use uuid::Uuid;

/// The longest range, in days, that shows journal entries without being asked to.
const SHOWN_DAYS: i64 = 7;
/// The longest title made from an entry's text; the whole text is then kept as its detail.
const TITLE_CHARS: usize = 100;

pub(crate) fn is_journal(e: &Value) -> bool {
    e["importance"].as_i64() == Some(0)
}

/// Split events into (ordinary ones, journal entries), each in the order given.
pub(crate) fn split(events: Vec<Value>) -> (Vec<Value>, Vec<Value>) {
    events.into_iter().partition(|e| !is_journal(e))
}

/// What began in the range first, then what was already going on (a job, a home), each in the order given: a question about
/// a day is about what happened on it.
pub(crate) fn begun_first(events: Vec<Value>, from: &str) -> Vec<Value> {
    let (mut begun, on): (Vec<_>, Vec<_>) = events
        .into_iter()
        .partition(|e| s(e, "start").is_some_and(|x| x >= from));
    begun.extend(on);
    begun
}

/// What an answer says about the journal entries it left out.
pub(crate) fn left_out(count: usize, how: &str) -> Value {
    json!({"count": count, "note": format!("Journal entries left out of this list. To see them: {how}.")})
}

/// `kind journal` as the event it is stored as: importance 0, today unless a date is given, in `life` unless a lane is.
/// The text may come as title, name, summary or detail; a long one is shortened for the title and kept whole as the detail.
pub(crate) fn as_event(mut a: Value, today: &str, shared: bool) -> Value {
    let given = |k: &str| {
        s(&a, k)
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(String::from)
    };
    let detail = given("detail");
    let text = given("title")
        .or_else(|| given("name"))
        .or_else(|| given("summary"))
        .or_else(|| detail.clone())
        .unwrap_or_default();
    let title = short_title(&text);
    let o = a.as_object_mut().unwrap();
    if title != text {
        // the whole text is kept, before any details given beside it
        let whole = match detail.filter(|d| *d != text) {
            Some(d) => format!("{text}\n\n{d}"),
            None => text,
        };
        o.insert("detail".into(), json!(whole));
    }
    for k in ["name", "subkind"] {
        o.remove(k);
    }
    o.insert("kind".into(), json!("event"));
    o.insert("title".into(), json!(title));
    for (k, v) in [
        ("importance", json!(0)),
        ("lane", json!("life")),
        ("source", json!("from-assistant")),
        ("confidence", json!("confirmed")),
    ] {
        o.entry(k).or_insert(v);
    }
    if !o.contains_key("start") && !o.contains_key("spans") {
        o.insert("start".into(), json!(today));
    }
    if shared {
        o.entry("private").or_insert(json!(true));
    }
    a
}

/// The first line of a text, cut at a word when it is long.
fn short_title(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    if line.chars().count() <= TITLE_CHARS {
        return line.to_string();
    }
    let cut: String = line.chars().take(TITLE_CHARS).collect();
    let whole = cut.rfind(' ').map_or(cut.as_str(), |i| &cut[..i]);
    format!("{}…", whole.trim_end())
}

/// Days since 1970-01-01 of a `YYYY-MM-DD`.
fn day_number(iso: &str) -> Option<i64> {
    let mut p = iso.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, d) = (p.next()??, p.next()??, p.next()??);
    let y = if m <= 2 { y - 1 } else { y };
    let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    Some(era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468)
}

/// Whether a range is about a day or a few: from its first day to its last (today when it has no end) is a week at most.
pub(crate) fn range_shows(from: Option<&str>, to: Option<&str>, today: &str) -> bool {
    let Some(from) = from else { return false };
    let first = day_number(&bounds(from).0);
    let last = day_number(&bounds(to.unwrap_or(today)).1);
    matches!((first, last), (Some(a), Some(z)) if (0..SHOWN_DAYS).contains(&(z - a)))
}

/// Today where the person is (their time zone, else UTC).
pub(crate) async fn today(cx: &mut Ctx<'_>) -> Result<String, String> {
    let user = cx.user;
    Ok(crate::on_this_day::today(cx.pg, user).await?.0.iso())
}

/// The lowest importance a search shows: what the call asks for, else 0 for a day or a week and 1 for anything else.
pub(crate) async fn min_importance(cx: &mut Ctx<'_>, a: &Value) -> Result<i64, String> {
    if let Some(m) = a["min_importance"].as_i64() {
        return Ok(m);
    }
    let (from, to) = (s(a, "from"), s(a, "to"));
    if from.is_none_or(|f| parse_date(&json!(f)).is_err()) {
        return Ok(1);
    }
    let now = if to.is_none() {
        today(cx).await?
    } else {
        String::new()
    };
    Ok(i64::from(!range_shows(from, to, &now)))
}

/// Whether the namespace has (or may have) other people in it: a journal entry there is private to its author.
pub(crate) async fn is_shared(pg: &mut Pg, user: Uuid, ns: Uuid) -> Result<bool, String> {
    let got = pg
        .json_rows(
            user,
            "select to_jsonb(n.kind) from public.namespaces n where n.id = $1",
            &[&ns],
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(got.first().is_some_and(|k| k != "private"))
}

/// The journal entries about a person, place, org or anything else: linked to it, or naming it in a [[link]]; oldest first.
pub(crate) async fn about(cx: &mut Ctx<'_>, id: &str) -> Result<Vec<Value>, String> {
    let ns = cx.ns;
    let rows = cx.q(&format!("select to_jsonb(e) from (select {SUMMARY_COLS} from public.entry where namespace_id = $1 and kind = 'event' and deleted = false and importance = 0 and id in (select l.from_id from public.link l where l.namespace_id = $1 and l.to_namespace_id = $1 and l.to_id = $2 and l.role <> 'blocked_by') order by sort_start nulls last, id) e"), &[&ns, &id]).await?;
    Ok(rows.iter().map(to_summary).collect())
}

/// Say on a person's (or any note's) page how many journal entries are about it.
pub(crate) async fn count_on_page(
    cx: &mut Ctx<'_>,
    id: &str,
    out: &mut Value,
) -> Result<(), String> {
    let daily = about(cx, id).await?.len();
    if daily > 0 {
        out["journal"] = left_out(daily, &format!("search kind=journal linked_to={id}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_journal_entry_is_an_event_at_importance_0() {
        assert_eq!(
            as_event(
                json!({"kind": "journal", "detail": "Took Daisy to the pool."}),
                "2026-12-24",
                false
            ),
            json!({"kind": "event", "title": "Took Daisy to the pool.", "detail": "Took Daisy to the pool.", "importance": 0,
                "lane": "life", "source": "from-assistant", "confidence": "confirmed", "start": "2026-12-24"})
        );
        let e = as_event(
            json!({"kind": "journal", "name": "Tacos", "start": "2026-12-23", "lane": "travel", "source": "from-sam"}),
            "2026-12-24",
            true,
        );
        assert_eq!(
            e,
            json!({"kind": "event", "title": "Tacos", "importance": 0, "lane": "travel", "source": "from-sam",
                "confidence": "confirmed", "start": "2026-12-23", "private": true})
        );
        // no text at all: the event's own check says a title is needed
        assert_eq!(
            as_event(json!({"kind": "journal"}), "2026-12-24", false)["title"],
            ""
        );
    }

    #[test]
    fn what_began_in_the_range_comes_first() {
        let e = |id: &str, start: &str| json!({"id": id, "start": start});
        let got = begun_first(
            vec![
                e("job", "2020-05-18"),
                e("year", "2026"),
                e("pool", "2026-12-24"),
            ],
            "2026-12-24",
        );
        let ids: Vec<&str> = got.iter().map(|x| x["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["pool", "job", "year"]);
    }

    #[test]
    fn a_long_text_keeps_whole_in_the_detail() {
        let long = "word ".repeat(40).trim().to_string();
        let e = as_event(
            json!({"kind": "journal", "title": long}),
            "2026-12-24",
            false,
        );
        let title = e["title"].as_str().unwrap();
        assert!(
            title.ends_with("word…") && title.chars().count() <= TITLE_CHARS + 1,
            "{title}"
        );
        assert_eq!(e["detail"], long);
        let both = json!({"kind": "journal", "title": long, "detail": "And more."});
        let e = as_event(both, "2026-12-24", false);
        assert_eq!(e["detail"], format!("{long}\n\nAnd more."));
    }

    #[test]
    fn a_day_or_a_week_shows_the_journal() {
        for (from, to, shown) in [
            (Some("2026-03-03"), Some("2026-03-03"), true),
            (Some("2026-02-26"), Some("2026-03-04"), true), // seven days, over a month's end
            (Some("2026-02-26"), Some("2026-03-05"), false),
            (Some("2025-12-30"), Some("2026-01-02"), true),
            (Some("2026-12-21"), None, true), // since Monday
            (Some("2026-12-01"), None, false),
            (Some("2026-03"), Some("2026-03"), false),
            (Some("2025"), Some("2025"), false),
            (None, Some("2026-03-03"), false),
            (Some("2026-03-04"), Some("2026-03-03"), false),
        ] {
            assert_eq!(
                range_shows(from, to, "2026-12-24"),
                shown,
                "{from:?} {to:?}"
            );
        }
        assert_eq!(day_number("1970-01-01"), Some(0));
        assert_eq!(day_number("2000-03-01"), Some(11_017));
    }
}

//! To-dos on the timeline ("tickets"). A to-do with a lane is drawn in that lane like an event: from the first day it had
//! any activity until it was done, or as still going on while it is open. Its activity is every day something happened to
//! it (an edit, a status change; from the change history) and every day a line of its own log is stamped with (a line
//! backdated with `update`'s `at` counts for its own day, see `backdate`), in UTC days. Done ones stay, as history;
//! archived ones are left out.
//!
//! A to-do done on a backdated day (`data.done_at`) ends on that day: it counts as activity, and nothing later does. The
//! edits after it, including the one that set the date, are bookkeeping on finished work, not work on the ticket, so they
//! neither stretch the bar nor list the ticket on the calendar for the day of the edit.
//!
//! The rows have the shape of the app's event summaries, with `kind: "todo"`, the to-do's `todo_status`, its `activity`
//! days and the id of its `log` note (if it has one), so every timeline view can draw them as they draw events.

use memr_core::text::level_for;
use memr_pg::Pg;
use serde_json::{Value, json};
use uuid::Uuid;

/// Every live to-do with a lane, with its activity days and log note.
const SQL: &str = "with t as (
    select id, title, lane, importance, data, visibility, sensitive, private_to from public.entry
    where namespace_id = $1 and kind = 'note' and type = 'todo' and deleted = false and coalesce(lane, '') <> ''
      and coalesce(data->>'status', 'open') <> 'archived'),
  logs as (
    select l.id, l.parent_id, l.body from public.entry l join t on l.parent_id = t.id
    where l.namespace_id = $1 and l.kind = 'note' and l.deleted = false and l.data->>'subkind' = 'log'),
  acts as (
    select t.id as tid, to_char((h.at at time zone 'utc')::date, 'YYYY-MM-DD') as day from t
      join public.history h on h.namespace_id = $1 and h.row_id = t.id and h.tbl in ('event', 'entity')
    union
    select logs.parent_id, (regexp_matches(logs.body, '^(\\d{4}-\\d{2}-\\d{2})', 'gn'))[1] from logs)
  select to_jsonb(x) from (
    select t.*, (select min(l.id) from logs l where l.parent_id = t.id) as log_id,
      coalesce((select jsonb_agg(d.day order by d.day) from (select distinct day from acts where tid = t.id) d), '[]'::jsonb) as activity
    from t order by t.id) x";

/// The to-dos with a lane, as timeline rows (see the module docs); those with no activity at all are left out.
pub(crate) async fn rows(
    pg: &mut Pg,
    user: Uuid,
    ns: Uuid,
) -> Result<Vec<Value>, memr_pg::PgError> {
    Ok(pg
        .json_rows(user, SQL, &[&ns])
        .await?
        .iter()
        .filter_map(row)
        .collect())
}

/// One to-do as a timeline row.
pub(crate) fn row(r: &Value) -> Option<Value> {
    let status = r["data"]["status"].as_str().unwrap_or("open");
    let done = status == "done";
    // a backdated completion: its day, when it is a day
    let done_on = r["data"]["done_at"]
        .as_str()
        .filter(|_| done)
        .and_then(|d| d.get(..10))
        .filter(|d| crate::backdate::stamp_of(d).is_some());
    let mut days: Vec<&str> = r["activity"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .filter(|d| crate::backdate::stamp_of(d).is_some())
        .filter(|d| done_on.is_none_or(|on| *d <= on))
        .collect();
    if let Some(on) = done_on.filter(|on| !days.contains(on)) {
        days.push(on);
        days.sort_unstable();
    }
    let (first, last) = (*days.first()?, *days.last()?);
    let importance = r["importance"].as_i64().unwrap_or(6);
    let mut o = json!({
        "id": r["id"], "kind": "todo", "parent_id": null, "lane": r["lane"], "level": level_for(importance),
        "importance": importance, "title": r["title"], "summary": "",
        "start": first, "start_precision": "day",
        "end": if done && last > first { json!(last) } else { Value::Null },
        "end_precision": if done && last > first { json!("day") } else { Value::Null },
        "ongoing": !done, "date_status": "good_enough", "status": "confirmed", "confidence": "confirmed",
        "visibility": r["visibility"], "sensitive": r["sensitive"], "private": !r["private_to"].is_null(),
        "todo_status": status, "activity": days,
    });
    if !r["log_id"].is_null() {
        o["log_id"] = r["log_id"].clone();
    }
    Some(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_open_ticket_runs_from_its_first_day_and_is_still_going() {
        let r = row(&json!({"id": "todo:fix-login", "title": "Fix login", "lane": "work", "importance": 6,
            "data": {"status": "in_progress"}, "visibility": "private", "sensitive": false, "private_to": null,
            "log_id": "note:fix-login-log", "activity": ["2026-12-01", "2026-12-03"]}))
        .unwrap();
        assert_eq!(r["kind"], "todo");
        assert_eq!(r["start"], "2026-12-01");
        assert_eq!(r["end"], Value::Null);
        assert_eq!(r["ongoing"], true);
        assert_eq!(r["todo_status"], "in_progress");
        assert_eq!(r["activity"], json!(["2026-12-01", "2026-12-03"]));
        assert_eq!(r["log_id"], "note:fix-login-log");
    }

    #[test]
    fn a_done_ticket_ends_on_its_last_day_and_one_with_no_activity_is_left_out() {
        let base = json!({"id": "todo:x", "title": "X", "lane": "work", "importance": 6, "data": {"status": "done"},
            "visibility": "private", "sensitive": false, "private_to": null, "log_id": null});
        let mut r = base.clone();
        r["activity"] = json!(["2026-11-02", "2026-11-09"]);
        let done = row(&r).unwrap();
        assert_eq!(
            (done["end"].as_str(), done["ongoing"].as_bool()),
            (Some("2026-11-09"), Some(false))
        );
        assert!(done.get("log_id").is_none());
        r["activity"] = json!(["2026-11-02"]);
        assert_eq!(
            row(&r).unwrap()["end"],
            Value::Null,
            "done the day it began: one day"
        );
        r["activity"] = json!([]);
        assert!(row(&r).is_none());
    }

    #[test]
    fn a_backdated_completion_ends_the_bar_and_the_activity_on_its_day() {
        let mut r = json!({"id": "todo:x", "title": "X", "lane": "work", "importance": 6,
            "data": {"status": "done", "done_at": "2026-11-09 17:30 UTC"}, "visibility": "private", "sensitive": false,
            "private_to": null, "log_id": null, "activity": ["2026-11-02", "2026-11-05", "2026-12-15"]});
        let done = row(&r).unwrap();
        assert_eq!(done["end"], "2026-11-09");
        assert_eq!(
            done["activity"],
            json!(["2026-11-02", "2026-11-05", "2026-11-09"]),
            "its day counts; the edit that backdated it (today) does not"
        );
        // moved in today with old log lines: the bar runs from the first line to the day it was done
        r["data"]["done_at"] = json!("2026-10-20");
        r["activity"] = json!(["2026-10-01", "2026-12-15"]);
        let moved = row(&r).unwrap();
        assert_eq!(
            (moved["start"].as_str(), moved["end"].as_str()),
            (Some("2026-10-01"), Some("2026-10-20"))
        );
        // nothing before it: just that day
        r["activity"] = json!(["2026-12-15"]);
        let one = row(&r).unwrap();
        assert_eq!(
            (one["start"].as_str(), one["end"].as_str()),
            (Some("2026-10-20"), None)
        );
        assert_eq!(one["activity"], json!(["2026-10-20"]));
        // reopened (done_at is cleared then, but a stale one is ignored anyway): today counts again
        r["data"] = json!({"status": "open", "done_at": "2026-10-20"});
        assert_eq!(row(&r).unwrap()["activity"], json!(["2026-12-15"]));
    }
}

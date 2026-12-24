//! `on_this_day`: the person's events dated to a month and day in earlier years ("five years ago today"). Only events
//! with a day-precise start count; they are read as the person, so row-level security decides what they see. The date
//! defaults to today in the person's time zone (their preference), else UTC.

use crate::mcp::Ctx;
use memr_pg::Pg;
use serde_json::{Value, json};
use uuid::Uuid;

/// The most events one answer lists unless asked for fewer.
pub const DEFAULT_LIMIT: i64 = 50;

/// The day asked about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Day {
    pub year: i32,
    pub month: u32,
    pub day: u32,
}

impl Day {
    /// `YYYY-MM-DD`.
    pub fn iso(&self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    /// The `MM-DD` endings an event's date may have to fall on this day: on 28 February of a year with no 29th, the
    /// 29th of leap years too, so a leap-day event still comes up once a year.
    pub fn month_days(&self) -> Vec<String> {
        let mut out = vec![format!("{:02}-{:02}", self.month, self.day)];
        if self.month == 2 && self.day == 28 && !leap(self.year) {
            out.push("02-29".into());
        }
        out
    }
}

fn leap(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in(year: i32, month: u32) -> u32 {
    match month {
        2 if leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// `YYYY-MM-DD`, or `MM-DD` in `this_year`. A day that does not exist is refused in words an assistant can act on;
/// `MM-DD` may name 29 February in any year.
pub fn parse_day(raw: &str, this_year: i32) -> Result<Day, String> {
    let bad = || format!("date must be YYYY-MM-DD or MM-DD (a real day): {raw}");
    let parts: Vec<&str> = raw.split('-').collect();
    let (year, md) = match parts.as_slice() {
        [y, m, d] if y.len() == 4 => (y.parse().map_err(|_| bad())?, (*m, *d)),
        [m, d] => (this_year, (*m, *d)),
        _ => return Err(bad()),
    };
    let (Ok(month), Ok(day)) = (md.0.parse::<u32>(), md.1.parse::<u32>()) else {
        return Err(bad());
    };
    if md.0.len() != 2 || md.1.len() != 2 || !(1..=12).contains(&month) {
        return Err(bad());
    }
    let last = if parts.len() == 2 && month == 2 {
        29
    } else {
        days_in(year, month)
    };
    if day == 0 || day > last {
        return Err(bad());
    }
    Ok(Day { year, month, day })
}

/// Today where the person is: their time zone preference when it names a real zone, else UTC. Returns the day and the
/// zone used.
pub async fn today(pg: &mut Pg, user: Uuid) -> Result<(Day, String), String> {
    let rows = pg
        .json_rows(
            user,
            "select jsonb_build_object('today', to_char((now() at time zone z.name)::date, 'YYYY-MM-DD'), 'zone', z.name) \
             from (select coalesce((select p.timezone from public.user_preferences p where p.user_id = auth.uid() \
                     and exists (select 1 from pg_catalog.pg_timezone_names t where t.name = p.timezone)), 'UTC') as name) z",
            &[],
        )
        .await
        .map_err(|e| e.to_string())?;
    let row = rows.into_iter().next().unwrap_or_default();
    let day = parse_day(row["today"].as_str().unwrap_or(""), 0)?;
    Ok((day, row["zone"].as_str().unwrap_or("UTC").to_string()))
}

/// The day a call asks about: its `date`, or today. The zone is given only when the day was today's.
pub async fn day_asked(
    pg: &mut Pg,
    user: Uuid,
    date: Option<&str>,
) -> Result<(Day, Option<String>), String> {
    let (now, zone) = today(pg, user).await?;
    match date {
        Some(raw) => Ok((parse_day(raw, now.year)?, None)),
        None => Ok((now, Some(zone))),
    }
}

/// The person's events in `ns` that start on `day`'s month and day in an earlier year, oldest first.
async fn events_on(cx: &mut Ctx<'_>, day: &Day) -> Result<Vec<Value>, String> {
    let (ns, ends, year) = (cx.ns, day.month_days(), day.year);
    cx.q(
        "select to_jsonb(e) from (select id, start_date as date, title, summary, lane, importance, sensitive, private_to is not null as private \
         from public.entry where namespace_id = $1 and kind = 'event' and not deleted \
           and start_date ~ '^\\d{4}-\\d{2}-\\d{2}$' and substr(start_date, 6, 5) = any ($2::text[]) \
           and substr(start_date, 1, 4)::int < $3 \
         order by start_date, title, id) e",
        &[&ns, &ends, &year],
    )
    .await
}

/// The tool: `date` (default today), `limit`.
pub(crate) async fn on_this_day(cx: &mut Ctx<'_>, a: &Value) -> Result<Value, String> {
    if !cx.plan_allows("event").await? {
        return Ok(json!({"events": [], "note": crate::tools::NOT_ON_PLAN}));
    }
    let user = cx.user;
    let (day, zone) = day_asked(cx.pg, user, a["date"].as_str()).await?;
    let limit = a["limit"].as_i64().unwrap_or(DEFAULT_LIMIT).clamp(1, 200) as usize;
    let (all, daily) = crate::journal::split(events_on(cx, &day).await?);
    let total = all.len();
    let events: Vec<Value> = all
        .into_iter()
        .take(limit)
        .map(|mut e| {
            e.as_object_mut().map(|o| o.remove("importance"));
            for k in ["sensitive", "private"] {
                if e[k] != true {
                    e.as_object_mut().map(|o| o.remove(k));
                }
            }
            e
        })
        .collect();
    let mut out = json!({"date": day.iso(), "time_zone": zone, "events": events});
    if !daily.is_empty() {
        out["journal"] = crate::journal::left_out(
            daily.len(),
            "search with from and to set to that day in the year you want",
        );
    }
    if total > limit {
        out["total"] = json!(total);
        out["note"] = json!(format!(
            "Showing the {limit} oldest of {total}. Call again with a higher limit (at most 200) for more."
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_is_a_real_day_in_either_spelling() {
        assert_eq!(
            parse_day("2024-02-29", 2026).unwrap(),
            Day {
                year: 2024,
                month: 2,
                day: 29
            }
        );
        assert_eq!(parse_day("07-04", 2026).unwrap().iso(), "2026-07-04");
        // a leap day asked for by month and day only is fine in any year
        assert_eq!(parse_day("02-29", 2026).unwrap().iso(), "2026-02-29");
        for bad in [
            "2025-02-29",
            "2026-13-01",
            "2026-04-31",
            "2026-1-05",
            "12/15",
            "15",
            "",
            "2026-00-10",
        ] {
            assert!(parse_day(bad, 2026).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_28th_of_february_brings_leap_days_in_a_common_year() {
        assert_eq!(
            parse_day("2027-02-28", 0).unwrap().month_days(),
            ["02-28", "02-29"]
        );
        assert_eq!(parse_day("2028-02-28", 0).unwrap().month_days(), ["02-28"]);
        assert_eq!(parse_day("2026-12-15", 0).unwrap().month_days(), ["12-15"]);
    }
}

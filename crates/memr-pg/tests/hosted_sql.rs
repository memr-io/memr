//! Integration tests against a Postgres that has the hosted migrations applied (db/test.sh sets this up).
//! Skipped (and say so) when MEMR_TEST_PG is not set.

use memr_core::NewEntry;
use memr_pg::Pg;
use serde_json::json;
use uuid::Uuid;

async fn pg() -> Option<(Pg, uuid::Uuid, uuid::Uuid)> {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        eprintln!("skipped: MEMR_TEST_PG not set (run db/test.sh)");
        return None;
    };
    let mut pg = Pg::connect(&url).await.expect("connect");
    let (user, ns) = pg
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .expect("bootstrap");
    Some((pg, user, ns))
}

fn unique(prefix: &str) -> String {
    format!("{prefix} {}", &Uuid::new_v4().simple().to_string()[..8])
}

#[tokio::test]
async fn bootstrap_is_idempotent_and_single_user() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let (u2, n2) = pg
        .bootstrap_owner("someone-else@selfhost.test", "personal")
        .await
        .unwrap();
    assert_eq!((user, ns), (u2, n2)); // a second call never creates a second person
    let limits = pg.namespace_limits(user, ns).await.unwrap();
    // the license terms are the hosted `personal` plan: one seat, effectively unlimited writes
    assert_eq!(
        (limits["plan"].as_str(), limits["seat_cap"].as_i64()),
        (Some("personal"), Some(1))
    );
    assert!(limits["writes_left"].as_i64().unwrap() > 1_000_000);
}

/// Starting up (`memrd init`) runs the guards while a service may be in the middle of a write: each waits its turn.
#[tokio::test]
async fn starting_up_during_a_write_does_not_deadlock() {
    let Some((mut starting, ..)) = pg().await else {
        return;
    };
    let url = std::env::var("MEMR_TEST_PG").unwrap();
    let (writer, conn) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    // what saving an entry locks, in its order: the entry, then (a moment later) the person it belongs to
    writer
        .batch_execute("begin; lock table public.entry in row exclusive mode")
        .await
        .unwrap();
    let start = tokio::spawn(async move { starting.migrate_schema().await.map(|_| ()) });
    let waiting = "select count(*) from pg_locks where relation = 'public.entry'::regclass and mode = 'ShareLock' and not granted";
    while writer
        .query_one(waiting, &[])
        .await
        .unwrap()
        .get::<_, i64>(0)
        == 0
    {
        assert!(!start.is_finished(), "startup waits for the write");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    writer
        .batch_execute("lock table auth.users in row share mode; commit")
        .await
        .expect("the write finishes");
    start.await.unwrap().expect("startup finishes after it");
}

#[tokio::test]
async fn add_search_get_revert_through_hosted_sql() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let title = unique("Dentist");
    let new = NewEntry {
        kind: "note".into(),
        title: title.clone(),
        body: "Cleaning booked, bring the insurance card".into(),
        ..Default::default()
    };
    let added = pg.add(user, ns, &new, Some("test")).await.unwrap();
    assert!(added.id.starts_with("note:dentist-"));

    let found = pg
        .search_entries(user, ns, Some(&title), None, None, 5)
        .await
        .unwrap();
    assert_eq!(found[0]["id"], added.id.as_str());

    let got = pg.get_entry(user, ns, &added.id).await.unwrap().unwrap();
    assert_eq!(
        (got["title"].as_str(), got["source"].as_str()),
        (Some(title.as_str()), Some("from-assistant"))
    );

    // (tests share one namespace and run in parallel, so look for our change, not "the latest")
    let log = pg.recent_changes(user, ns, 100, None, None).await.unwrap();
    assert!(
        log.as_array()
            .unwrap()
            .iter()
            .any(|c| c["change"] == added.change.unwrap()),
        "{log}"
    );

    pg.revert_change(user, ns, added.change.unwrap(), false)
        .await
        .unwrap();
    assert!(pg.get_entry(user, ns, &added.id).await.unwrap().is_none()); // reverting an add hides the entry
}

#[tokio::test]
async fn events_use_hosted_rules_and_ids() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let title = unique("Moved to Denver");
    let ev = NewEntry {
        kind: "event".into(),
        title: title.clone(),
        start: Some("2019-08".into()),
        lane: Some("home".into()),
        confidence: Some("confirmed".into()),
        source: Some("from-sam".into()),
        ..Default::default()
    };
    let added = pg.add(user, ns, &ev, None).await.unwrap();
    assert!(added.id.starts_with("ev:2019-08-moved-to-denver-"));
    let got = pg.get_entry(user, ns, &added.id).await.unwrap().unwrap();
    assert_eq!(
        (
            got["sort_end"].as_str(),
            got["date_status"].as_str(),
            got["lane"].as_str()
        ),
        (Some("2019-08-31"), Some("needs_date"), Some("home"))
    );
    // the same event twice does not collide
    let again = pg.add(user, ns, &ev, None).await.unwrap();
    assert_ne!(again.id, added.id);
    // validation messages are hosted's
    let bad = NewEntry {
        kind: "event".into(),
        title: "Trip".into(),
        ..Default::default()
    };
    assert_eq!(
        pg.add(user, ns, &bad, None).await.unwrap_err().to_string(),
        "title and lane are required for an event"
    );
}

#[tokio::test]
async fn people_are_unique_by_name() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let name = unique("Sam Lee");
    let p = NewEntry {
        kind: "person".into(),
        title: name.clone(),
        ..Default::default()
    };
    let first = pg.add(user, ns, &p, None).await.unwrap();
    let err = pg.add(user, ns, &p, None).await.unwrap_err().to_string();
    assert_eq!(
        err,
        format!("already exists as {} ({name}); update it instead", first.id)
    );
}

#[tokio::test]
async fn update_and_hosted_revert_rule() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let a = pg
        .add(
            user,
            ns,
            &NewEntry {
                kind: "note".into(),
                title: unique("Plan"),
                body: "v1".into(),
                ..Default::default()
            },
            None,
        )
        .await
        .unwrap();
    let u1 = pg
        .update(user, ns, &a.id, &json!({"detail": "v2"}), None)
        .await
        .unwrap();
    let u2 = pg
        .update(user, ns, &a.id, &json!({"detail": "v3"}), None)
        .await
        .unwrap();
    // hosted's rule, whatever we think of it: an older change cannot be reverted under a newer one...
    let err = pg
        .revert_change(user, ns, u1.change.unwrap(), false)
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("was changed again after change"), "{err}");
    // ...the newest can, and then v2 is back
    pg.revert_change(user, ns, u2.change.unwrap(), false)
        .await
        .unwrap();
    assert_eq!(
        pg.get_entry(user, ns, &a.id).await.unwrap().unwrap()["body"],
        "v2"
    );
}

#[tokio::test]
async fn rls_hides_other_people_s_data() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let stranger = Uuid::new_v4(); // not in auth.users: no memberships, so no rows and no writes
    assert!(
        pg.get_entry(stranger, ns, "person:nobody")
            .await
            .unwrap()
            .is_none()
    );
    let new = NewEntry {
        kind: "note".into(),
        title: unique("Intruder"),
        ..Default::default()
    };
    assert!(pg.add(stranger, ns, &new, None).await.is_err());
    let _ = user;
}

#[tokio::test]
async fn the_database_itself_refuses_a_second_user() {
    let Some((mut pg, ..)) = pg().await else {
        return;
    };
    let url = std::env::var("MEMR_TEST_PG").unwrap();
    // a second sign-up, bypassing the service entirely (as a rogue GoTrue or psql session would)
    let (c, conn) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    let err = c
        .execute(
            "insert into auth.users (id, email) values (gen_random_uuid(), 'second@selfhost.test')",
            &[],
        )
        .await
        .unwrap_err();
    assert!(
        err.as_db_error()
            .unwrap()
            .message()
            .contains("licensed for one user")
    );
    let _ = &mut pg;
}

#[tokio::test]
async fn a_tool_call_is_logged_only_for_a_member_and_only_ids_and_sizes() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let tool = unique("tooltest").replace(' ', "_");
    let ids = vec!["note:a".to_string(), "todo:b".to_string()];
    pg.record_tool_call(
        user,
        ns,
        &tool,
        Some("s1"),
        120,
        2,
        false,
        false,
        &ids,
        None,
    )
    .await
    .unwrap();
    // a stranger asking to log into this namespace records nothing, and is told nothing
    let stranger = Uuid::new_v4();
    pg.record_tool_call(stranger, ns, &tool, None, 1, 0, false, false, &[], None)
        .await
        .unwrap();
    let rows = pg.tool_calls(user, ns, 50).await.unwrap();
    let mine: Vec<_> = rows
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["tool"] == tool.as_str())
        .collect();
    assert_eq!(mine.len(), 1);
    assert_eq!(
        (
            mine[0]["result_bytes"].as_i64(),
            mine[0]["result_count"].as_i64(),
            mine[0]["session_id"].as_str()
        ),
        (Some(120), Some(2), Some("s1"))
    );
    assert_eq!(mine[0]["entry_ids"], json!(ids));
    assert!(
        pg.tool_calls(stranger, ns, 50)
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
}

/// Add a note with this title and body to `ns`; its id.
async fn add_note(pg: &mut Pg, user: Uuid, ns: Uuid, title: String, body: String) -> String {
    let entry = NewEntry {
        kind: "note".into(),
        title,
        body,
        ..Default::default()
    };
    pg.add(user, ns, &entry, Some("test")).await.unwrap().id
}

/// One logged call in a session: the tool, whether it was an empty search, the ids it returned and any words.
type LoggedCall = (
    &'static str,
    String,
    bool,
    Vec<String>,
    Option<&'static str>,
);

async fn log_calls(pg: &mut Pg, user: Uuid, ns: Uuid, bytes: i32, calls: Vec<LoggedCall>) {
    for (tool, session, empty, ids, words) in calls {
        let n = i32::try_from(ids.len()).unwrap();
        pg.record_tool_call(
            user,
            ns,
            tool,
            Some(&session),
            bytes,
            n,
            empty,
            false,
            &ids,
            words,
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn the_usage_report_counts_reads_and_suggests_changes_without_the_log_holding_text() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let name = unique("Report note");
    let id = add_note(&mut pg, user, ns, name.clone(), "x ".repeat(4000)).await;
    let session = unique("rep-sess");
    let reads = (0..4).map(|_| ("get", session.clone(), false, vec![id.clone()], None));
    log_calls(&mut pg, user, ns, 8200, reads.collect()).await;
    pg.record_tool_call(
        user,
        ns,
        "search",
        Some(&session),
        20,
        0,
        true,
        false,
        &[],
        None,
    )
    .await
    .unwrap();
    let r = pg.usage_report(user, ns, 30).await.unwrap();
    let mine = r["notes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == id.as_str())
        .expect("the note is in the report");
    assert_eq!(
        (mine["reads"].as_i64(), mine["name"].as_str()),
        (Some(4), Some(name.as_str()))
    );
    assert!(mine["size"].as_i64().unwrap() >= 8000);
    assert_eq!(mine["bytes_served"].as_i64(), Some(4 * 8200));
    let split = r["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["action"] == "split" && s["ids"][0] == id.as_str());
    assert!(
        split,
        "a big note read four times is suggested for splitting: {}",
        r["suggestions"]
    );
    assert!(r["empty_searches"]["count"].as_i64().unwrap() >= 1);
    let visit = r["visits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["visit"] == session.as_str())
        .expect("the client's session is a visit");
    assert_eq!(
        (
            visit["calls"].as_i64(),
            visit["empty_searches"].as_i64(),
            visit["notes_read"].as_i64()
        ),
        (Some(5), Some(1), Some(1))
    );
    // a stranger gets an empty report
    let other = pg.usage_report(Uuid::new_v4(), ns, 30).await.unwrap();
    assert_eq!(other["totals"]["calls"].as_i64(), Some(0));
    // days is clamped, so asking for nonsense is not an error
    assert!(pg.usage_report(user, ns, 100000).await.unwrap()["days"].as_i64() == Some(45));
}

/// The notes of the suggestion test: one missed by a search, one slow to find, one never read, one other, one that
/// open_project serves, and an open to-do (its title is its status, so it is not opened).
async fn add_report_notes(pg: &mut Pg, user: Uuid, ns: Uuid) -> [String; 6] {
    let mut ids = Vec::new();
    for title in [
        "Budget sheet",
        "Deep note",
        "Ignored note",
        "Other note",
        "Project log",
    ] {
        ids.push(add_note(pg, user, ns, unique(title), "short".into()).await);
    }
    let todo = NewEntry {
        kind: "todo".into(),
        title: unique("Fix the thing: merged; left: Kyle tries it"),
        ..Default::default()
    };
    ids.push(pg.add(user, ns, &todo, Some("test")).await.unwrap().id);
    <[String; 6]>::try_from(ids).unwrap()
}

/// The calls the suggestion test logs, each visit its own client session:
///  * two visits miss `missed` with an empty search for "quarterly money", find it with another search, then read it;
///  * two visits read `slow` after three searches for it (two empty, one returning it), beside three searches that
///    returned only `other` (another chat's, or a listing) and do not count;
///  * five searches return `ignored`, `served` and `todo`; nothing reads them, but open_project served `served`;
///  * `other` is read after an empty probe with no search finding it, and after an empty duplicate check followed by an add:
///    neither is a miss.
fn report_calls(n: &[String; 6]) -> Vec<LoggedCall> {
    let [missed, slow, ignored, other, served, todo] = n.clone();
    let mut calls: Vec<LoggedCall> = Vec::new();
    for _ in 0..2 {
        let v = unique("miss");
        calls.push(("search", v.clone(), true, vec![], Some("quarterly money")));
        calls.push(("search", v.clone(), false, vec![missed.clone()], None));
        calls.push(("get", v, false, vec![missed.clone()], None));
    }
    for _ in 0..2 {
        let v = unique("hunt");
        for _ in 0..3 {
            calls.push(("search", v.clone(), false, vec![other.clone()], None));
        }
        calls.push(("search", v.clone(), true, vec![], None));
        calls.push(("search", v.clone(), true, vec![], None));
        calls.push(("search", v.clone(), false, vec![slow.clone()], None));
        calls.push(("get", v, false, vec![slow.clone()], None));
    }
    let v = unique("skim");
    calls.push(("open_project", v.clone(), false, vec![served.clone()], None));
    for _ in 0..5 {
        calls.push((
            "search",
            v.clone(),
            false,
            vec![ignored.clone(), served.clone(), todo.clone()],
            None,
        ));
    }
    for _ in 0..2 {
        let v = unique("probe");
        calls.push(("search", v.clone(), true, vec![], Some("zzqx probe")));
        calls.push(("get", v, false, vec![other.clone()], None));
        let v = unique("dup");
        calls.push(("search", v.clone(), true, vec![], Some("new thing")));
        calls.push(("add", v.clone(), false, vec![], None));
        calls.push(("search", v.clone(), false, vec![other.clone()], None));
        calls.push(("get", v, false, vec![other.clone()], None));
    }
    calls
}

fn assert_no_suggestion(report: &serde_json::Value, action: &str, id: &str, why: &str) {
    let found = report["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["action"] == action && s["ids"][0] == id);
    assert!(!found, "{why}: {}", report["suggestions"]);
}

#[tokio::test]
async fn the_usage_report_names_the_words_a_note_was_missed_by_and_finds_slow_and_unread_notes() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let notes = add_report_notes(&mut pg, user, ns).await;
    let [missed, slow, ignored, other, served, todo] = notes.clone();
    log_calls(&mut pg, user, ns, 50, report_calls(&notes)).await;
    let r = pg.usage_report(user, ns, 30).await.unwrap();
    let find = |action: &str, id: &str| {
        r["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["action"] == action && s["ids"][0] == id)
            .cloned()
            .unwrap_or_else(|| panic!("no {action} for {id}: {}", r["suggestions"]))
    };
    let retitle = find("retitle", &missed);
    assert_eq!(retitle["words"], json!(["quarterly money"]));
    assert!(
        retitle["reason"]
            .as_str()
            .unwrap()
            .contains("\"quarterly money\""),
        "{retitle}"
    );
    assert!(
        find("hard_to_find", &slow)["reason"]
            .as_str()
            .unwrap()
            .contains("in 2 visits")
    );
    assert!(
        find("unread", &ignored)["reason"]
            .as_str()
            .unwrap()
            .contains("5 searches")
    );
    assert!(
        find("hard_to_find", &slow)["reason"]
            .as_str()
            .unwrap()
            .contains("took 3.0 searches on average"),
        "only the searches that looked for it count"
    );
    for (action, id, why) in [
        (
            "retitle",
            &other,
            "a probe or a duplicate check is not a miss",
        ),
        ("unread", &served, "open_project served it"),
        ("unread", &todo, "an open to-do's title is its status"),
    ] {
        assert_no_suggestion(&r, action, id, why);
    }
    assert_eq!(r["keeps_words"], true);
    let recent = r["empty_searches"]["recent"].as_array().unwrap();
    assert!(
        recent.iter().any(|e| e["words"] == "quarterly money"),
        "{recent:?}"
    );
    // a search that found something keeps no words, even when it is given some
    pg.record_tool_call(
        user,
        ns,
        "search",
        None,
        50,
        1,
        false,
        false,
        std::slice::from_ref(&other),
        Some("kept?"),
    )
    .await
    .unwrap();
    let mine = pg.tool_calls(user, ns, 1).await.unwrap();
    assert!(
        mine[0].get("search_words").is_none(),
        "the log's reader never returns words: {mine}"
    );
}

#[tokio::test]
async fn the_usage_log_keeps_45_days_and_logging_a_call_trims_what_is_older() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let url = std::env::var("MEMR_TEST_PG").unwrap();
    let (c, conn) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    let tool = unique("aged");
    let backdate =
        "insert into public.tool_calls (namespace_id, tool, result_bytes, result_count, at)
                    values ($1, $2, 1, 0, now() - make_interval(days => $3))";
    for days in [46, 44] {
        c.execute(backdate, &[&ns, &tool, &days]).await.unwrap();
    }
    pg.record_tool_call(user, ns, "whoami", None, 1, 0, false, false, &[], None)
        .await
        .unwrap();
    let left: Vec<i32> = c
        .query(
            "select extract(day from now() - at)::int from public.tool_calls where tool = $1 order by at",
            &[&tool],
        )
        .await
        .unwrap()
        .iter()
        .map(|r| r.get(0))
        .collect();
    assert_eq!(
        left,
        vec![44],
        "the 46-day-old row is gone, the 44-day-old one stays"
    );
}

/// Search was found taking 8 s in production with a few hundred entries: its last step scanned every readable entry once per
/// match, checking row-level security on each row each time (30 matches x N entries). With 4000 entries that took 20 s on a
/// laptop; reading the matches from the candidates already checked takes about 1.5 s. The limit is generous so a slow machine
/// passes, and far below what the scan costs.
#[tokio::test]
async fn search_cost_does_not_grow_with_every_entry_per_match() {
    let Some((mut pg, user, ns)) = pg().await else {
        return;
    };
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    let word = format!("perfword{tag}");
    pg.exec_service(
        "insert into public.entry (namespace_id, id, kind, type, title, body)
         select $1, 'note:perf-' || $2::text || '-' || i, 'note', 'note',
                case when i % 100 = 0 then $3::text || ' item ' || i else 'Filler ' || i end, 'filler text ' || i
         from generate_series(1, 4000) i",
        &[&ns, &tag, &word],
    )
    .await
    .unwrap();
    let started = std::time::Instant::now();
    let found = pg
        .search_entries(user, ns, Some(&word), None, None, 30)
        .await
        .unwrap();
    let took = started.elapsed();
    let _ = pg
        .exec_service(
            "delete from public.entry where namespace_id = $1 and id like 'note:perf-' || $2::text || '-%'",
            &[&ns, &tag],
        )
        .await;
    assert_eq!(found.as_array().unwrap().len(), 30, "{found}");
    assert!(
        took < std::time::Duration::from_secs(8),
        "search over 4000 entries took {took:?}"
    );
}

/// The policies ask once per query which namespaces the caller may read or write
/// (db/migrations/20261209100000_policies_check_namespace_once.sql). Those arrays must hold exactly the namespaces
/// for which the per-row private.can_read / can_write say yes, for every member role and namespace state.
#[tokio::test]
async fn policy_namespace_arrays_match_can_read_and_can_write() {
    let Some((_pg, user, ns)) = pg().await else {
        return;
    };
    let url = std::env::var("MEMR_TEST_PG").unwrap();
    let (mut c, conn) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    let tx = c.transaction().await.unwrap(); // rolled back: the role and state changes never stay
    let agree = |who: Uuid| {
        format!(
            "select set_config('request.jwt.claims', '{{\"sub\":\"{who}\",\"role\":\"authenticated\"}}', true); \
             select (select coalesce(array_agg(id order by id), '{{}}') from public.namespaces where private.can_read(id)) \
                      = (select coalesce(array_agg(x order by x), '{{}}') from unnest(private.readable_namespaces()) x) \
                and (select coalesce(array_agg(id order by id), '{{}}') from public.namespaces where private.can_write(id)) \
                      = (select coalesce(array_agg(x order by x), '{{}}') from unnest(private.writable_namespaces()) x)"
        )
    };
    let check = |what: String| {
        let tx = &tx;
        async move {
            let msgs = tx.simple_query(&what).await.unwrap();
            let last = msgs
                .iter()
                .filter_map(|m| match m {
                    tokio_postgres::SimpleQueryMessage::Row(r) => r.get(0).map(String::from),
                    _ => None,
                })
                .last()
                .unwrap();
            assert_eq!(last, "t", "{what}");
        }
    };
    check(agree(Uuid::new_v4())).await; // a stranger: both empty
    for role in ["owner", "admin", "member", "read_only"] {
        for state in ["active", "read_only", "export_only", "hidden"] {
            tx.execute(
                "update public.namespace_members set role = $3 where namespace_id = $1 and user_id = $2",
                &[&ns, &user, &role],
            )
            .await
            .unwrap();
            tx.execute(
                "update public.namespaces set state = $2 where id = $1",
                &[&ns, &state],
            )
            .await
            .unwrap();
            check(agree(user)).await;
        }
    }
    tx.rollback().await.unwrap();
}

/// A 384-number vector at cosine distance `d` from the query's direction (axis 0), leaning towards axis `k`, so each
/// entry can sit at a chosen distance from the query and from the others (`k` is 1 or more; `vec_at(0.0, 1)` is the query).
fn vec_at(d: f64, k: usize) -> String {
    let mut v = vec![0f64; 384];
    v[k] = (1.0 - (1.0 - d) * (1.0 - d)).sqrt();
    v[0] = 1.0 - d;
    format!(
        "[{}]",
        v.iter()
            .map(|x| x.to_string())
            .collect::<Vec<_>>()
            .join(",")
    )
}

type VecEntry<'a> = (String, &'a str, i16, Option<f64>);

/// Adds `entries` (title, kind, importance, distance from the query or none for no vector) to the namespace, in `tx`.
async fn add_with_vectors(
    tx: &tokio_postgres::Transaction<'_>,
    ns: Uuid,
    entries: &[VecEntry<'_>],
) {
    let tag = Uuid::new_v4().simple().to_string()[..8].to_string();
    for (i, (title, kind, importance, d)) in entries.iter().enumerate() {
        let id = format!("{kind}:vec-{tag}-{i}");
        let (k, t, lane) = if *kind == "event" {
            ("event", "event", Some("life"))
        } else {
            ("note", *kind, None)
        };
        tx.execute(
            "insert into public.entry (namespace_id, id, kind, type, title, importance, lane) values ($1, $2, $3, $4, $5, $6, $7)",
            &[&ns, &id, &k, &t, title, importance, &lane],
        )
        .await
        .unwrap();
        if let Some(d) = d {
            tx.execute(
                "insert into public.embedding (namespace_id, entry_id, model, dim, text_hash, vec)
                 values ($1, $2, private.embed_model(), 384, 'test', $3::text::extensions.vector)",
                &[&ns, &id, &vec_at(*d, i + 2)],
            )
            .await
            .unwrap();
        }
    }
}

/// Search with a chosen query vector over entries with chosen vectors, inside a transaction that is rolled back. The
/// namespace's other vectors are set aside (in the same transaction) so the meaning leg sees only these entries.
/// Returns (title, match) in the order search gave them.
async fn search_with_vectors(
    query: &str,
    entries: &[VecEntry<'_>],
) -> Option<Vec<(String, String)>> {
    let (_pg, user, ns) = pg().await?;
    let url = std::env::var("MEMR_TEST_PG").unwrap();
    let (mut c, conn) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(conn);
    let tx = c.transaction().await.unwrap();
    tx.execute(
        "delete from public.embedding where namespace_id = $1",
        &[&ns],
    )
    .await
    .unwrap();
    add_with_vectors(&tx, ns, entries).await;
    tx.batch_execute(&format!(
        "set local role authenticated; select set_config('request.jwt.claims', '{{\"sub\":\"{user}\",\"role\":\"authenticated\"}}', true)"
    ))
    .await
    .unwrap();
    let rows = tx
        .query(
            "select title, match from public.search_entries(array[$1]::uuid[], $2::text, null, null, null, null, null, null, 25, $3::text)",
            &[&ns, &query, &vec_at(0.0, 1)],
        )
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    Some(rows.iter().map(|r| (r.get(0), r.get(1))).collect())
}

/// `n` entries the query has nothing to do with, spread evenly from `lo` to `hi` (gte-small puts unrelated text about 0.20
/// to 0.25 from a query; a short or common query, like "a", sits closer to everything).
fn crowd(n: usize, lo: f64, hi: f64) -> Vec<VecEntry<'static>> {
    (0..n)
        .map(|i| {
            (
                format!("Unrelated {i}"),
                "event",
                5,
                Some(lo + (hi - lo) * i as f64 / n as f64),
            )
        })
        .collect()
}

/// Found 2026-12-08: an important entry that only means something close ("Born", importance 10) came before the entry
/// holding the very word searched for (a to-do, which has no vector, so it was found by keyword alone). Keyword and
/// meaning ranks counted the same, and importance broke the tie towards "Born".
#[tokio::test]
async fn a_keyword_hit_ranks_above_a_meaning_only_match() {
    let word = format!("exactword{}", &Uuid::new_v4().simple().to_string()[..8]);
    let mut entries = crowd(25, 0.20, 0.25);
    entries.push(("Born".into(), "event", 10, Some(0.08)));
    entries.push((format!("Fix the {word} thing"), "todo", 5, None));
    let Some(got) = search_with_vectors(&word, &entries).await else {
        return;
    };
    assert_eq!(
        got[0],
        (format!("Fix the {word} thing"), "keyword".into()),
        "{got:?}"
    );
    assert_eq!(
        got[1],
        ("Born".into(), "meaning".into()),
        "a close meaning match still follows: {got:?}"
    );
}

/// Found 2026-12-08: a query that means nothing ("xyzzy") came back with the nearest entries once there were enough of
/// them, because with many entries one always falls under the distance limit by chance. A meaning match now has to stand
/// out from the query's distance to the rest; a real one (0.10 against a crowd at 0.20 and up) still does.
#[tokio::test]
async fn a_query_that_means_nothing_finds_nothing_among_many_entries() {
    let mut entries = crowd(40, 0.18, 0.22);
    entries.push(("Near by chance".into(), "event", 5, Some(0.165))); // under embedding.max_distance (0.17)
    let Some(got) = search_with_vectors("xyzzy", &entries).await else {
        return;
    };
    assert_eq!(got, vec![], "nonsense found something");

    let mut entries = crowd(40, 0.20, 0.25);
    entries.push(("Dentist appointment".into(), "event", 5, Some(0.10)));
    let got = search_with_vectors("tooth doctor", &entries).await.unwrap();
    assert_eq!(
        got,
        vec![("Dentist appointment".to_string(), "meaning".to_string())]
    );
}

/// With only a few entries there is no crowd to compare with: the distance limit alone decides, as before.
#[tokio::test]
async fn a_small_namespace_still_finds_by_meaning() {
    let entries = vec![
        ("Dentist appointment".to_string(), "event", 5, Some(0.12)),
        ("Lasagna".into(), "note", 5, Some(0.24)),
    ];
    let Some(got) = search_with_vectors("tooth doctor", &entries).await else {
        return;
    };
    assert_eq!(
        got,
        vec![("Dentist appointment".to_string(), "meaning".to_string())]
    );
}

// A test reads best as one story, so it may be long.
#![allow(clippy::too_many_lines)]

//! The simpler-organization migration (db/migrations/20261216120000_simpler_organization.sql) on realistic data: notes
//! inside to-dos move out and are linked, memories become events with a vague date, every move is in the project's log,
//! the rule holds afterwards, and the undo puts everything back. Runs against the database db/test.sh sets up; skipped
//! when MEMR_TEST_PG is not set. Every change is rolled back.

use memr_pg::Pg;
use serde_json::Value;
use tokio_postgres::NoTls;

/// What was there before the rule: written with the triggers off, as old data would be.
const FIXTURES: &str = r#"
set local session_replication_role = replica;
insert into public.entry (namespace_id, id, kind, type, title, body, data, parent_id, created_at, lane, start_date, start_prec, sort_start, sort_end, date_status) values
 ($NS, 'project:so-garden', 'note', 'project', 'SO Garden', '', '{}', null, now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'note:so-garden-log', 'note', 'note', 'SO Garden: log', '2026-12-01 (claude): started', '{"subkind":"log"}', 'project:so-garden', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'todo:so-dig', 'note', 'todo', 'SO Dig the bed', 'Dig it.', '{"status":"open"}', 'project:so-garden', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'note:so-bed-design', 'note', 'note', 'SO Bed design', 'Raised, cedar.', '{}', 'todo:so-dig', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'note:so-dig-log', 'note', 'note', 'SO Dig the bed: log', '', '{"subkind":"log"}', 'todo:so-dig', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'todo:so-buy', 'note', 'todo', 'SO Buy soil', '', '{"status":"open"}', 'todo:so-dig', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'note:so-soil', 'note', 'note', 'SO Soil prices', '', '{}', 'todo:so-buy', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'ev:so-party', 'event', 'life', 'SO Party', '', '{}', null, now(), 'life', '2026', 'year', '2026-01-01', '2026-12-31', 'needs_date'),
 ($NS, 'todo:so-cake', 'note', 'todo', 'SO Bake a cake', '', '{"status":"open"}', 'ev:so-party', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'note:so-recipe', 'note', 'note', 'SO Recipe', '', '{}', 'todo:so-cake', now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'person:so-dana', 'note', 'person', 'SO Dana', '', '{}', null, now(), null, null, null, null, null, 'needs_date'),
 ($NS, 'memory:so-gig', 'note', 'memory', 'SO First gig', 'Played a gig with the band at a bar, with [[SO Dana]].', '{"status":"open","tags":["music"]}', null, '2019-05-02', null, null, null, null, null, 'needs_date'),
 ($NS, 'memory:so-food', 'note', 'memory', 'SO Food habits', 'Bakes bread.', '{"status":"open"}', null, '2024-03-01', null, null, null, null, null, 'needs_date'),
 ($NS, 'memory:so-dana-met', 'note', 'memory', 'SO Met Dana', 'At a party.', '{}', 'person:so-dana', '2021-01-01', null, null, null, null, null, 'needs_date');
insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role) values ($NS, 'memory:so-gig', $NS, 'person:so-dana', 'mention');
set local session_replication_role = origin;
"#;

async fn one(tx: &tokio_postgres::Transaction<'_>, sql: &str) -> Value {
    tx.query_one(&format!("select to_jsonb(x) from ({sql}) x"), &[])
        .await
        .unwrap()
        .get(0)
}

#[tokio::test]
async fn notes_leave_to_dos_memories_become_events_and_undo_puts_them_back() {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        eprintln!("skipped: MEMR_TEST_PG not set (run db/test.sh)");
        return;
    };
    let (_, ns) = Pg::connect(&url)
        .await
        .expect("connect")
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .expect("bootstrap");
    let (mut c, conn) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(conn);
    let tx = c.transaction().await.unwrap();
    // Earlier test data may hold memories or misplaced notes too: start from none.
    tx.batch_execute("set local session_replication_role = replica; update public.entry set deleted = true where type = 'memory' or (kind = 'note' and type <> 'todo' and parent_id in (select id from public.entry where type = 'todo')); set local session_replication_role = origin;").await.unwrap();
    tx.batch_execute(&FIXTURES.replace("$NS", &format!("'{ns}'")))
        .await
        .unwrap();

    let dry = one(&tx, "select private.simpler_organization(true) r").await;
    assert_eq!(dry["r"]["notes_moved_out_of_todos"], 3, "{dry}");
    assert_eq!(dry["r"]["memories_to_events"], 3, "{dry}");
    let done = one(&tx, "select private.simpler_organization() r").await;
    assert_eq!(done["r"]["skipped"], serde_json::json!([]), "{done}");
    assert_eq!(done["r"]["notes_moved_out_of_todos"], 3);

    let parent = |id: &str| format!("select parent_id from public.entry where id = '{id}'");
    assert_eq!(
        one(&tx, &parent("note:so-bed-design")).await["parent_id"],
        "project:so-garden"
    );
    assert_eq!(
        one(&tx, &parent("note:so-soil")).await["parent_id"],
        "project:so-garden",
        "past every to-do to the nearest note"
    );
    assert_eq!(
        one(&tx, &parent("note:so-recipe")).await["parent_id"],
        Value::Null,
        "a to-do in an event: the top level"
    );
    assert_eq!(
        one(&tx, &parent("note:so-dig-log")).await["parent_id"],
        "todo:so-dig",
        "a to-do's own log stays"
    );
    let dig = one(
        &tx,
        "select body from public.entry where id = 'todo:so-dig'",
    )
    .await;
    assert!(
        dig["body"]
            .as_str()
            .unwrap()
            .ends_with("Note: [[SO Bed design]]"),
        "{dig}"
    );
    let log = one(
        &tx,
        "select body from public.entry where id = 'note:so-garden-log'",
    )
    .await;
    let log = log["body"].as_str().unwrap();
    assert!(
        log.contains(
            "Moved the note \"SO Bed design\" out of the to-do \"SO Dig the bed\" to \"SO Garden\""
        ),
        "{log}"
    );
    assert!(log.contains("\"SO Soil prices\""), "{log}");

    let gig = one(&tx, "select kind, type, lane, start_date, date_status, data from public.entry where id = 'memory:so-gig'").await;
    assert_eq!(
        (
            gig["kind"].as_str(),
            gig["lane"].as_str(),
            gig["start_date"].as_str(),
            gig["date_status"].as_str()
        ),
        (
            Some("event"),
            Some("band"),
            Some("2019"),
            Some("needs_date")
        ),
        "{gig}"
    );
    assert!(
        gig["data"].get("status").is_none() && gig["data"]["tags"][0] == "music",
        "{gig}"
    );
    assert_eq!(
        one(
            &tx,
            "select lane from public.entry where id = 'memory:so-food'"
        )
        .await["lane"],
        "life"
    );
    assert_eq!(one(&tx, "select count(*) n from public.link where from_id = 'memory:so-gig' and to_id = 'person:so-dana'").await["n"], 1, "links kept");
    let met = one(
        &tx,
        "select kind, parent_id from public.entry where id = 'memory:so-dana-met'",
    )
    .await;
    assert_eq!(
        (met["kind"].as_str(), met["parent_id"].as_str()),
        (Some("event"), None)
    );
    let dana = one(
        &tx,
        "select body from public.entry where id = 'person:so-dana'",
    )
    .await;
    assert!(
        dana["body"]
            .as_str()
            .unwrap()
            .contains("Memory: [[SO Met Dana]]"),
        "{dana}"
    );

    // The rule holds now, with the reason.
    let refused = tx.batch_execute("savepoint s; update public.entry set parent_id = 'todo:so-dig' where id = 'note:so-bed-design'").await.unwrap_err();
    assert!(
        refused
            .as_db_error()
            .unwrap()
            .message()
            .contains("a note can't sit inside a to-do"),
        "{refused:?}"
    );
    tx.batch_execute("rollback to savepoint s").await.unwrap();
    let again = one(&tx, "select private.simpler_organization(true) r").await;
    assert_eq!(
        (
            again["r"]["notes_moved_out_of_todos"].as_i64(),
            again["r"]["memories_to_events"].as_i64()
        ),
        (Some(0), Some(0)),
        "nothing left: running it again does nothing"
    );

    let undone = one(&tx, "select private.undo_simpler_organization() n").await;
    assert!(undone["n"].as_i64().unwrap() >= 9, "{undone}");
    assert_eq!(
        one(&tx, &parent("note:so-bed-design")).await["parent_id"],
        "todo:so-dig"
    );
    assert_eq!(
        one(
            &tx,
            "select body from public.entry where id = 'todo:so-dig'"
        )
        .await["body"],
        "Dig it."
    );
    let back = one(
        &tx,
        "select kind, type, parent_id from public.entry where id = 'memory:so-dana-met'",
    )
    .await;
    assert_eq!(
        (
            back["kind"].as_str(),
            back["type"].as_str(),
            back["parent_id"].as_str()
        ),
        (Some("note"), Some("memory"), Some("person:so-dana"))
    );
    assert_eq!(
        one(
            &tx,
            "select body from public.entry where id = 'note:so-garden-log'"
        )
        .await["body"],
        "2026-12-01 (claude): started"
    );
    tx.rollback().await.unwrap();
}

//! Entries are only readable inside their namespace: the database refuses a visibility of 'public', however it is
//! written (db/migrations/20261215100000_entries_stay_in_their_namespace.sql). Runs against the database db/test.sh
//! sets up; skipped when MEMR_TEST_PG is not set. Every change is rolled back.

use memr_pg::Pg;
use serde_json::json;
use tokio_postgres::{NoTls, Transaction};
use uuid::Uuid;

async fn owner() -> Option<(Uuid, Uuid, tokio_postgres::Client)> {
    let Ok(url) = std::env::var("MEMR_TEST_PG") else {
        eprintln!("skipped: MEMR_TEST_PG not set (run db/test.sh)");
        return None;
    };
    let (user, ns) = Pg::connect(&url)
        .await
        .expect("connect")
        .bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .expect("bootstrap");
    let (c, conn) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(conn);
    Some((user, ns, c))
}

async fn as_user(tx: &Transaction<'_>, user: Uuid) {
    tx.batch_execute(&format!(
        "set local role authenticated; \
         select set_config('request.jwt.claims', '{{\"sub\":\"{user}\",\"role\":\"authenticated\"}}', true)"
    ))
    .await
    .unwrap();
}

fn refused(r: Result<u64, tokio_postgres::Error>) -> bool {
    match r {
        Ok(_) => false,
        Err(e) => e
            .as_db_error()
            .is_some_and(|d| d.message().contains("cannot be made public")),
    }
}

#[tokio::test]
async fn nobody_can_make_an_entry_public() {
    let Some((user, ns, mut c)) = owner().await else {
        return;
    };
    let id = format!("memory:vis-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let tx = c.transaction().await.unwrap();
    as_user(&tx, user).await;
    let insert = "insert into public.entry (namespace_id, id, kind, type, title, visibility) values ($1, $2, 'note', 'memory', 'Vis', $3)";

    // a direct insert (what a REST client could send) and save_entry, the tools' and the app's way in
    tx.execute("savepoint s", &[]).await.unwrap();
    assert!(refused(tx.execute(insert, &[&ns, &id, &"public"]).await));
    tx.execute("rollback to savepoint s", &[]).await.unwrap();
    let row =
        json!({"id": id, "kind": "note", "type": "memory", "title": "Vis", "visibility": "public"});
    let saved = tx
        .execute(
            "select public.save_entry($1, $2, null, null, null)",
            &[&ns, &row],
        )
        .await;
    assert!(refused(saved));
    tx.execute("rollback to savepoint s", &[]).await.unwrap();

    // private and family are fine; changing either to public is refused
    tx.execute(insert, &[&ns, &id, &"private"]).await.unwrap();
    let set = "update public.entry set visibility = $3 where namespace_id = $1 and id = $2";
    tx.execute(set, &[&ns, &id, &"family"]).await.unwrap();
    tx.execute("savepoint s", &[]).await.unwrap();
    assert!(refused(tx.execute(set, &[&ns, &id, &"public"]).await));
    tx.execute("rollback to savepoint s", &[]).await.unwrap();
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn an_entry_that_already_says_public_can_still_be_edited() {
    let Some((user, ns, mut c)) = owner().await else {
        return;
    };
    let id = format!("memory:old-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let tx = c.transaction().await.unwrap();
    // a row from before the rule: written with the triggers off, as no person could
    tx.batch_execute("set local session_replication_role = replica")
        .await
        .unwrap();
    tx.execute(
        "insert into public.entry (namespace_id, id, kind, type, title, visibility) values ($1, $2, 'note', 'memory', 'Old', 'public')",
        &[&ns, &id],
    )
    .await
    .unwrap();
    tx.batch_execute("set local session_replication_role = origin")
        .await
        .unwrap();
    as_user(&tx, user).await;
    let n = tx
        .execute(
            "update public.entry set title = 'Old, edited', visibility = visibility where namespace_id = $1 and id = $2",
            &[&ns, &id],
        )
        .await
        .unwrap();
    assert_eq!(n, 1);
    tx.execute(
        "update public.entry set visibility = 'private' where namespace_id = $1 and id = $2",
        &[&ns, &id],
    )
    .await
    .unwrap();
    tx.execute("savepoint s", &[]).await.unwrap();
    let back = tx
        .execute(
            "update public.entry set visibility = 'public' where namespace_id = $1 and id = $2",
            &[&ns, &id],
        )
        .await;
    assert!(refused(back), "once changed it cannot be set back");
    tx.execute("rollback to savepoint s", &[]).await.unwrap();
    tx.rollback().await.unwrap();
}

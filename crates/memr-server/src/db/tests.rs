use super::*;
use tokio::time::timeout;

/// Skipped without MEMR_TEST_PG (db/test.sh sets it).
fn url() -> Option<String> {
    let u = std::env::var("MEMR_TEST_PG").ok();
    if u.is_none() {
        eprintln!("skipped: MEMR_TEST_PG not set (run db/test.sh)");
    }
    u
}

async fn pid(g: &mut DbGuard<'_>) -> i64 {
    let r: Vec<serde_json::Value> = g
        .json_rows_service("select to_jsonb(pg_backend_pid())", &[])
        .await
        .unwrap();
    r[0].as_i64().unwrap()
}

#[tokio::test]
async fn size_two_does_not_block() {
    let Some(url) = url() else { return };
    let db = Db::with_size(url, 2);
    let mut a = db.lock().await.unwrap();
    let mut b = timeout(Duration::from_secs(5), db.lock())
        .await
        .expect("second caller must not wait")
        .unwrap();
    assert_ne!(pid(&mut a).await, pid(&mut b).await);
}

#[tokio::test]
async fn size_one_takes_turns() {
    let Some(url) = url() else { return };
    let db = Db::new(url);
    let mut a = db.lock().await.unwrap();
    let first = pid(&mut a).await;
    assert!(
        timeout(Duration::from_millis(300), db.lock())
            .await
            .is_err(),
        "second caller must wait while the first holds the connection"
    );
    drop(a);
    let mut b = timeout(Duration::from_secs(5), db.lock())
        .await
        .expect("second caller proceeds once the first is dropped")
        .unwrap();
    assert_eq!(pid(&mut b).await, first, "the same connection is reused");
}

#[tokio::test]
async fn a_dropped_connection_is_replaced() {
    let Some(url) = url() else { return };
    let mut db = Db::new(url.clone());
    db.check_after = Duration::ZERO; // as if it had sat idle
    let mut a = db.lock().await.unwrap();
    let old = pid(&mut a).await;
    drop(a);
    // End that connection from the database side.
    let other = Db::new(url);
    let mut o = other.lock().await.unwrap();
    let _: Vec<serde_json::Value> = o
        .json_rows_service(
            "select to_jsonb(pg_terminate_backend($1::int))",
            &[&(old as i32)],
        )
        .await
        .unwrap();
    drop(o);
    // Straight away, before the client has noticed: the very next call gets a working connection.
    let mut g = db.lock().await.unwrap();
    let new = pid(&mut g).await;
    assert_ne!(new, old, "a fresh connection replaced the dropped one");
}

async fn owner(g: &mut DbGuard<'_>) -> uuid::Uuid {
    g.bootstrap_owner("owner@selfhost.test", "personal")
        .await
        .unwrap()
        .0
}

async fn email_claim(g: &mut DbGuard<'_>, user: uuid::Uuid) -> serde_json::Value {
    g.json_rows(
        user,
        "select coalesce(to_jsonb(auth.jwt() ->> 'email'), 'null'::jsonb)",
        &[],
    )
    .await
    .unwrap()
    .remove(0)
}

#[tokio::test]
async fn the_claims_set_are_the_claims_the_database_sees_and_are_gone_for_the_next_borrower() {
    let Some(url) = url() else { return };
    let db = Db::new(url);
    let mut g = db.lock().await.unwrap();
    let user = owner(&mut g).await;
    assert!(email_claim(&mut g, user).await.is_null(), "default claims");
    g.set_claims(Some(serde_json::json!(
        {"sub": user, "role": "authenticated", "email": "who@example.test", "aal": "aal1"}
    )));
    assert_eq!(email_claim(&mut g, user).await, "who@example.test");
    // claims for someone else are refused, not used
    let err = g
        .json_rows(uuid::Uuid::new_v4(), "select to_jsonb(1)", &[])
        .await
        .unwrap_err();
    assert!(err.to_string().contains("internal error"), "{err}");
    drop(g);
    // the same connection comes back without them
    let mut g = db.lock().await.unwrap();
    assert!(g.claims().is_none());
    assert!(email_claim(&mut g, user).await.is_null());
}

#[tokio::test]
async fn no_named_prepared_statement_is_left_on_the_connection() {
    let Some(url) = url() else { return };
    let db = Db::new(url);
    let mut g = db.lock().await.unwrap();
    let user = owner(&mut g).await;
    let ns = g.my_namespaces(user).await.unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let new: memr_core::NewEntry = serde_json::from_value(serde_json::json!(
        {"kind": "note", "title": format!("prepared {}", uuid::Uuid::new_v4()), "data": {}}
    ))
    .unwrap();
    g.add(user, ns, &new, None).await.unwrap();
    g.search_entries(user, ns, Some("prepared"), None, None, 5)
        .await
        .unwrap();
    g.recent_changes(user, ns, 3, None, None).await.unwrap();
    g.entry_count(user).await.unwrap();
    g.exec_service("select 1", &[]).await.unwrap();
    let n = g
        .json_rows_service("select to_jsonb(count(*)) from pg_prepared_statements", &[])
        .await
        .unwrap();
    assert_eq!(n[0], 0, "statements are unnamed: nothing is prepared");
}

#[tokio::test]
async fn stats_count_what_is_lent_and_waiting() {
    let db = Db::with_connector(2, || async { Err(PgError::Internal("refused".into())) });
    assert!(
        db.lock().await.is_err(),
        "a connection that cannot open is an error"
    );
    let s = db.stats();
    assert_eq!(
        (s.size, s.in_use, s.idle, s.waiting),
        (2, 0, 0, 0),
        "a failed open gives its turn back"
    );
    // a caller that gives up while it waits is no longer counted
    let busy = db.permits.acquire_many(2).await.unwrap();
    assert!(timeout(Duration::from_millis(50), db.lock()).await.is_err());
    assert_eq!(db.stats().waiting, 0);
    assert_eq!(db.stats().in_use, 2);
    drop(busy);
}

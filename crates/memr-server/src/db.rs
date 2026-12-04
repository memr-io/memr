use memr_pg::{Pg, PgError};
use std::future::Future;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::Mutex as StdMutex;
use tokio::sync::{Semaphore, SemaphorePermit};

/// The service's database connections: a small pool, opened on first use. A connection that has dropped (the database
/// restarted) is discarded and replaced on the next use.
///
/// The default size is 1: one connection, and calls take turns. `with_size` allows more callers at once. Waiters are
/// served in the order they arrived.
pub struct Db {
    connect: Connector,
    /// One permit per connection the pool may hold open; waiters queue fairly.
    permits: Semaphore,
    /// Connections not in use.
    idle: StdMutex<Vec<Pg>>,
}

/// How the pool opens a connection.
type Connector =
    Box<dyn Fn() -> Pin<Box<dyn Future<Output = Result<Pg, PgError>> + Send>> + Send + Sync>;

/// A connection borrowed from the pool; it goes back when the guard is dropped.
pub struct DbGuard<'a> {
    db: &'a Db,
    conn: Option<Pg>,
    _permit: SemaphorePermit<'a>,
}

impl Db {
    /// A pool of one connection.
    pub fn new(url: impl Into<String>) -> Self {
        Self::with_size(url, 1)
    }

    /// A pool of up to `size` connections (at least 1).
    pub fn with_size(url: impl Into<String>, size: usize) -> Self {
        let url = url.into();
        Self::with_connector(size, move || {
            let url = url.clone();
            async move { Pg::connect(&url).await }
        })
    }

    /// A pool of up to `size` connections (at least 1) that `connect` opens, for a deployment that needs something other
    /// than a plain connection (an encrypted one, say).
    pub fn with_connector<F, Fut>(size: usize, connect: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Pg, PgError>> + Send + 'static,
    {
        let size = size.max(1);
        Self {
            connect: Box::new(move || Box::pin(connect())),
            permits: Semaphore::new(size),
            idle: StdMutex::new(Vec::with_capacity(size)),
        }
    }

    pub async fn lock(&self) -> Result<DbGuard<'_>, PgError> {
        let permit = self
            .permits
            .acquire()
            .await
            .expect("the pool is never closed");
        // Take an idle connection that is still open; closed ones are dropped here.
        let reused = {
            let mut idle = self.idle.lock().unwrap();
            let mut found = None;
            while let Some(c) = idle.pop() {
                if !c.is_closed() {
                    found = Some(c);
                    break;
                }
            }
            found
        };
        let conn = match reused {
            Some(c) => c,
            None => (self.connect)().await?,
        };
        Ok(DbGuard {
            db: self,
            conn: Some(conn),
            _permit: permit,
        })
    }
}

impl Drop for DbGuard<'_> {
    fn drop(&mut self) {
        if let Some(mut c) = self.conn.take() {
            // Whoever borrows it next acts as nobody until they say otherwise.
            c.set_claims(None);
            if !c.is_closed() {
                self.db.idle.lock().unwrap().push(c);
            }
        }
    }
}

impl Deref for DbGuard<'_> {
    type Target = Pg;
    fn deref(&self) -> &Pg {
        self.conn.as_ref().expect("connected by Db::lock")
    }
}

impl DerefMut for DbGuard<'_> {
    fn deref_mut(&mut self) -> &mut Pg {
        self.conn.as_mut().expect("connected by Db::lock")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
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
        let db = Db::new(url.clone());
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
        // The client notices the close a moment later.
        tokio::time::sleep(Duration::from_millis(500)).await;
        let mut new = old;
        for _ in 0..50 {
            let mut g = db.lock().await.unwrap();
            new = pid(&mut g).await;
            if new != old {
                break;
            }
            drop(g);
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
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
}

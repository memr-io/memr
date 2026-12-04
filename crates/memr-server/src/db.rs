use memr_pg::{Pg, PgError};
use std::ops::{Deref, DerefMut};
use std::sync::Mutex as StdMutex;
use tokio::sync::{Semaphore, SemaphorePermit};

/// The service's database connections: a small pool, opened on first use. A connection that has dropped (the database
/// restarted) is discarded and replaced on the next use.
///
/// The default size is 1: one connection, and calls take turns. `with_size` allows more callers at once. Waiters are
/// served in the order they arrived.
pub struct Db {
    url: String,
    /// One permit per connection the pool may hold open; waiters queue fairly.
    permits: Semaphore,
    /// Connections not in use.
    idle: StdMutex<Vec<Pg>>,
}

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
        let size = size.max(1);
        Self {
            url: url.into(),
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
            None => Pg::connect(&self.url).await?,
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
        if let Some(c) = self.conn.take() {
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
}

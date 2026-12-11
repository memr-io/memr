use memr_pg::{Pg, PgError};
use std::future::Future;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};
use tokio::sync::{Semaphore, SemaphorePermit};

/// The service's database connections: a small pool, opened on first use. A connection that has dropped (the database
/// restarted) is discarded and replaced on the next use; one that has sat idle is asked first whether it still answers,
/// because a connection the server ended is not noticed at once.
///
/// The default size is 1: one connection, and calls take turns. `with_size` allows more callers at once. Waiters are
/// served in the order they arrived.
pub struct Db {
    connect: Connector,
    /// One permit per connection the pool may hold open; waiters queue fairly.
    permits: Semaphore,
    /// Connections not in use, each with when it was handed back.
    idle: StdMutex<Vec<(Pg, Instant)>>,
    /// A connection idle for this long is checked before it is handed out.
    check_after: Duration,
}

/// Busy connections skip the check's round trip; a quiet second is enough to afford it.
const CHECK_AFTER: Duration = Duration::from_secs(1);
/// A connection that takes longer than this to answer is treated as dead.
const CHECK_TIMEOUT: Duration = Duration::from_secs(3);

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
            check_after: CHECK_AFTER,
        }
    }

    pub async fn lock(&self) -> Result<DbGuard<'_>, PgError> {
        let permit = self
            .permits
            .acquire()
            .await
            .expect("the pool is never closed");
        let reused = self.take_idle().await;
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

    /// An idle connection that still works, if there is one. Dead ones found on the way are dropped.
    async fn take_idle(&self) -> Option<Pg> {
        loop {
            let (mut c, since) = self.idle.lock().unwrap().pop()?;
            if c.is_closed() {
                continue;
            }
            if since.elapsed() < self.check_after {
                return Some(c);
            }
            if let Ok(Ok(())) = tokio::time::timeout(CHECK_TIMEOUT, c.ping()).await {
                return Some(c);
            }
        }
    }
}

impl Drop for DbGuard<'_> {
    fn drop(&mut self) {
        if let Some(mut c) = self.conn.take() {
            // Whoever borrows it next acts as nobody until they say otherwise.
            c.set_claims(None);
            if !c.is_closed() {
                self.db.idle.lock().unwrap().push((c, Instant::now()));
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
mod tests;

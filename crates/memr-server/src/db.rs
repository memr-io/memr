use memr_pg::{Pg, PgError};
use std::future::Future;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::{Semaphore, SemaphorePermit};

/// The service's database connections: a small pool, opened on first use. A connection that has dropped (the database
/// restarted) is discarded and replaced on the next use; one that has sat idle is asked first whether it still answers,
/// because a connection the server ended is not noticed at once.
///
/// The default size is 1: one connection, and calls take turns. `with_size` allows more callers at once. Waiters are
/// served in the order they arrived. A caller that waits [`ACQUIRE_TIMEOUT`] without getting a connection is refused
/// (the database is busy), rather than hanging until its client gives up.
pub struct Db {
    connect: Connector,
    size: usize,
    /// One permit per connection the pool may hold open; waiters queue fairly.
    permits: Semaphore,
    /// Callers waiting for a permit right now.
    waiting: AtomicUsize,
    /// Connections not in use, each with when it was handed back.
    idle: StdMutex<Vec<(Pg, Instant)>>,
    /// A connection idle for this long is checked before it is handed out.
    check_after: Duration,
}

/// Busy connections skip the check's round trip; a quiet second is enough to afford it.
const CHECK_AFTER: Duration = Duration::from_secs(1);
/// A connection that takes longer than this to answer is treated as dead.
const CHECK_TIMEOUT: Duration = Duration::from_secs(3);
/// The longest a caller waits for a connection (a free one, or a new one opened) before it is refused.
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(30);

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
            size,
            permits: Semaphore::new(size),
            waiting: AtomicUsize::new(0),
            idle: StdMutex::new(Vec::with_capacity(size)),
            check_after: CHECK_AFTER,
        }
    }

    /// A connection: an idle one that still answers, or a new one. The wait counts as the current call's `db_acquire`
    /// (see [`crate::diag`]).
    pub async fn lock(&self) -> Result<DbGuard<'_>, PgError> {
        let started = Instant::now();
        let got = tokio::time::timeout(ACQUIRE_TIMEOUT, self.acquire()).await;
        crate::diag::phase("db_acquire", started.elapsed());
        match got {
            Ok(r) => r,
            Err(_) => {
                eprintln!(
                    "db{}: no connection after {}s pool={}",
                    crate::diag::tag(),
                    ACQUIRE_TIMEOUT.as_secs(),
                    self.stats()
                );
                Err(PgError::Db(
                    "the database is busy: no connection came free in time; try again".into(),
                ))
            }
        }
    }

    async fn acquire(&self) -> Result<DbGuard<'_>, PgError> {
        let queued = Waiting::new(&self.waiting);
        let permit = self.permits.acquire().await;
        drop(queued);
        let permit = permit.expect("the pool is never closed");
        let reused = self.take_idle().await;
        let conn = match reused {
            Some(c) => c,
            None => (self.connect)().await.inspect_err(|e| {
                eprintln!(
                    "db{}: could not open a connection: {e:?}",
                    crate::diag::tag()
                );
            })?,
        };
        Ok(DbGuard {
            db: self,
            conn: Some(conn),
            _permit: permit,
        })
    }

    /// How many connections the pool may open, how many are lent out, idle, and how many callers wait for one.
    pub fn stats(&self) -> crate::diag::PoolStats {
        crate::diag::PoolStats {
            size: self.size,
            in_use: self.size - self.permits.available_permits(),
            idle: self.idle.lock().map_or(0, |v| v.len()),
            waiting: self.waiting.load(Ordering::Relaxed),
        }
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

/// Counts a caller as waiting until it is dropped (also when the caller gives up half-way).
struct Waiting<'a>(&'a AtomicUsize);

impl<'a> Waiting<'a> {
    fn new(n: &'a AtomicUsize) -> Self {
        n.fetch_add(1, Ordering::Relaxed);
        Self(n)
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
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

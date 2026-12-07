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
mod tests;

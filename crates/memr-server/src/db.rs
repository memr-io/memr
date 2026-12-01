use memr_pg::{Pg, PgError};
use std::ops::{Deref, DerefMut};
use tokio::sync::{Mutex, MutexGuard};

/// The service's database connection, opened on first use and reopened if it has dropped (the database restarted).
/// One person, one connection: calls take turns.
pub struct Db {
    url: String,
    slot: Mutex<Option<Pg>>,
}

pub struct DbGuard<'a>(MutexGuard<'a, Option<Pg>>);

impl Db {
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            slot: Mutex::new(None),
        }
    }

    pub async fn lock(&self) -> Result<DbGuard<'_>, PgError> {
        let mut g = self.slot.lock().await;
        if g.as_ref().is_none_or(Pg::is_closed) {
            *g = Some(Pg::connect(&self.url).await?);
        }
        Ok(DbGuard(g))
    }
}

impl Deref for DbGuard<'_> {
    type Target = Pg;
    fn deref(&self) -> &Pg {
        self.0.as_ref().expect("connected by Db::lock")
    }
}

impl DerefMut for DbGuard<'_> {
    fn deref_mut(&mut self) -> &mut Pg {
        self.0.as_mut().expect("connected by Db::lock")
    }
}

//! Statements without session state.
//!
//! The driver's ordinary `query(&str, ...)` creates a *named* prepared statement (`s0`, `s1`, ...) on the connection and
//! closes it later. A statement like that lives in the session, so it only works while every transaction lands on the same
//! server connection. Everything here goes through `query_typed` instead: the unnamed statement, parsed, bound and executed
//! in one round, with the type of each parameter stated by the caller. Nothing is left on the connection afterwards, so a
//! connection can be lent from one transaction to the next, through a transaction-mode pooler or not.
//!
//! The price is that every parameter says its Postgres type: [`Arg`] is a [`ToSql`] value that does, and [`Typed`] gives
//! the common Rust types theirs.

use crate::Result;
use futures_util::StreamExt;
use serde_json::Value;
use std::pin::pin;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{GenericClient, Row};
use uuid::Uuid;

/// The Postgres type a Rust value is sent as.
pub trait Typed {
    fn type_of() -> Type;
}

/// A statement parameter that knows its Postgres type.
pub trait Arg: ToSql + Sync {
    fn pg_type(&self) -> Type;
}

impl<T: Typed + ToSql + Sync> Arg for T {
    fn pg_type(&self) -> Type {
        T::type_of()
    }
}

macro_rules! typed {
    ($($t:ty => $p:expr),* $(,)?) => { $(impl Typed for $t { fn type_of() -> Type { $p } })* };
}

typed! {
    Uuid => Type::UUID, String => Type::TEXT, str => Type::TEXT, i32 => Type::INT4, i64 => Type::INT8,
    [String] => Type::TEXT_ARRAY, [Uuid] => Type::UUID_ARRAY, bool => Type::BOOL, Value => Type::JSONB, Vec<String> => Type::TEXT_ARRAY, Vec<Uuid> => Type::UUID_ARRAY,
}

impl<T: Typed + ?Sized> Typed for &T {
    fn type_of() -> Type {
        T::type_of()
    }
}

impl<T: Typed> Typed for Option<T> {
    fn type_of() -> Type {
        T::type_of()
    }
}

fn typed_params<'a>(params: &'a [&'a dyn Arg]) -> Vec<(&'a (dyn ToSql + Sync), Type)> {
    params
        .iter()
        .map(|p| (*p as &(dyn ToSql + Sync), p.pg_type()))
        .collect()
}

/// `query`, `query_one`, `query_opt` and `execute` as unnamed statements. (The driver's own methods of those names prepare
/// a named statement; these cannot be mistaken for them.)
pub(crate) trait Unnamed {
    async fn u_rows(&self, sql: &str, params: &[&dyn Arg]) -> Result<Vec<Row>>;
    async fn u_one(&self, sql: &str, params: &[&dyn Arg]) -> Result<Row>;
    async fn u_opt(&self, sql: &str, params: &[&dyn Arg]) -> Result<Option<Row>>;
    /// Run it; the number of rows it changed.
    async fn u_exec(&self, sql: &str, params: &[&dyn Arg]) -> Result<u64>;
}

impl<C: GenericClient> Unnamed for C {
    async fn u_rows(&self, sql: &str, params: &[&dyn Arg]) -> Result<Vec<Row>> {
        Ok(self.query_typed(sql, &typed_params(params)).await?)
    }

    async fn u_one(&self, sql: &str, params: &[&dyn Arg]) -> Result<Row> {
        let mut rows = self.u_rows(sql, params).await?;
        if rows.len() != 1 {
            return Err(crate::PgError::Internal(format!(
                "expected one row, got {}",
                rows.len()
            )));
        }
        Ok(rows.remove(0))
    }

    async fn u_opt(&self, sql: &str, params: &[&dyn Arg]) -> Result<Option<Row>> {
        let mut rows = self.u_rows(sql, params).await?;
        if rows.len() > 1 {
            return Err(crate::PgError::Internal(format!(
                "expected at most one row, got {}",
                rows.len()
            )));
        }
        Ok(rows.pop())
    }

    async fn u_exec(&self, sql: &str, params: &[&dyn Arg]) -> Result<u64> {
        let stream = self.query_typed_raw(sql, typed_params(params)).await?;
        let mut stream = pin!(stream);
        while let Some(row) = stream.next().await {
            row?;
        }
        Ok(stream.rows_affected().unwrap_or(0))
    }
}

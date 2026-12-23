//! The self-hosted data layer: the **hosted SQL functions, called unchanged**.
//!
//! Hosted memr.io keeps its data rules in Postgres (`save_entry`, `search_entries`, `recent_changes`, `revert_change`,
//! `namespace_limits`, row-level security, plan limits). The TypeScript tools only validate input, build a row and call
//! them. This crate is the Rust equivalent of that thin layer, so what a call *means* is the hosted SQL's business, and
//! cannot drift. The database is the baseline schema in `db/` (the same schema the hosted service runs).
//!
//! Every call runs the way PostgREST runs hosted requests: in a transaction, as the `authenticated` role, with the
//! caller's claims in `request.jwt.claims`, so `auth.uid()`, row-level security and the plan checks all apply.

use memr_core::{NewEntry, ValidationError};
use serde_json::{Value, json};
use tokio_postgres::{Client, IsolationLevel, NoTls, Transaction};
use uuid::Uuid;

pub use tokio_postgres::types::ToSql;

mod args;
use args::Unnamed;
pub use args::{Arg, Typed};

mod schema;
pub use schema::bundled_migrations;

pub mod trace;

#[derive(Debug, thiserror::Error)]
pub enum PgError {
    /// The database refused (a hosted function raised, a limit or row-level security said no). The message is the
    /// database's own, and is what the assistant reads: hosted's tools pass it on the same way.
    #[error("{0}")]
    Db(String),
    #[error("{0}")]
    Invalid(#[from] ValidationError),
    #[error("not found: {0}")]
    NotFound(String),
    /// Anything else the database said (a constraint, a syntax problem): hosted shows only "internal error" and logs it.
    #[error("internal error")]
    Internal(String),
}

/// The nesting rule, with the reason when an entry is put where it can't go: a to-do sits inside anything, a note only
/// inside a note that is not a to-do (a to-do has its own detail; a note that belongs with one sits beside it, linked),
/// an event only inside an event. A to-do's own log, which the tools keep inside a work ticket, is the exception. Only a
/// move is checked: an entry already inside a parent keeps saving. A parent that doesn't exist is the database's to say.
async fn nesting_problem(tx: &Transaction<'_>, ns: Uuid, row: &Value) -> Result<Option<String>> {
    let (Some(parent), Some(id)) = (row["parent_id"].as_str(), row["id"].as_str()) else {
        return Ok(None);
    };
    if row["type"] == "todo" || row["data"]["subkind"] == "log" {
        return Ok(None);
    }
    let (parent, id) = (parent.to_string(), id.to_string());
    let Some(p) = tx
        .u_opt(
            "select p.kind, p.type, exists (select 1 from public.entry e where e.namespace_id = $1 and e.id = $3 and e.parent_id = $2)
               from public.entry p where p.namespace_id = $1 and p.id = $2 and not p.deleted",
            &[&ns, &parent, &id],
        )
        .await?
    else {
        return Ok(None);
    };
    let (pkind, ptype, stays): (String, String, bool) = (p.get(0), p.get(1), p.get(2));
    if stays {
        return Ok(None);
    }
    Ok(match (row["kind"].as_str(), pkind.as_str(), ptype.as_str()) {
        (Some("event"), "note", _) => Some("an event can only sit inside another event: link it from the note with [[Title]] instead".into()),
        (Some("note"), "event", _) => Some("a note can only sit inside another note: link it from the event with [[Title]] instead".into()),
        (Some("note"), _, "todo") => Some("a note can't sit inside a to-do (only to-dos can): put it beside the to-do (in the to-do's parent, or nowhere) and link it from the to-do with [[Title]]".into()),
        _ => None,
    })
}

impl From<tokio_postgres::Error> for PgError {
    fn from(e: tokio_postgres::Error) -> Self {
        match e.as_db_error() {
            // Rules our functions and triggers raise (P0001) and permission refusals (42501) are for the assistant to read.
            Some(db) if matches!(db.code().code(), "P0001" | "42501") => {
                PgError::Db(db.message().to_string())
            }
            Some(db) => {
                eprintln!(
                    "memrd: database error{} code={}: {}",
                    trace::tag(),
                    db.code().code(),
                    db.message()
                );
                PgError::Internal(db.message().to_string())
            }
            None => {
                eprintln!(
                    "memrd: database error{}: {}",
                    trace::tag(),
                    trace::chain(&e)
                );
                PgError::Internal(e.to_string())
            }
        }
    }
}

pub type Result<T> = std::result::Result<T, PgError>;

pub struct Pg {
    client: Client,
    /// The claims the next calls act with (see [`set_claims`](Pg::set_claims)); none means the default, `sub` and `role`.
    claims: Option<Value>,
}

/// An import that has run but is not kept yet (see [`Pg::import_open`]).
pub struct Importing<'a> {
    tx: Transaction<'a>,
    /// What the import did, as [`Pg::import`] reports it.
    pub report: Value,
    /// The picture paths that new entries point at: the files the caller must store before it keeps the import.
    pub pictures: Vec<String>,
}

impl Importing<'_> {
    /// Keep the import (`keep`), or roll it back; either way, the report.
    pub async fn finish(self, keep: bool) -> Result<Value> {
        if keep {
            self.tx.commit().await?;
        } else {
            self.tx.rollback().await?;
        }
        Ok(self.report)
    }
}

/// What `add` did.
#[derive(Debug, Clone)]
pub struct Added {
    /// The change number, or none when the write changed nothing.
    pub change: Option<i64>,
    pub id: String,
}

impl Pg {
    pub async fn connect(url: &str) -> Result<Self> {
        Self::connect_with(url, NoTls).await
    }

    /// [`connect`](Self::connect) over the transport `tls` provides (any `tokio-postgres` TLS connector). The data layer
    /// itself links no TLS library: whoever needs an encrypted connection brings the connector.
    pub async fn connect_with<T>(url: &str, tls: T) -> Result<Self>
    where
        T: tokio_postgres::tls::MakeTlsConnect<tokio_postgres::Socket> + Send + 'static,
        T::Stream: Send + 'static,
    {
        let (client, conn) = tokio_postgres::connect(url, tls).await?;
        tokio::spawn(async move {
            if let Err(e) = conn.await {
                eprintln!("database connection ended: {e}");
            }
        });
        Ok(Self::from_client(client))
    }

    /// A data layer over a connection the caller opened (its connection task is the caller's to run).
    pub fn from_client(client: Client) -> Self {
        Self {
            client,
            claims: None,
        }
    }

    /// Act as the person these claims describe in the calls that follow: they become `request.jwt.claims` in every
    /// transaction made for that person, exactly as given (so `auth.jwt()` sees what the verified token carried). The
    /// claims must name the same user the call is for (`sub`); a call for anyone else fails instead of acting. `None`
    /// goes back to the default, `{sub, role: authenticated}`. A caller that lends one `Pg` to several people sets the
    /// claims for each and clears them after (the server's connection pool does).
    pub fn set_claims(&mut self, claims: Option<Value>) {
        self.claims = claims;
    }

    /// The claims set for the calls that follow, if any.
    pub fn claims(&self) -> Option<&Value> {
        self.claims.as_ref()
    }

    /// True once the connection has ended (the database restarted, the network dropped): reconnect.
    pub fn is_closed(&self) -> bool {
        self.client.is_closed()
    }

    /// Is the database answering?
    pub async fn ping(&mut self) -> Result<()> {
        self.client.simple_query("select 1").await?;
        Ok(())
    }

    /// A transaction acting as `user`, as PostgREST would run their request.
    async fn tx_as(&mut self, user: Uuid) -> Result<Transaction<'_>> {
        self.tx_as_at(user, IsolationLevel::ReadCommitted).await
    }

    async fn tx_as_at(&mut self, user: Uuid, level: IsolationLevel) -> Result<Transaction<'_>> {
        let claims = match &self.claims {
            None => json!({"sub": user, "role": "authenticated"}).to_string(),
            Some(c)
                if c.get("sub")
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok())
                    == Some(user) =>
            {
                c.to_string()
            }
            Some(_) => {
                return Err(PgError::Internal(
                    "the claims name another user than the call".into(),
                ));
            }
        };
        let tx = self
            .client
            .build_transaction()
            .isolation_level(level)
            .start()
            .await?;
        tx.batch_execute("set local role authenticated").await?;
        tx.u_exec(
            "select set_config('request.jwt.claims', $1, true)",
            &[&claims],
        )
        .await?;
        Ok(tx)
    }

    // --- the one owner (setup, not a request: runs with the connection's own role) -----------------------------

    /// The install's one person. Creates them on first run and gives them the plan the license names. The database's
    /// sign-up trigger creates their private (home) namespace. Idempotent.
    pub async fn bootstrap_owner(&mut self, email: &str, plan: &str) -> Result<(Uuid, Uuid)> {
        let (user, ns, _) = self.bootstrap_owner_new(email, plan, false).await?;
        Ok((user, ns))
    }

    /// [`bootstrap_owner`](Self::bootstrap_owner), also saying whether this call created the person. With `starter_lanes`,
    /// a new person's namespace starts with four lanes (life, career, relationship, travel) instead of the eight the
    /// sign-up trigger seeds (see `db/selfhost.sql`, section 5). Only `memrd init` asks for that.
    pub async fn bootstrap_owner_new(
        &mut self,
        email: &str,
        plan: &str,
        starter_lanes: bool,
    ) -> Result<(Uuid, Uuid, bool)> {
        let tx = self.client.transaction().await?;
        // Serialize first-run setup: two racing calls must not each create "the" owner.
        tx.u_exec("select pg_advisory_xact_lock(7734001)", &[])
            .await?;
        let existing = tx
            .u_opt("select id from auth.users order by created_at limit 1", &[])
            .await?;
        let created = existing.is_none();
        let user: Uuid = match existing {
            Some(r) => r.get(0),
            None => {
                let id = Uuid::new_v4();
                tx.u_exec(
                    "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
                    &[&id, &email],
                )
                .await?;
                id
            }
        };
        tx.u_exec("select private.set_user_plan($1, $2)", &[&user, &plan])
            .await?;
        let ns: Uuid = tx
            .u_one(
                "select id from public.namespaces where kind = 'private' and billing_owner = $1",
                &[&user],
            )
            .await?
            .get(0);
        if created && starter_lanes {
            // A new install starts with four lanes; the sign-up trigger seeded eight (see db/selfhost.sql, section 5).
            tx.u_exec(
                "delete from public.lane l using public.namespaces n where l.namespace_id = n.id and n.kind = 'private' and n.billing_owner = $1 and l.builtin and l.key in ('home', 'education', 'band', 'other')",
                &[&user],
            )
            .await?;
            tx.u_exec(
                "update public.lane l set position = v.pos from (values ('life', 0), ('career', 1), ('relationship', 2), ('travel', 3)) v(key, pos), public.namespaces n where l.namespace_id = n.id and n.kind = 'private' and n.billing_owner = $1 and l.key = v.key",
                &[&user],
            )
            .await?;
        }
        tx.commit().await?;
        Ok((user, ns, created))
    }

    /// The install's person and home namespace, if setup has run. Goes through `selfhost.owner()` (a narrow
    /// SECURITY DEFINER function), so the service's own low-privilege role can ask without being able to read `auth.users`.
    pub async fn owner(&mut self) -> Result<Option<(Uuid, Uuid)>> {
        let row = self
            .client
            .u_opt("select user_id, namespace_id from selfhost.owner()", &[])
            .await?;
        Ok(row.map(|r| (r.get(0), r.get(1))))
    }

    /// How many entries the person can see that are not deleted (whoami: none means a first run).
    pub async fn entry_count(&mut self, user: Uuid) -> Result<i64> {
        let tx = self.tx_as(user).await?;
        let n: i64 = tx
            .u_one("select count(*) from public.entry where not deleted", &[])
            .await?
            .get(0);
        tx.commit().await?;
        Ok(n)
    }

    /// Log one tool call (the `record_tool_call` of db/migrations/20261208120000_empty_search_words.sql): sizes and entry ids,
    /// and for a search that found nothing, the words it looked for (`words`, kept only then and shown only to the caller).
    /// A caller that is not a member of `ns` records nothing.
    #[allow(clippy::too_many_arguments)]
    pub async fn record_tool_call(
        &mut self,
        user: Uuid,
        ns: Uuid,
        tool: &str,
        session: Option<&str>,
        bytes: i32,
        count: i32,
        empty: bool,
        error: bool,
        ids: &[String],
        words: Option<&str>,
    ) -> Result<()> {
        let tx = self.tx_as(user).await?;
        tx.u_exec(
            "select public.record_tool_call($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            &[
                &ns, &tool, &session, &bytes, &count, &empty, &error, &ids, &words,
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// The newest logged tool calls of `ns` (as the caller, so only a member sees any), newest first.
    pub async fn tool_calls(&mut self, user: Uuid, ns: Uuid, limit: i32) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one(
                "select coalesce(jsonb_agg(to_jsonb(c) order by c.id desc), '[]'::jsonb) from (
                   select id, at, tool, session_id, result_bytes, result_count, empty_search, is_error, entry_ids
                   from public.tool_calls where namespace_id = $1 order by id desc limit $2) c",
                &[&ns, &limit],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    /// What the usage log says about how notes are found, and what to do about it (`public.usage_report`, as the caller).
    pub async fn usage_report(&mut self, user: Uuid, ns: Uuid, days: i32) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one("select public.usage_report($1, $2)", &[&ns, &days])
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    /// The owner's email address (whoami shows it).
    pub async fn owner_email(&mut self) -> Result<Option<String>> {
        let row = self
            .client
            .u_one("select selfhost.owner_email()", &[])
            .await?;
        Ok(row.get(0))
    }

    /// Bring the database schema up to what this build ships: the compatibility prelude, the baseline and later migrations
    /// (unchanged), then the self-host guards. Needs the admin role (it creates roles' objects and extensions' tables);
    /// the service itself never runs this. Returns the names it applied, none when already current.
    pub async fn migrate_schema(&mut self) -> Result<Vec<String>> {
        schema::migrate(&mut self.client).await
    }

    /// Run a read as `user` (row-level security applies) and get back each row as JSON. The query must select one
    /// jsonb column, e.g. `select to_jsonb(t) from (...) t`. This is how the viewer's API reads: the shaping is Rust's,
    /// the rules are the database's.
    pub async fn json_rows(
        &mut self,
        user: Uuid,
        sql: &str,
        params: &[&dyn Arg],
    ) -> Result<Vec<Value>> {
        let tx = self.tx_as(user).await?;
        let rows = tx.u_rows(sql, params).await?;
        tx.commit().await?;
        Ok(rows.iter().map(|r| r.get::<_, Value>(0)).collect())
    }

    /// Run `sql` as the connection's own role (not as a person) and get each row's first column back as JSON. For the
    /// service's own work (the embedding worker), where no person is acting; it can reach only what the role may.
    pub async fn json_rows_service(
        &mut self,
        sql: &str,
        params: &[&dyn Arg],
    ) -> Result<Vec<Value>> {
        let rows = self.client.u_rows(sql, params).await?;
        Ok(rows.iter().map(|r| r.get::<_, Value>(0)).collect())
    }

    /// Run a statement as the connection's own role; returns the rows it changed.
    pub async fn exec_service(&mut self, sql: &str, params: &[&dyn Arg]) -> Result<u64> {
        self.client.u_exec(sql, params).await
    }

    // --- export and import ---------------------------------------------------------------------------------------

    /// Everything in a namespace as one `memr-export` v1 document: the same shape the app downloads (entries, links,
    /// history, through the database's `export_*` functions), plus the lane definitions so an import keeps them.
    /// Deleted entries and picture files are not in it.
    pub async fn export(&mut self, user: Uuid, ns: Uuid) -> Result<Value> {
        // One snapshot: the pages are fetched one after another and must all describe the same moment.
        let tx = self.tx_as_at(user, IsolationLevel::RepeatableRead).await?;
        let head = tx
            .u_one(
                "select jsonb_build_object('format', 'memr-export', 'version', 1,
                    'exportedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    'namespace', jsonb_build_object('id', n.id, 'name', n.name),
                    'lanes', coalesce((select jsonb_agg(to_jsonb(l) - 'namespace_id' order by l.position, l.key)
                                         from public.lane l where l.namespace_id = n.id), '[]'::jsonb))
                   from public.namespaces n where n.id = $1",
                &[&ns],
            )
            .await?;
        let mut doc: Value = head.get(0);
        for (key, sql) in [
            (
                "entries",
                "select public.export_entries($1, $2::jsonb #>> '{}', 2000)",
            ),
            ("links", "select public.export_links($1, $2::jsonb, 5000)"),
            (
                "history",
                "select public.export_history($1, ($2::jsonb #>> '{}')::bigint, 5000)",
            ),
        ] {
            let mut rows = Vec::new();
            let mut after: Option<Value> = None;
            loop {
                let mut page: Value = tx.u_one(sql, &[&ns, &after]).await?.get(0);
                if let Some(r) = page["rows"].as_array_mut() {
                    rows.append(r);
                }
                after = Some(page["next"].take()).filter(|v| !v.is_null());
                if after.is_none() {
                    break;
                }
            }
            doc["counts"][key] = json!(rows.len());
            doc[key] = Value::Array(rows);
        }
        tx.commit().await?;
        Ok(doc)
    }

    /// Load a `memr-export` document into the owner's home namespace (see `db/selfhost.sql`, section 6) and say what
    /// happened. With `dry_run`, do all of it and then roll back: the same counts and the same errors, nothing kept.
    /// Picture pointers are dropped (and counted): a plain document carries no picture files.
    pub async fn import(&mut self, doc: &Value, dry_run: bool) -> Result<Value> {
        self.import_open(doc, &[]).await?.finish(!dry_run).await
    }

    /// The start of an import that keeps pictures: the document goes in, and the transaction stays open so the caller can
    /// store the picture files the database kept ([`Importing::pictures`]) before it [finishes](Importing::finish).
    /// `pictures` are the paths the caller is about to store: an entry keeps its picture pointer only when the pointer
    /// names one of them (and is new here); every other pointer is dropped and counted, as [`import`](Self::import) does.
    pub async fn import_open(&mut self, doc: &Value, pictures: &[String]) -> Result<Importing<'_>> {
        // No `set local role`: the function has to run as the service's own role.
        let tx = self.client.transaction().await?;
        let mut report: Value = tx
            .u_one("select selfhost.import($1, $2)", &[doc, &pictures])
            .await?
            .get(0);
        let kept: Vec<String> = match report
            .as_object_mut()
            .and_then(|o| o.remove("pictures_kept"))
        {
            Some(Value::Array(a)) => a
                .into_iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect(),
            _ => Vec::new(),
        };
        report["pictures_added"] = json!(kept.len());
        Ok(Importing {
            tx,
            report,
            pictures: kept,
        })
    }

    // --- the hosted functions ----------------------------------------------------------------------------------

    pub async fn save_entry(
        &mut self,
        user: Uuid,
        ns: Uuid,
        row: &Value,
        links: &Value,
        roles: &[String],
        reason: Option<&str>,
    ) -> Result<Option<i64>> {
        let tx = self.tx_as(user).await?;
        if let Some(why) = nesting_problem(&tx, ns, row).await? {
            return Err(PgError::Db(why));
        }
        let roles = roles.to_vec();
        // A JSON null means "leave the links as they are": hosted passes SQL NULL there.
        let links: Option<&Value> = (!links.is_null()).then_some(links);
        let n: Option<i64> = tx
            .u_one(
                "select public.save_entry($1, $2, $3, $4, $5)",
                &[&ns, row, &links, &roles, &reason],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(n)
    }

    /// [`save_entry`](Self::save_entry) for many rows in one transaction, in order: every row is saved or none is (the
    /// first refusal rolls all of them back and names the row). Each row goes through the same function and the same
    /// row-level security as one saved alone. Gives each row's first change number (None where nothing changed).
    pub async fn save_entries(
        &mut self,
        user: Uuid,
        ns: Uuid,
        rows: &[(Value, Value)],
        roles: &[String],
        reason: Option<&str>,
    ) -> Result<Vec<Option<i64>>> {
        let tx = self.tx_as(user).await?;
        let roles = roles.to_vec();
        let mut out = Vec::with_capacity(rows.len());
        for (row, links) in rows {
            let id = row["id"].as_str().unwrap_or_default();
            if let Some(why) = nesting_problem(&tx, ns, row).await? {
                return Err(PgError::Db(format!("{id}: {why}")));
            }
            let links: Option<&Value> = (!links.is_null()).then_some(links);
            let n: Option<i64> = tx
                .u_one(
                    "select public.save_entry($1, $2, $3, $4, $5)",
                    &[&ns, row, &links, &roles, &reason],
                )
                .await
                .map_err(|e| match e {
                    PgError::Db(why) => PgError::Db(format!("{id}: {why}")),
                    e => e,
                })?
                .get(0);
            out.push(n);
        }
        tx.commit().await?;
        Ok(out)
    }

    /// Keyword (and, once vectors exist, meaning) search, as the hosted `search` tool runs it. Rows come back as the
    /// function returns them (id, kind, title, summary, lane, dates, score, match...).
    #[allow(clippy::too_many_arguments)]
    pub async fn search_entries(
        &mut self,
        user: Uuid,
        ns: Uuid,
        query: Option<&str>,
        kind: Option<&str>,
        lane: Option<&str>,
        limit: i32,
    ) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one(
                "select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from public.search_entries(
                   array[$1]::uuid[], $2::text, $3::text, $4::text, null, null, null, null, $5::int, null) r",
                &[&ns, &query, &kind, &lane, &limit],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    pub async fn recent_changes(
        &mut self,
        user: Uuid,
        ns: Uuid,
        limit: i32,
        actor: Option<&str>,
        since: Option<&str>,
    ) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one(
                "select public.recent_changes(array[$1]::uuid[], $2::int, $3::text, $4::text::timestamptz)",
                &[&ns, &limit, &actor, &since],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    pub async fn revert_change(
        &mut self,
        user: Uuid,
        ns: Uuid,
        change: i64,
        force: bool,
    ) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one(
                "select public.revert_change($1, $2, $3)",
                &[&ns, &change, &force],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    /// Claim a to-do for `by` (the hosted `claim_todo`: atomic, so two claimers never both win).
    pub async fn claim_todo(&mut self, user: Uuid, ns: Uuid, id: &str, by: &str) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one(
                "select to_jsonb(public.claim_todo($1, $2, $3, null))",
                &[&ns, &id, &by],
            )
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    pub async fn namespace_limits(&mut self, user: Uuid, ns: Uuid) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Option<Value> = tx
            .u_one("select public.namespace_limits($1)", &[&ns])
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v.unwrap_or(Value::Null))
    }

    pub async fn my_namespaces(&mut self, user: Uuid) -> Result<Value> {
        let tx = self.tx_as(user).await?;
        let v: Value = tx
            .u_one("select coalesce(jsonb_agg(to_jsonb(n) order by n.name), '[]'::jsonb) from public.my_namespaces n", &[])
            .await?
            .get(0);
        tx.commit().await?;
        Ok(v)
    }

    /// One entry as stored (row-level security applies). `None` when it does not exist or is deleted.
    pub async fn get_entry(&mut self, user: Uuid, ns: Uuid, id: &str) -> Result<Option<Value>> {
        let tx = self.tx_as(user).await?;
        let row = tx
            .u_opt("select to_jsonb(e) from public.entry e where e.namespace_id = $1 and e.id = $2 and not e.deleted", &[&ns, &id])
            .await?;
        tx.commit().await?;
        Ok(row.map(|r| r.get(0)))
    }

    /// Does an id exist at all (deleted ones too: ids are never reused for a different entry)?
    async fn id_taken(&mut self, user: Uuid, ns: Uuid, id: &str) -> Result<bool> {
        let tx = self.tx_as(user).await?;
        let found = tx
            .u_opt(
                "select 1 from public.entry where namespace_id = $1 and id = $2",
                &[&ns, &id],
            )
            .await?
            .is_some();
        tx.commit().await?;
        Ok(found)
    }

    // --- the tools' own logic (hosted: tools.ts; here: memr-core rules, then the hosted function) ---------------

    /// `add`: validate, pick an id, and save. Mirrors the hosted tool: only people, places and orgs are unique by
    /// name (a deleted one comes back under its old id); anything else gets a short suffix when its id is taken.
    pub async fn add(
        &mut self,
        user: Uuid,
        ns: Uuid,
        new: &NewEntry,
        reason: Option<&str>,
    ) -> Result<Added> {
        let checked = new.validate()?;
        let id = if checked.unique_by_name {
            if let Some(existing) = self.get_entry(user, ns, &checked.id_base).await? {
                let title = existing["title"].as_str().unwrap_or("");
                return Err(ValidationError(vec![format!(
                    "already exists as {} ({title}); update it instead",
                    checked.id_base
                )])
                .into());
            }
            checked.id_base.clone()
        } else {
            let mut id = checked.id_base.clone();
            while self.id_taken(user, ns, &id).await? {
                id = format!(
                    "{}-{}",
                    checked.id_base,
                    &Uuid::new_v4().simple().to_string()[..4]
                );
            }
            id
        };
        let row = checked.row(&id, new);
        let change = self
            .save_entry(user, ns, &row, &json!([]), &[], reason)
            .await?;
        Ok(Added { change, id })
    }

    /// `update` of the simple fields: read the row, change it, save it whole (as hosted's update does).
    pub async fn update(
        &mut self,
        user: Uuid,
        ns: Uuid,
        id: &str,
        patch: &Value,
        reason: Option<&str>,
    ) -> Result<Added> {
        let mut row = self
            .get_entry(user, ns, id)
            .await?
            .ok_or_else(|| PgError::NotFound(id.to_string()))?;
        let obj = row.as_object_mut().expect("entry row is an object");
        for (arg, column) in [
            ("title", "title"),
            ("summary", "summary"),
            ("detail", "body"),
            ("importance", "importance"),
        ] {
            if let Some(v) = patch.get(arg).filter(|v| !v.is_null()) {
                obj.insert(column.to_string(), v.clone());
            }
        }
        let change = self
            .save_entry(user, ns, &row, &json!([]), &[], reason)
            .await?;
        Ok(Added {
            change,
            id: id.to_string(),
        })
    }
}

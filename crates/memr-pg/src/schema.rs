//! Applying the bundled schema (see build.rs). Tracked in `selfhost.schema_applied`, so a newer build applies only the
//! migrations a database has not seen. The guards file is idempotent by design and runs every time.

use crate::Result;
use std::collections::HashSet;
use tokio_postgres::Client;

mod bundle {
    include!(concat!(env!("OUT_DIR"), "/bundle.rs"));
}
pub use bundle::{GUARDS, MIGRATIONS, PRELUDE};

/// How many hosted migrations this build carries.
pub fn bundled_migrations() -> usize {
    MIGRATIONS.len()
}

/// The 48 hosted migrations that installs up to 0.1.4 applied one by one (as "<file name>"). The baseline replaces them, so a database
/// that has all of them is taken as already at the baseline.
const LEGACY: &[&str] = &[
    "20261117140000_extensions.sql",
    "20261117140100_tenancy_tables.sql",
    "20261117140200_tenancy_functions.sql",
    "20261117140300_tenancy_lifecycle.sql",
    "20261117150000_content_tables.sql",
    "20261117160000_insert_permission_first.sql",
    "20261117160100_user_deletion_safe.sql",
    "20261118100000_mcp_tools.sql",
    "20261118120000_free_project_page.sql",
    "20261118130000_admin.sql",
    "20261118140000_admin_lock_delete.sql",
    "20261118150000_billing.sql",
    "20261118160000_billing_views.sql",
    "20261118170000_sellable_plans.sql",
    "20261118180000_wikilinks_revert.sql",
    "20261118190000_beta.sql",
    "20261118200000_beta_codes_plan_single_use.sql",
    "20261118210000_admin_delete_billing_owner.sql",
    "20261118220000_admin_subscriptions.sql",
    "20261118230000_free_plan_no_timeline_search.sql",
    "20261118240000_page_hierarchy.sql",
    "20261119100000_no_free_plan.sql",
    "20261119110000_usage_costs.sql",
    "20261119120000_stripe_live_mode.sql",
    "20261119130000_open_plans.sql",
    "20261119140000_personal_only.sql",
    "20261119150000_subscription_emails.sql",
    "20261119160000_auto_trial_reminders.sql",
    "20261120100000_event_tasks.sql",
    "20261121100000_embeddings.sql",
    "20261121110000_namespaces.sql",
    "20261121120000_namespaces_wording.sql",
    "20261121130000_private_entries.sql",
    "20261121140000_namespaces_independent_of_plan.sql",
    "20261121150000_resync_namespace_plans.sql",
    "20261121160000_move_entries_between_namespaces.sql",
    "20261122100000_custom_lanes.sql",
    "20261122110000_lifecycle_emails.sql",
    "20261123100000_usage_costs_include_admins.sql",
    "20261123101000_member_roster.sql",
    "20261123110000_settings_account.sql",
    "20261124110000_mcp_rate_limits.sql",
    "20261127100000_realtime_entry.sql",
    "20261128100000_entry_pictures.sql",
    "20261128110000_picture_upkeep.sql",
    "20261130100000_blog.sql",
    "20261130110000_blog_seed.sql",
    "20261201100000_comped_plans.sql",
];

pub(crate) async fn migrate(c: &mut Client) -> Result<Vec<String>> {
    c.batch_execute(
        "create schema if not exists selfhost;
         create table if not exists selfhost.schema_applied (name text primary key, applied_at timestamptz not null default now())",
    )
    .await?;
    // One migrator at a time; held for the session, released below (or when the connection ends).
    c.execute("select pg_advisory_lock(7734002)", &[]).await?;

    let have = recorded_migrations(c).await?;
    let present: bool = c
        .query_one("select to_regclass('public.entry') is not null", &[])
        .await?
        .get(0);

    // A database prepared by db/apply.sh already has the schema but no record of it: take it as current.
    let adopt = have.is_empty() && present;
    if present && !adopt && is_between_legacy_and_baseline(&have) {
        c.execute("select pg_advisory_unlock(7734002)", &[]).await?;
        return Err(crate::PgError::Internal("this database is from before the baseline schema but is not at its last old migration: run memrd 0.1.4 against it first".into()));
    }
    let applied = apply_pending(c, &have, adopt, present).await?;
    let tx = c.transaction().await?;
    // A write locks `entry` and then `auth.users` (its foreign key); the guards need both too. Taken in the same order,
    // they cannot deadlock with a service that is still writing.
    tx.batch_execute("lock table public.entry in share mode")
        .await?;
    tx.batch_execute(GUARDS).await?;
    tx.commit().await?;
    c.execute("select pg_advisory_unlock(7734002)", &[]).await?;
    Ok(applied)
}

/// The names of the migrations this database has recorded as done.
async fn recorded_migrations(c: &mut Client) -> Result<HashSet<String>> {
    Ok(c.query("select name from selfhost.schema_applied", &[])
        .await?
        .iter()
        .map(|r| r.get(0))
        .collect())
}

/// An install from before the baseline has every old migration recorded: its schema is the baseline's, so the baseline is
/// recorded without running. A database in between (some of them) would lose changes silently, so it is refused.
fn is_between_legacy_and_baseline(have: &HashSet<String>) -> bool {
    let legacy = LEGACY.iter().filter(|n| have.contains(**n)).count();
    !have.contains("baseline") && legacy != LEGACY.len()
}

/// Run and record each migration not yet recorded, one transaction each; an adopted schema (or a baseline over a present
/// schema) is recorded without running. Returns the names that ran.
async fn apply_pending(
    c: &mut Client,
    have: &HashSet<String>,
    adopt: bool,
    present: bool,
) -> Result<Vec<String>> {
    let all = std::iter::once(("prelude", PRELUDE)).chain(MIGRATIONS.iter().copied());
    let mut applied = Vec::new();
    for (name, sql) in all {
        if have.contains(name) {
            continue;
        }
        let tx = c.transaction().await?;
        let adopt = adopt || (name == "baseline" && present);
        if !adopt {
            tx.batch_execute(sql).await?;
            applied.push(name.to_string());
        }
        tx.execute(
            "insert into selfhost.schema_applied (name) values ($1)",
            &[&name],
        )
        .await?;
        tx.commit().await?;
    }
    Ok(applied)
}

//! The memr HTTP service as a library: routes, and the three seams that differ between a self-hosted install and hosted
//! memr.io. A binary supplies the implementations; the routes and tool answers are shared.
//!
//! * [`Auth`]: who is calling (a request to an [`Identity`]). Self-hosted: a local bearer token. Hosted: a JWT.
//! * [`Tenancy`]: which user and namespace that identity works in. Self-hosted: the one owner. Hosted: by membership.
//! * [`Entitlements`]: what the plan or license allows right now (can it write?). Self-hosted: the signed license.
//!
//! Routes: `GET /healthz`, `GET /api/config` (what this deployment is and can do, and a self-hosted install's name; the viewer
//! reads it at runtime), and
//! `POST /mcp` (MCP over streamable HTTP, JSON responses; see [`mcp`]).

pub mod api;
mod api_write;
mod backdate;
pub mod bundle;
mod connection;
mod db;
mod diag;
pub mod embedding;
pub mod extras;
pub mod install;
mod journal;
pub mod mcp;
pub mod on_this_day;
pub mod pictures;
mod routes;
mod shrink;
mod snippet;
mod tickets;
pub(crate) mod tools;
pub mod update;
pub mod validate;
mod web;

pub use connection::Connection;
pub use db::{Db, DbGuard};
pub use diag::PoolStats;
pub use install::InstallName;
pub use routes::{McpHandle, build, router, router_with};
pub use update::Updates;
pub use web::{COOKIE as SESSION_COOKIE, WebOptions};

use async_trait::async_trait;
use axum::http::HeaderMap;
use memr_pg::Pg;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

/// Who the caller is, as far as [`Auth`] can tell. `user` is set when the auth scheme names one (a hosted JWT's subject);
/// a self-hosted install has one person, so its token names nobody and [`Tenancy`] picks them.
#[derive(Clone, Debug, Default)]
pub struct Identity {
    pub user: Option<Uuid>,
    /// The verified claims behind `user`, when the auth scheme has them (a hosted JWT's payload). The database then sees
    /// them as the call's claims (`request.jwt.claims`); with none it sees the default for `user`.
    pub claims: Option<Value>,
}

/// The user and the namespace a request acts in.
#[derive(Clone, Copy, Debug)]
pub struct Principal {
    pub user: Uuid,
    pub ns: Uuid,
}

/// What the plan or license allows right now.
#[derive(Clone, Debug)]
pub struct Entitlement {
    pub plan: String,
    /// False once a license has lapsed past its grace: everything stays readable, nothing is deleted.
    pub writes: bool,
}

#[derive(Debug)]
pub enum AuthError {
    /// No credentials at all.
    Missing,
    /// Credentials that do not check out.
    Invalid,
    /// The request itself is refused (answers 403), whatever it carries: say why.
    Rejected(String),
    /// The credentials could not be checked just now (answers 503): they may be good, so say to try again.
    Unavailable(String),
}

#[async_trait]
pub trait Auth: Send + Sync {
    async fn authenticate(&self, headers: &HeaderMap) -> Result<Identity, AuthError>;

    /// Trade a secret typed into the sign-in page for the value of the session cookie that `authenticate` accepts.
    /// `None` when the secret is wrong, or when this scheme has no browser sign-in.
    async fn login(&self, _secret: &str) -> Option<String> {
        None
    }

    /// True while a fresh install still waits for its first-run setup (`/setup`): nobody has chosen a password yet. The
    /// sign-in page and the viewer then send the browser to the wizard. Schemes without a wizard keep the default.
    async fn setup_needed(&self) -> bool {
        false
    }

    /// The wizard's one step that changes anything: check the one-time setup code printed in the service's log, store
    /// the chosen password, and sign the person in. An `Err` is shown to them as it is.
    async fn setup(&self, _code: &str, _password: &str) -> Result<SetupDone, String> {
        Err("this install has no setup wizard".into())
    }

    /// The bearer token an MCP client must send, for the signed-in person's "Connect" page (`GET /api/connect`). `None`
    /// when this scheme has none to show (no sign-in at all, or a hosted JWT).
    async fn connect_token(&self) -> Option<String> {
        None
    }
}

/// What a finished setup hands back: the session cookie's value, and the bearer token that an MCP client sends.
pub struct SetupDone {
    pub session: String,
    pub token: String,
}

#[async_trait]
pub trait Tenancy: Send + Sync {
    /// The user and namespace this identity acts in. `namespace` is the one the call names, or `None` for the identity's
    /// default. An `Err` is shown to the caller, so say what is wrong ("not set up yet: run `memrd init`", or
    /// "not found: namespace X" for one the identity may not use).
    async fn resolve(
        &self,
        pg: &mut Pg,
        who: &Identity,
        namespace: Option<Uuid>,
    ) -> Result<Principal, String>;

    /// Every namespace this identity may name: what `whoami` lists. Defaults to the default one alone.
    async fn offered(&self, pg: &mut Pg, who: &Identity) -> Result<Vec<Uuid>, String> {
        Ok(vec![self.resolve(pg, who, None).await?.ns])
    }

    /// True for a deployment with exactly one namespace: `/api` routes then ignore a namespace they are asked for.
    fn one_namespace(&self) -> bool {
        false
    }
}

#[async_trait]
pub trait Entitlements: Send + Sync {
    async fn entitlement(&self, who: &Principal) -> Entitlement;
}

/// What a deployment supplies.
pub struct Services {
    pub auth: Box<dyn Auth>,
    pub tenancy: Box<dyn Tenancy>,
    pub entitlements: Box<dyn Entitlements>,
    /// Served at `GET /api/config`. Start from [`selfhost_capabilities`].
    pub capabilities: Value,
    /// Where picture files live; none means pictures cannot be stored (the tools say so).
    pub pictures: Option<Box<dyn pictures::Pictures>>,
    /// Turns text into a search vector (and, for the worker, an entry's vector). None, or an answer of `Err`, means search
    /// is keyword-only.
    pub embedder: Option<Arc<dyn embedding::Embeds>>,
    /// Extra lines for an event's card and the `get` tool (see [`extras`]); none adds nothing.
    pub extras: Option<Box<dyn extras::Extras>>,
}

/// `/api/config` for a self-hosted install: one person, no billing, no namespace switcher, no admin area. (Replaces the
/// viewer's build-time `__HOSTED__` flag, so one viewer build serves both.)
pub fn selfhost_capabilities() -> Value {
    json!({
        "mode": "selfhost", "billing": false, "namespaces_ui": false, "admin": false, "version": env!("CARGO_PKG_VERSION"),
        // what the app (ui, `Capabilities` in host.ts) turns on: pictures, undo in Recent changes, any empty lane deletable,
        // and the header's Timeline opening the graph as a mode of its own
        "pictures": true, "undo": true, "usage_report": true, "builtin_lanes_deletable": true, "view_switch": "mode"
    })
}

pub(crate) struct Shared {
    pub db: Db,
    pub svc: Services,
    pub web: WebOptions,
}

pub(crate) type State = Arc<Shared>;

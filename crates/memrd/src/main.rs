//! memrd: the self-hosted memr daemon. One user, one namespace, one Postgres.
//!
//! `init` sets the database and the install up; `serve` answers MCP over HTTP on this machine (bearer token, no tunnel
//! needed). Next (the design is in memr, project "memr self-hosted"): `activate` (sign in at memr.io, get a license), a setup wizard, and the outbound
//! tunnel to the relay, so Claude can reach the install from anywhere.

mod activation;
mod embeddings;
mod local;
mod tunnel;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use ed25519_dalek::SigningKey;
use memr_core::NewEntry;
use memr_pg::Pg;
use memr_proto::license;
use memr_server::{Db, Services};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Parser)]
#[command(
    name = "memrd",
    version,
    about = "Self-hosted memr: your notes, to-dos and life events on your own machine"
)]
struct Cli {
    /// Where the install key and license live.
    #[arg(long, env = "MEMR_HOME", global = true)]
    home: Option<PathBuf>,
    /// The install's Postgres (the hosted migrations applied; see selfhost/db).
    #[arg(long, env = "MEMR_DATABASE_URL", global = true)]
    database_url: Option<String>,
    /// Where activation talks to (memr.io; changed for tests or staging).
    #[arg(long, env = "MEMR_ACTIVATION_URL", global = true, default_value = activation::DEFAULT_URL)]
    activation_url: String,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum AuthMode {
    Token,
    None,
}

#[derive(Subcommand)]
enum Cmd {
    /// Create the install key and the one owner (and their home namespace) in the database.
    Init {
        #[arg(long, default_value = "owner@selfhost.local")]
        email: String,
    },
    /// Show where things are, the license, and the plan limits.
    Status,
    /// Sign in at memr.io and fetch a license for this install.
    Activate,
    /// Tell memr.io this install is gone (so the account can activate another) and forget its license.
    Deactivate {
        /// Forget the license here even if memr.io cannot be reached.
        #[arg(long)]
        local_only: bool,
    },
    /// Answer MCP (and /healthz, /api/config) over HTTP, for Claude Desktop or Code on this machine. The tunnel to the
    /// relay joins this later.
    Serve {
        #[arg(long, env = "MEMR_LISTEN", default_value = "127.0.0.1:8787")]
        listen: String,
        /// Serve the viewer (its non-hosted build: index.html, app.js ...) from this directory, with a sign-in page.
        #[arg(long, env = "MEMR_VIEWER_DIR")]
        viewer_dir: Option<PathBuf>,
        /// How callers prove who they are. `token`: a bearer token (`memrd token`) or the sign-in page. `none`: nothing to
        /// sign in to, for a service on your own machine; only requests that name this machine are answered.
        #[arg(long, env = "MEMR_AUTH", value_enum, default_value = "token")]
        auth: AuthMode,
        /// With `--auth none`: also answer to these host names (comma separated), e.g. behind your own proxy.
        #[arg(long, env = "MEMR_ALLOWED_HOSTS", value_delimiter = ',')]
        allowed_hosts: Vec<String>,
        /// With `--auth none`: allow listening on an address other machines can reach (a container publishes the port
        /// itself, so it listens on 0.0.0.0 inside). Without it, `--auth none` refuses anything but loopback.
        /// The directory this service shares with the optional updater container (see updater/): upgrade requests go in, its
        /// status comes out. Without one, the app shows the commands to upgrade by hand.
        #[arg(long, env = "MEMR_UPDATES_DIR")]
        updates_dir: Option<PathBuf>,
        #[arg(long, env = "MEMR_ALLOW_OPEN_BIND", value_parser = clap::builder::BoolishValueParser::new(), default_value_t = false, num_args = 0..=1, default_missing_value = "true")]
        allow_open_bind: bool,
    },
    /// Print the compose file for running memr from the published images (so nothing needs cloning).
    Compose,
    /// Print a .env for that compose file, with fresh random database passwords.
    Env,
    /// Print the bearer token that /mcp requires (it is a secret: this is how you copy it into Claude's config).
    Token,
    /// Print the one-time code the first-run setup page asks for (only while no password has been chosen).
    SetupCode,
    /// Forget the web password, for when it is lost: the app's next visit is the setup page again, with a new code.
    ResetPassword,
    /// Exit 0 if a running `serve` answers /healthz (what the container's health check runs).
    Healthcheck {
        #[arg(long, env = "MEMR_LISTEN", default_value = "127.0.0.1:8787")]
        listen: String,
    },
    /// Write everything (entries, links, history, lanes) as JSON to standard output. Picture files are not included:
    /// with --zip, the output is a .zip bundle of that JSON and the pictures (`memrd export --zip > memr-export.zip`).
    Export {
        /// Write a .zip bundle with the picture files instead of the JSON alone.
        #[arg(long)]
        zip: bool,
    },
    /// Add the contents of an export to this install: a .json file (from this command, or the download in the memr.io
    /// app) or a .zip bundle with pictures (from `export --zip`, or the app's download with pictures). Nothing already here
    /// is changed. `-` reads standard input.
    Import {
        file: PathBuf,
        /// Report what would happen without keeping any of it.
        #[arg(long)]
        dry_run: bool,
    },
    /// Add a note, or with --kind event an event (needs --lane, --confidence and --source).
    Add {
        title: String,
        #[arg(long, default_value = "note")]
        kind: String,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        lane: Option<String>,
        #[arg(long)]
        confidence: Option<String>,
        #[arg(long)]
        start: Option<String>,
        #[arg(long)]
        end: Option<String>,
        #[arg(long)]
        source: Option<String>,
    },
    /// Search entries (no query lists the most important).
    Search { query: Vec<String> },
    /// Recent changes, with the numbers to revert by.
    Changes {
        #[arg(long, default_value_t = 20)]
        limit: i32,
    },
    /// Undo a change by number.
    Revert {
        number: i64,
        #[arg(long)]
        force: bool,
    },
}

fn home(cli: &Cli) -> Result<PathBuf> {
    if let Some(h) = &cli.home {
        return Ok(h.clone());
    }
    if let Ok(x) = std::env::var("XDG_DATA_HOME") {
        return Ok(PathBuf::from(x).join("memr"));
    }
    let h = std::env::var("HOME").context("HOME is not set; pass --home")?;
    Ok(PathBuf::from(h).join(".local/share/memr"))
}

/// The token `/mcp` requires: `MEMR_MCP_TOKEN` if set, else the one `init` saved in the home directory.
fn mcp_token(dir: &std::path::Path) -> Result<String> {
    if let Ok(t) = std::env::var("MEMR_MCP_TOKEN") {
        if t.len() >= 32 {
            return Ok(t);
        }
        bail!("MEMR_MCP_TOKEN is too short: use at least 32 characters (`openssl rand -hex 32`)");
    }
    let path = dir.join("mcp.token");
    let t = fs::read_to_string(&path)
        .with_context(|| format!("reading {} (run `memrd init` first)", path.display()))?;
    Ok(t.trim().to_string())
}

/// The install's private key: 32 random bytes, readable only by this user. It never leaves the machine; only its
/// public half goes to memr.io at activation.
fn install_key(dir: &std::path::Path, create: bool) -> Result<SigningKey> {
    let path = dir.join("install.key");
    match fs::read(&path) {
        Ok(b) => {
            Ok(SigningKey::from_bytes(&b.try_into().map_err(|_| {
                anyhow::anyhow!("{} is damaged", path.display())
            })?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && create => {
            let mut seed = [0u8; 32];
            getrandom::fill(&mut seed).map_err(|e| anyhow::anyhow!("no randomness: {e}"))?;
            local::write_private(&path, &seed)?;
            Ok(SigningKey::from_bytes(&seed))
        }
        Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
    }
}

async fn shutdown() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}

/// A plain HTTP/1.0 GET over TCP, so the container needs no curl.
async fn healthcheck(listen: &str) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // `0.0.0.0:8787` is how a server listens; to connect, use the loopback address.
    let addr = listen
        .replace("0.0.0.0", "127.0.0.1")
        .replace("[::]", "[::1]");
    let probe = async {
        let mut c = tokio::net::TcpStream::connect(&addr).await?;
        c.write_all(b"GET /healthz HTTP/1.0\r\nHost: localhost\r\n\r\n")
            .await?;
        let mut head = String::new();
        c.take(64).read_to_string(&mut head).await?;
        anyhow::Ok(head)
    };
    let head = tokio::time::timeout(std::time::Duration::from_secs(5), probe)
        .await
        .context("no answer in 5 seconds")??;
    if head.starts_with("HTTP/1.0 200") || head.starts_with("HTTP/1.1 200") {
        Ok(())
    } else {
        bail!("unhealthy: {}", head.lines().next().unwrap_or(""))
    }
}

async fn connect(cli: &Cli) -> Result<(Pg, uuid::Uuid, uuid::Uuid)> {
    let url = cli
        .database_url
        .as_deref()
        .context("no database: set MEMR_DATABASE_URL (or --database-url)")?;
    let mut pg = Pg::connect(url).await?;
    let (user, ns) = pg
        .owner()
        .await?
        .context("not set up yet: run `memrd init`")?;
    Ok((pg, user, ns))
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let dir = home(&cli)?;
    match &cli.cmd {
        Cmd::Init { email } => init(&cli, &dir, email).await?,
        Cmd::Status => status(&cli, &dir).await?,
        Cmd::Activate => {
            let key = install_key(&dir, false).context("no install key: run `memrd init` first")?;
            let c =
                activation::activate(&cli.activation_url, &dir, &key, activation::issuer_keys())
                    .await?;
            println!("activated: {}", activation::describe(&c, activation::now()));
        }
        Cmd::Deactivate { local_only } => deactivate(&cli, &dir, *local_only).await?,
        Cmd::Compose => print!("{}", include_str!("../../../compose.release.yaml")),
        Cmd::Env => print_env()?,
        Cmd::Token => println!("{}", mcp_token(&dir)?),
        Cmd::SetupCode => setup_code(&dir)?,
        Cmd::ResetPassword => reset_password(&dir)?,
        Cmd::Healthcheck { listen } => healthcheck(listen).await?,
        Cmd::Serve {
            listen,
            viewer_dir,
            auth,
            allowed_hosts,
            allow_open_bind,
            updates_dir,
        } => {
            let opts = ServeOpts {
                listen,
                viewer_dir,
                auth: *auth,
                allowed_hosts,
                allow_open_bind: *allow_open_bind,
                updates_dir,
            };
            serve(&cli, &dir, &opts).await?;
        }
        Cmd::Export { zip } => export(&cli, &dir, *zip).await?,
        Cmd::Import { file, dry_run } => import(&cli, &dir, file, *dry_run).await?,
        Cmd::Add {
            title,
            kind,
            summary,
            lane,
            confidence,
            start,
            end,
            source,
        } => {
            let new = NewEntry {
                kind: kind.clone(),
                title: title.clone(),
                summary: summary.clone().unwrap_or_default(),
                lane: lane.clone(),
                confidence: confidence.clone(),
                start: start.clone(),
                end: end.clone(),
                source: source.clone(),
                ..Default::default()
            };
            add(&cli, &new).await?;
        }
        Cmd::Search { query } => search(&cli, query).await?,
        Cmd::Changes { limit } => changes(&cli, *limit).await?,
        Cmd::Revert { number, force } => {
            let (mut pg, user, ns) = connect(&cli).await?;
            let r = pg.revert_change(user, ns, *number, *force).await?;
            println!("reverted: change {}", r["change"]);
        }
    }
    Ok(())
}

/// `memrd init`: the install key, the database schema, the MCP token and the one owner.
async fn init(cli: &Cli, dir: &Path, email: &str) -> Result<()> {
    fs::create_dir_all(dir)?;
    let key = install_key(dir, true)?;
    let url = cli
        .database_url
        .as_deref()
        .context("no database: set MEMR_DATABASE_URL (or --database-url)")?;
    let mut pg = Pg::connect(url).await?;
    let applied = pg.migrate_schema().await?;
    if applied.is_empty() {
        println!("database schema is current");
    } else {
        println!("database schema: applied {} files", applied.len());
    }
    if dir.join("mcp.token").exists() {
        // keep the token the person has already put in Claude's config
    } else {
        local::write_private(&dir.join("mcp.token"), local::new_token()?.as_bytes())?;
    }
    // The plan is what the license will say; until activation it is the hosted `personal` plan: 1 seat, 1 namespace.
    let (user, ns, _) = pg.bootstrap_owner_new(email, "personal", true).await?;
    println!("initialized {}", dir.display());
    println!("install key: {}", license::encode_key(&key.verifying_key()));
    println!("owner {user}, namespace {ns}");
    println!("next: memrd serve   (and memrd token, for Claude's config)");
    Ok(())
}

/// `memrd status`: where things are, the license, and the plan limits.
async fn status(cli: &Cli, dir: &Path) -> Result<()> {
    let key = install_key(dir, false).ok();
    println!("home:      {}", dir.display());
    println!(
        "install:   {}",
        key.map(|k| license::encode_key(&k.verifying_key()))
            .unwrap_or_else(|| "none (run memrd init)".into())
    );
    println!("license:   {}", license_status(dir));
    if cli.database_url.is_some() {
        let (mut pg, user, ns) = connect(cli).await?;
        let l = pg.namespace_limits(user, ns).await?;
        println!(
            "plan:      {} ({} seat, {} writes left this month)",
            l["plan"], l["seat_cap"], l["writes_left"]
        );
    } else {
        println!("database:  not configured (MEMR_DATABASE_URL)");
    }
    Ok(())
}

/// One line on the install's license, for `memrd status`.
fn license_status(dir: &Path) -> String {
    let issuers = activation::issuer_keys();
    match install_key(dir, false) {
        Err(_) => "not activated (run memrd init first)".to_string(),
        Ok(k) => match activation::current(dir, &issuers, &k.verifying_key()) {
            Ok(Some(c)) => activation::describe(&c, activation::now()),
            Ok(None) => {
                "not activated (memr works fully without it; activation is for the tunnel)".into()
            }
            Err(e) => format!("{e:#}"),
        },
    }
}

/// `memrd deactivate`: tell memr.io this install is gone, then forget its license.
async fn deactivate(cli: &Cli, dir: &Path, local_only: bool) -> Result<()> {
    let key = install_key(dir, false).context("no install key: run `memrd init` first")?;
    let (base, d, issuers, lo) = (
        cli.activation_url.clone(),
        dir.to_path_buf(),
        activation::issuer_keys(),
        local_only,
    );
    tokio::task::spawn_blocking(move || activation::deactivate(&base, &d, &key, &issuers, lo))
        .await??;
    println!("deactivated; this install keeps working without a license");
    Ok(())
}

/// `memrd env`: a .env for the compose file, with fresh random database passwords.
fn print_env() -> Result<()> {
    println!("# memr: database passwords (keep this file private)");
    println!("MEMR_DB_ADMIN_PASSWORD={}", &local::new_token()?[..48]);
    println!("MEMR_DB_PASSWORD={}", &local::new_token()?[..48]);
    println!(
        "# MEMR_AUTH=none            # no sign-in at all (own machine only); default is token"
    );
    println!(
        "# MEMR_BIND=0.0.0.0         # also reachable from your network (default: this machine only); keep token sign-in"
    );
    println!(
        "# MEMR_EXTRA_CA_FILE=./extra-ca.pem   # a network that inspects TLS (company VPN or proxy): its root certificate, PEM"
    );
    Ok(())
}

/// `memrd setup-code`: the one-time code the first-run setup page asks for.
fn setup_code(dir: &Path) -> Result<()> {
    let auth = local::TokenAuth::with_home(mcp_token(dir)?, dir)?;
    match auth.setup_code() {
        Some(c) => println!("{c}"),
        None => {
            bail!("this install already has a password; `memrd reset-password` forgets it")
        }
    }
    Ok(())
}

/// `memrd reset-password`: forget the web password; the next visit is the setup page again.
fn reset_password(dir: &Path) -> Result<()> {
    local::TokenAuth::reset_password(dir)?;
    let auth = local::TokenAuth::with_home(mcp_token(dir)?, dir)?;
    println!(
        "password forgotten. Open the app to set a new one; setup code: {}",
        auth.setup_code().unwrap_or_default()
    );
    Ok(())
}

/// The options of `memrd serve`.
struct ServeOpts<'a> {
    listen: &'a str,
    viewer_dir: &'a Option<PathBuf>,
    auth: AuthMode,
    allowed_hosts: &'a [String],
    allow_open_bind: bool,
    updates_dir: &'a Option<PathBuf>,
}

/// `memrd serve`: answer MCP, the API and the app over HTTP until stopped.
async fn serve(cli: &Cli, dir: &Path, opts: &ServeOpts<'_>) -> Result<()> {
    let listen = opts.listen;
    // read the extra certificate authorities now, so the log says at start whether they were found (not only at the
    // first connection out, which can be a minute later)
    memr_tls::extra_roots();
    let url = cli
        .database_url
        .clone()
        .context("no database: set MEMR_DATABASE_URL (or --database-url)")?;
    let auth = serve_auth(dir, opts)?;
    // Links to pictures start with the address people reach this install at (MEMR_PUBLIC_URL behind a proxy).
    let base = std::env::var("MEMR_PUBLIC_URL").unwrap_or_else(|_| format!("http://{listen}"));
    let services = Services {
        auth,
        tenancy: Box::new(local::OwnerTenancy),
        entitlements: Box::new(activation::Licensed {
            dir: dir.to_path_buf(),
            issuers: activation::issuer_keys(),
            install: install_key(dir, false).ok().map(|k| k.verifying_key()),
        }),
        capabilities: memr_server::selfhost_capabilities(),
        pictures: Some(Box::new(local::FilePictures::open(dir, &base)?)),
        embedder: embeddings::start(dir, url.clone()),
        extras: None,
    };
    let web = serve_web(cli, dir, opts);
    let pool = db_pool_size();
    eprintln!("memrd: up to {pool} database connections (MEMR_DB_POOL)");
    let (app, mcp) = memr_server::build(Db::with_size(url, pool), services, web);
    spawn_tunnel(dir, mcp);
    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .with_context(|| format!("listening on {listen}"))?;
    println!("memrd serving on http://{}", listener.local_addr()?);
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

/// How many database connections `serve` may hold at once. One meant every MCP call, app request and live-update poll took
/// turns on a single connection, so one slow call held up everything behind it.
fn db_pool_size() -> usize {
    pool_size_from(std::env::var("MEMR_DB_POOL").ok().as_deref())
}

fn pool_size_from(v: Option<&str>) -> usize {
    v.and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|n| *n >= 1)
        .map_or(4, |n| n.min(32))
}

/// How `serve` checks callers: a token (printing the setup code on a first run), or no sign-in on this machine only.
fn serve_auth(dir: &Path, opts: &ServeOpts<'_>) -> Result<Box<dyn memr_server::Auth>> {
    let listen = opts.listen;
    Ok(match opts.auth {
        AuthMode::Token => {
            let auth = local::TokenAuth::with_home(mcp_token(dir)?, dir)?;
            if let Some(code) = auth.setup_code() {
                println!(
                    "memrd: first run. Open http://{listen}/setup and enter the setup code {code} to choose a password."
                );
            }
            Box::new(auth)
        }
        AuthMode::None => {
            if !local::is_loopback(listen) && !opts.allow_open_bind {
                bail!(
                    "--auth none on {listen}: other machines could reach this with no sign-in. Listen on 127.0.0.1, or pass --allow-open-bind if something else (a container's published port, a firewall) keeps it local."
                );
            }
            eprintln!(
                "memrd: NO SIGN-IN. Anyone who can reach {listen} and names this machine can read and change everything."
            );
            Box::new(local::NoAuth::new(opts.allowed_hosts.to_vec()))
        }
    })
}

/// The app's side of `serve`: the viewer, release checks and upgrades, the memr.io connection and the install name.
/// Starts the release checks and the license renewal.
fn serve_web(cli: &Cli, dir: &Path, opts: &ServeOpts<'_>) -> memr_server::WebOptions {
    // Looks for new releases every half day, and asks the updater container (if one runs) to install them.
    // (MEMR_UPDATE_REGISTRY: a registry mirror to look at instead of ghcr.io)
    let updates = std::sync::Arc::new(memr_server::Updates::with_registry(
        dir,
        opts.updates_dir.as_deref(),
        env!("CARGO_PKG_VERSION"),
        &std::env::var("MEMR_UPDATE_REGISTRY")
            .unwrap_or_else(|_| memr_server::update::REGISTRY.to_string()),
    ));
    updates.spawn();
    if let Ok(key) = install_key(dir, false) {
        activation::spawn_renewal(
            cli.activation_url.clone(),
            dir.to_path_buf(),
            key,
            activation::issuer_keys(),
        );
    }
    let connection: Option<std::sync::Arc<dyn memr_server::Connection>> =
        install_key(dir, false).ok().map(|key| {
            std::sync::Arc::new(activation::Manager::new(
                cli.activation_url.clone(),
                dir.to_path_buf(),
                key,
                activation::issuer_keys(),
            )) as std::sync::Arc<dyn memr_server::Connection>
        });
    memr_server::WebOptions {
        viewer_dir: opts.viewer_dir.clone(),
        updates: Some(updates),
        connection,
        install: Some(std::sync::Arc::new(memr_server::InstallName::new(dir))),
    }
}

/// With a license that carries the tunnel, keep a connection to the relay so Claude can reach this install from
/// anywhere. (MEMR_RELAY_URL: another relay, for testing; MEMR_TUNNEL=off: never dial out.)
fn spawn_tunnel(dir: &Path, mcp: memr_server::McpHandle) {
    if std::env::var("MEMR_TUNNEL").map_or(true, |v| v != "off")
        && let Ok(key) = install_key(dir, false)
    {
        tokio::spawn(tunnel::run(
            tunnel::Config {
                url: std::env::var("MEMR_RELAY_URL")
                    .unwrap_or_else(|_| tunnel::DEFAULT_URL.to_string()),
                dir: dir.to_path_buf(),
                key,
                issuers: activation::issuer_keys(),
            },
            mcp,
        ));
    }
}

/// `memrd export`: the JSON document, or with `zip` the bundle, to standard output.
async fn export(cli: &Cli, dir: &Path, zip: bool) -> Result<()> {
    let (mut pg, user, ns) = connect(cli).await?;
    let doc = pg.export(user, ns).await?;
    let pictures = memr_server::bundle::picture_paths(&doc).len();
    if !zip {
        println!("{doc}");
        if pictures > 0 {
            eprintln!(
                "memrd: {pictures} picture files are not in this JSON; `memrd export --zip` writes a .zip with them"
            );
        }
        return Ok(());
    }
    use std::io::IsTerminal;
    if std::io::stdout().is_terminal() {
        bail!(
            "a .zip is not for the terminal: send it to a file, as in `memrd export --zip > {}`",
            memr_server::bundle::file_name(&doc)
        );
    }
    let store = local::FilePictures::open(dir, "")?;
    let out = std::io::BufWriter::new(std::io::stdout().lock());
    let n = memr_server::bundle::write_stream(&doc, Some(&store), out)
        .await
        .map_err(anyhow::Error::msg)?;
    eprintln!(
        "memrd: wrote {} entries and {n} of {pictures} pictures",
        doc["counts"]["entries"]
    );
    Ok(())
}

/// `memrd import`: add an export's contents to this install (or, with `--dry-run`, say what that would do). A .zip
/// (from its first bytes) is a bundle with pictures; anything else is read as the JSON document.
async fn import(cli: &Cli, dir: &Path, file: &Path, dry_run: bool) -> Result<()> {
    use std::io::{Read, Seek};
    let mut f = if file.as_os_str() == "-" {
        // A bundle is read by seeking around in it: standard input goes to a scratch file first.
        let mut spool = memr_server::bundle::spool().context("making a scratch file")?;
        std::io::copy(&mut std::io::stdin().lock(), &mut spool)
            .context("reading standard input")?;
        spool.rewind()?;
        spool
    } else {
        std::fs::File::open(file).with_context(|| format!("reading {}", file.display()))?
    };
    let mut head = Vec::new();
    (&mut f).take(4).read_to_end(&mut head)?;
    f.rewind()?;
    let (mut pg, ..) = connect(cli).await?;
    let r = if memr_server::bundle::is_zip(&head) {
        let store = local::FilePictures::open(dir, "")?;
        memr_server::bundle::import(&mut pg, f, Some(&store), dry_run)
            .await
            .map_err(anyhow::Error::msg)?
    } else {
        let mut text = String::new();
        f.read_to_string(&mut text).context("reading the file")?;
        let doc = serde_json::from_str(&text).context("not a JSON file")?;
        pg.import(&doc, dry_run).await?
    };
    print_import(&r, dry_run);
    Ok(())
}

fn print_import(r: &serde_json::Value, dry_run: bool) {
    if dry_run {
        println!("dry run, nothing was kept. It would give:");
    }
    for (label, key) in [
        ("entries added", "added"),
        ("already here (left as they are)", "already_here"),
        ("links added", "links"),
        ("links skipped (an end is not here)", "links_skipped"),
        ("lanes added", "lanes_added"),
        ("pictures added", "pictures_added"),
        (
            "pictures without a usable file (dropped)",
            "pictures_dropped",
        ),
        (
            "entries moved to the top (parent not here)",
            "parents_dropped",
        ),
    ] {
        println!("{label}: {}", r[key]);
    }
}

/// `memrd add`.
async fn add(cli: &Cli, new: &NewEntry) -> Result<()> {
    let (mut pg, user, ns) = connect(cli).await?;
    let added = pg.add(user, ns, new, None).await?;
    match added.change {
        Some(n) => println!("added {} (change {n})", added.id),
        None => println!("{} was already there; nothing changed", added.id),
    }
    Ok(())
}

/// `memrd search`: one line per entry found.
async fn search(cli: &Cli, query: &[String]) -> Result<()> {
    let (mut pg, user, ns) = connect(cli).await?;
    let q = query.join(" ");
    let rows = pg
        .search_entries(
            user,
            ns,
            (!q.is_empty()).then_some(q.as_str()),
            None,
            None,
            20,
        )
        .await?;
    for r in rows.as_array().into_iter().flatten() {
        println!(
            "{}  {}  {}",
            r["id"].as_str().unwrap_or(""),
            r["kind"].as_str().unwrap_or(""),
            r["title"].as_str().unwrap_or("")
        );
    }
    Ok(())
}

/// `memrd changes`: recent changes, newest first, with the numbers to revert by.
async fn changes(cli: &Cli, limit: i32) -> Result<()> {
    let (mut pg, user, ns) = connect(cli).await?;
    for c in pg
        .recent_changes(user, ns, limit, None, None)
        .await?
        .as_array()
        .into_iter()
        .flatten()
    {
        let titles: Vec<String> = c["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| {
                format!(
                    "{} {}",
                    e["action"].as_str().unwrap_or(""),
                    e["title"].as_str().unwrap_or("")
                )
            })
            .collect();
        println!("{:>5}  {}", c["change"], titles.join("; "));
    }
    Ok(())
}

#[cfg(test)]
mod pool_tests {
    use super::pool_size_from;

    #[test]
    fn pool_size_defaults_to_four_and_is_capped() {
        assert_eq!(pool_size_from(None), 4);
        assert_eq!(pool_size_from(Some("x")), 4);
        assert_eq!(pool_size_from(Some("0")), 4);
        assert_eq!(pool_size_from(Some(" 8 ")), 8);
        assert_eq!(pool_size_from(Some("500")), 32);
    }
}

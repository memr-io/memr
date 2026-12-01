//! Bundles the database schema into the binary: the compatibility prelude, the baseline, any later migrations (db/migrations,
//! in name order) and the self-host guards. `memrd init` applies them, so a fresh Postgres needs nothing but the roles from
//! the image.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::{env, fs};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let db = manifest.join("../../db").canonicalize().unwrap();
    let migrations = db.join("migrations");
    let mut names: Vec<String> = fs::read_dir(&migrations)
        .map(|rd| {
            rd.map(|e| e.unwrap().file_name().into_string().unwrap())
                .filter(|n| n.ends_with(".sql"))
                .collect()
        })
        .unwrap_or_default();
    names.sort();

    let prelude = db.join("prelude.sql");
    let baseline = db.join("baseline.sql");
    let guards = db.join("selfhost.sql");
    let mut out = String::new();
    writeln!(
        out,
        "pub const PRELUDE: &str = include_str!({:?});",
        prelude
    )
    .unwrap();
    writeln!(out, "pub const GUARDS: &str = include_str!({:?});", guards).unwrap();
    writeln!(out, "pub const MIGRATIONS: &[(&str, &str)] = &[").unwrap();
    writeln!(out, "    (\"baseline\", include_str!({:?})),", baseline).unwrap();
    for n in &names {
        let p = migrations.join(n);
        writeln!(out, "    ({:?}, include_str!({:?})),", n, p).unwrap();
        println!("cargo:rerun-if-changed={}", p.display());
    }
    writeln!(out, "];").unwrap();
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("bundle.rs"),
        out,
    )
    .unwrap();
    for p in [&migrations, &prelude, &baseline, &guards] {
        println!("cargo:rerun-if-changed={}", p.display());
    }
}

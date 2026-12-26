//! Embeds what the TypeScript side of the repository owns, so nothing is written down twice:
//! the release version (root package.json), the command catalog (docs/contracts/v1/commands.json)
//! and the SQLite migrations (packages/server/drizzle-sqlite).

use std::path::{Path, PathBuf};
use std::{env, fs};

fn main() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets it")).join("..");
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets it"));

    let manifest = root.join("package.json");
    println!("cargo:rustc-env=PROFITMAKER_VERSION={}", version(&read(&manifest)));
    watch(&manifest);

    let terminal_api = root.join("packages/sdk/src/version.ts");
    println!("cargo:rustc-env=PROFITMAKER_TERMINAL_API={}", terminal_api_version(&read(&terminal_api)));
    watch(&terminal_api);

    let catalog = root.join("docs/contracts/v1/commands.json");
    write(&out.join("commands.json"), &minify(&read(&catalog)));
    watch(&catalog);

    let folder = root.join("packages/server/drizzle-sqlite");
    watch(&folder);
    let journal = folder.join("meta/_journal.json");
    watch(&journal);
    write(&out.join("journal.json"), &read(&journal));
    let mut files: Vec<PathBuf> = fs::read_dir(&folder)
        .unwrap_or_else(|e| panic!("{}: {e}", folder.display()))
        .map(|entry| entry.expect("a readable folder").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sql"))
        .collect();
    files.sort();
    let mut list = String::from("pub const FILES: &[(&str, &str)] = &[\n");
    for file in &files {
        watch(file);
        let tag = file.file_stem().expect("a file name").to_string_lossy();
        list.push_str(&format!("    ({tag:?}, include_str!({:?})),\n", file.display().to_string()));
    }
    list.push_str("];\n");
    write(&out.join("migrations.rs"), &list);
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn write(path: &Path, text: &str) {
    fs::write(path, text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
}

fn watch(path: &Path) {
    println!("cargo:rerun-if-changed={}", path.display());
}

/// The first "version" of the manifest: the release of the whole repository.
fn version(manifest: &str) -> String {
    let after = manifest.split_once("\"version\"").expect("package.json has a version").1;
    after.split('"').nth(1).expect("the version is a string").to_owned()
}

/// What the terminal gives a module, by the constant that the SDK exports.
fn terminal_api_version(source: &str) -> String {
    let after = source.split_once("TERMINAL_API_VERSION = '").expect("version.ts names the version").1;
    after.split('\'').next().expect("the version is a string").to_owned()
}

/// JSON without the whitespace between its tokens.
fn minify(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    let (mut in_string, mut escaped) = (false, false);
    for c in json.chars() {
        if in_string {
            in_string = escaped || c != '"';
            escaped = c == '\\' && !escaped;
        } else if c.is_ascii_whitespace() {
            continue;
        } else {
            in_string = c == '"';
        }
        out.push(c);
    }
    out
}

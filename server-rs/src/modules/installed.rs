//! A module as the terminal sees it, and the files that it gives to the page.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::contract::ModuleWidget;

/// The record of the installed modules, written by the process that runs them.
const RECORD: &str = "modules.json";

/// What the record says about a module and the terminal shows. The rest belongs to one run of that process
/// (`pendingRestart`, `error`) or to the server alone (`archive`).
const SHOWN: [&str; 6] = ["npmName", "version", "enabled", "dev", "sourceUrl", "manifest"];

#[derive(Debug)]
pub struct Module {
    pub id: String,
    /// What the list of the terminal holds about it.
    pub shown: Map<String, Value>,
    dir: PathBuf,
}

/// A file that a page asks for.
#[derive(Clone, Debug)]
pub enum PageFile {
    Bundle,
    Style,
    /// By its path next to the bundle.
    Asset(String),
}

impl Module {
    /// From an entry of the running process: what the list shows, and the folder of the package.
    pub fn told(entry: Value) -> Option<Self> {
        let Value::Object(mut shown) = entry else { return None };
        let id = shown.get("id")?.as_str()?.to_owned();
        let Some(Value::String(dir)) = shown.remove("dir") else { return None };
        Some(Self { id, shown, dir: dir.into() })
    }

    fn recorded(id: String, state: &Value, modules_dir: &Path) -> Option<Self> {
        let package = state.get("npmName")?.as_str()?;
        let mut shown: Map<_, _> =
            SHOWN.iter().filter_map(|name| Some(((*name).to_owned(), state.get(name)?.clone()))).collect();
        shown.insert("id".to_owned(), id.clone().into());
        Some(Self { id, shown, dir: modules_dir.join("node_modules").join(package) })
    }

    /// Whether it answers requests.
    pub fn has_routes(&self) -> bool {
        self.shown.get("enabled") == Some(&Value::Bool(true))
            && self.manifest("/backend/entry").and_then(Value::as_str).is_some()
    }

    /// Whether its manifest lets it bring providers of market data.
    pub fn may_register_providers(&self) -> bool {
        let permissions = self.manifest("/permissions").and_then(Value::as_array);
        self.has_routes() && permissions.into_iter().flatten().any(|permission| permission == "provider")
    }

    pub fn widgets(&self) -> impl Iterator<Item = ModuleWidget> {
        let text = |widget: &Value, name: &str| widget.get(name).and_then(Value::as_str).map(str::to_owned);
        self.manifest("/frontend/widgets").and_then(Value::as_array).into_iter().flatten().filter_map(move |widget| {
            Some(ModuleWidget { kind: text(widget, "type")?, module_id: self.id.clone(), title: text(widget, "title") })
        })
    }

    /// The bytes of a page file and their type. Reads the disk.
    pub fn read(&self, file: &PageFile) -> Option<(Vec<u8>, &'static str)> {
        let bundle = self.dir.join(self.manifest("/frontend/entry")?.as_str()?);
        let path = match file {
            PageFile::Bundle => inside(&self.dir, &bundle)?,
            PageFile::Style => inside(&self.dir, &self.dir.join(self.manifest("/frontend/style")?.as_str()?))?,
            PageFile::Asset(rest) => {
                let base = bundle.parent()?;
                inside(base, &base.join("assets").join(rest))?
            }
        };
        let kind = match file {
            PageFile::Bundle => "application/javascript",
            PageFile::Style => "text/css",
            PageFile::Asset(_) => media_type(&path),
        };
        Some((fs::read(path).ok()?, kind))
    }

    fn manifest(&self, pointer: &str) -> Option<&Value> {
        self.shown.get("manifest")?.pointer(pointer)
    }
}

/// The modules that the record in `dir` names, by id.
pub fn recorded(dir: &Path) -> Vec<Module> {
    let path = dir.join(RECORD);
    let text = match fs::read(&path) {
        Ok(text) => text,
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("cannot read {RECORD}: {error}");
            }
            return Vec::new();
        }
    };
    match serde_json::from_slice::<Map<String, Value>>(&text) {
        Ok(states) => states.into_iter().filter_map(|(id, state)| Module::recorded(id, &state, dir)).collect(),
        Err(error) => {
            tracing::warn!("{RECORD} is broken: {error}");
            Vec::new()
        }
    }
}

/// The real path of a file, if it lies in `base`. A link may lead out of it.
fn inside(base: &Path, path: &Path) -> Option<PathBuf> {
    let (base, path) = (base.canonicalize().ok()?, path.canonicalize().ok()?);
    (path.starts_with(base) && path.is_file()).then_some(path)
}

fn media_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()).unwrap_or_default() {
        "js" | "mjs" => "application/javascript",
        "css" => "text/css",
        "json" | "map" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn module(shown: Value) -> Module {
        Module::told(shown).unwrap()
    }

    #[test]
    fn a_disabled_module_and_one_without_a_server_part_have_no_routes() {
        let with = |enabled: bool, manifest: Value| {
            module(json!({ "id": "a", "dir": "/a", "enabled": enabled, "manifest": manifest })).has_routes()
        };
        assert!(with(true, json!({ "backend": { "entry": "b.js" } })));
        assert!(!with(false, json!({ "backend": { "entry": "b.js" } })));
        assert!(!with(true, json!({ "frontend": { "entry": "w.js" } })));
    }

    #[test]
    fn the_record_gives_only_what_the_terminal_shows() {
        let state = json!({
            "npmName": "@x/a", "version": "1.0.0", "enabled": true, "archive": "a.tgz", "error": "old",
            "pendingRestart": true, "manifest": {},
        });
        let module = Module::recorded("a".to_owned(), &state, Path::new("/m")).unwrap();
        assert_eq!(module.dir, Path::new("/m/node_modules/@x/a"));
        let expected = json!({ "id": "a", "npmName": "@x/a", "version": "1.0.0", "enabled": true, "manifest": {} });
        assert_eq!(Value::Object(module.shown), expected);
    }

    #[test]
    fn a_widget_needs_a_type() {
        let widgets =
            json!([{ "type": "a.card", "title": "Card" }, { "type": "a.list", "title": 7 }, { "title": "x" }]);
        let module = module(json!({ "id": "a", "dir": "/a", "manifest": { "frontend": { "widgets": widgets } } }));
        let seen: Vec<_> = module.widgets().map(|widget| (widget.kind, widget.title)).collect();
        assert_eq!(seen, [("a.card".to_owned(), Some("Card".to_owned())), ("a.list".to_owned(), None)]);
    }

    #[test]
    fn no_file_outside_the_package_is_read() {
        let root = std::env::temp_dir().join(format!("pm-modules-{}", uuid::Uuid::new_v4()));
        let assets = root.join("package/web/assets");
        fs::create_dir_all(assets.join("deep")).unwrap();
        for path in ["secret.txt", "package/private.txt", "package/web/index.js", "package/web/assets/mark.svg"] {
            fs::write(root.join(path), path).unwrap();
        }
        std::os::unix::fs::symlink(root.join("secret.txt"), assets.join("link.txt")).unwrap();
        let manifest = json!({ "frontend": { "entry": "web/index.js", "style": "../secret.txt" } });
        let module = module(json!({ "id": "a", "dir": root.join("package"), "manifest": manifest }));
        let asset = |rest: &str| module.read(&PageFile::Asset(rest.to_owned()));

        assert_eq!(module.read(&PageFile::Bundle).unwrap().1, "application/javascript");
        assert_eq!(asset("mark.svg").unwrap().1, "image/svg+xml");
        assert_eq!(module.read(&PageFile::Style), None);
        let outside = root.join("secret.txt");
        for rest in ["../../private.txt", "link.txt", "deep", "", "missing.svg", "a\0b", outside.to_str().unwrap()] {
            assert_eq!(asset(rest), None, "{rest:?}");
        }
        fs::remove_dir_all(root).unwrap();
    }
}

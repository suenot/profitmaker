//! What the settings say about modules.

use std::collections::HashMap;
use std::path::{PathBuf, absolute};
use std::time::Duration;

use crate::host::{Environment, HostSettings, Program, Role};
use crate::secret::Secret;

const DEFAULT_ADMIN_SERVICE: &str = "profitmaker";

#[derive(Clone, Debug)]
pub struct ModuleSettings {
    /// Holds `modules.json` and the packages.
    pub dir: PathBuf,
    /// Admins of this service manage the modules.
    pub admin_service: String,
    /// Whoever knows it manages the modules too.
    pub admin_token: Option<Secret>,
    /// Modules read from the folder of their author. No file here names them.
    pub has_dev_modules: bool,
    /// How long the process of the modules stays without work.
    pub idle: Duration,
    /// How to start that process.
    pub program: Program,
}

impl ModuleSettings {
    pub fn read(vars: &HashMap<String, String>, host: &HostSettings) -> Result<Self, String> {
        let text = |name: &str| vars.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let dir = match text("MODULES_DIR") {
            Some(given) => absolute(given).map_err(|error| format!("MODULES_DIR: {error}"))?,
            // Where the TypeScript server keeps them.
            None => host.package().join(".modules"),
        };
        let handed_over: Vec<&str> =
            text("PROFITMAKER_MODULES_ENV").into_iter().flat_map(|list| list.split(',')).map(str::trim).collect();
        let mut environment = Environment::without_secrets(vars, &handed_over);
        environment.set("MODULES_DIR", dir.to_str().ok_or("MODULES_DIR: not a readable path")?.to_owned());

        Ok(Self {
            dir,
            admin_service: text("MODULES_ADMIN_SERVICE").unwrap_or(DEFAULT_ADMIN_SERVICE).to_owned(),
            admin_token: text("MODULES_ADMIN_TOKEN").map(|token| Secret::from(token.to_owned())),
            has_dev_modules: text("PROFITMAKER_DEV_MODULES").is_some(),
            idle: host.idle,
            program: host.program(Role::Modules, environment),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    fn read(vars: &[(&str, &str)]) -> Result<ModuleSettings, String> {
        let vars = vars.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        ModuleSettings::read(&vars, &HostSettings::read(&vars)?)
    }

    #[test]
    fn the_folder_of_the_modules_is_the_one_of_the_typescript_server() {
        let settings = read(&[("PROFITMAKER_HOST_ENTRY", "/app/packages/server/src/host.ts")]).unwrap();
        assert_eq!(settings.dir, Path::new("/app/packages/server/.modules"));
        let settings = read(&[("MODULES_DIR", "/data/modules")]).unwrap();
        assert_eq!(settings.dir, Path::new("/data/modules"));
        let mut environment = settings.program.environment.iter();
        assert!(environment.any(|(name, value)| name == "MODULES_DIR" && value == "/data/modules"));
    }

    #[test]
    fn hands_over_only_the_secrets_that_are_named() {
        let vars = [("AUTH_INTERNAL_SECRET", "s1"), ("API_TOKEN", "s2"), ("LISTINGAPIS_API_KEY", "k")];
        let names = |vars: &[(&str, &str)]| {
            let environment = read(vars).unwrap().program.environment;
            environment.iter().map(|(name, _)| name.to_owned()).collect::<Vec<_>>()
        };
        assert_eq!(names(&vars), ["LISTINGAPIS_API_KEY", "MODULES_DIR"]);
        let named = [&vars[..], &[("PROFITMAKER_MODULES_ENV", "OTHER, AUTH_INTERNAL_SECRET")]].concat();
        assert!(names(&named).contains(&"AUTH_INTERNAL_SECRET".to_owned()));
        assert!(!names(&named).contains(&"API_TOKEN".to_owned()));
    }
}

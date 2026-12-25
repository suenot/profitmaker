//! What the settings say about every helper.

use std::collections::HashMap;
use std::path::{Path, PathBuf, absolute};
use std::time::Duration;

use super::{Environment, Program, Role};

const DEFAULT_ENTRY: &str = "packages/server/src/host.ts";
const DEFAULT_IDLE: Duration = Duration::from_secs(120);

#[derive(Clone, Debug)]
pub struct HostSettings {
    /// The program that Bun runs.
    entry: PathBuf,
    /// How long a helper stays without work.
    pub idle: Duration,
}

impl HostSettings {
    pub fn read(vars: &HashMap<String, String>) -> Result<Self, String> {
        let text = |name: &str| vars.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
        let entry = absolute(text("PROFITMAKER_HOST_ENTRY").unwrap_or(DEFAULT_ENTRY))
            .map_err(|error| format!("PROFITMAKER_HOST_ENTRY: {error}"))?;
        let idle = match text("PROFITMAKER_HOST_IDLE_SECONDS") {
            None => DEFAULT_IDLE,
            Some(raw) => match raw.parse() {
                Ok(seconds @ 1..) => Duration::from_secs(seconds),
                _ => return Err(format!("PROFITMAKER_HOST_IDLE_SECONDS: not a number of seconds: {raw}")),
            },
        };
        Ok(Self { entry, idle })
    }

    /// The package of the TypeScript server, which holds `src/host.ts`.
    pub fn package(&self) -> &Path {
        self.entry.ancestors().nth(2).unwrap_or(&self.entry)
    }

    pub fn program(&self, role: Role, environment: Environment) -> Program {
        // The environment is chosen by the server. Bun would add the .env file of the folder it starts in.
        let args = vec!["--no-env-file".into(), self.entry.clone().into(), role.argument().into()];
        Program { role, path: "bun".into(), args, environment }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(name: &str, value: &str) -> Result<HostSettings, String> {
        HostSettings::read(&HashMap::from([(name.to_owned(), value.to_owned())]))
    }

    #[test]
    fn the_idle_time_is_a_number_of_seconds() {
        assert_eq!(read("PROFITMAKER_HOST_IDLE_SECONDS", "5").unwrap().idle, Duration::from_secs(5));
        for raw in ["0", "-1", "2m"] {
            assert!(read("PROFITMAKER_HOST_IDLE_SECONDS", raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn a_program_is_told_its_role() {
        let settings = read("PROFITMAKER_HOST_ENTRY", "/app/packages/server/src/host.ts").unwrap();
        assert_eq!(settings.package(), Path::new("/app/packages/server"));
        let program = settings.program(Role::Exchanges, Environment::without_keys(&HashMap::new()));
        assert_eq!(program.args, ["--no-env-file", "/app/packages/server/src/host.ts", "exchanges"]);
    }
}

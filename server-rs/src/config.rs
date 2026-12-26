//! Settings from the environment. A bad value stops the start: nothing falls back in silence.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;

use crate::host::{Environment, HostSettings, Program, Role};
use crate::keys::KeySettings;
use crate::modules::ModuleSettings;
use crate::providers::KucoinPartners;
use crate::secret::Secret;
use crate::time::{DAY, now_us, parse_clock};

const DEFAULT_PORT: u16 = 3001;
const DEFAULT_AUTH_URL: &str = "https://auth.marketmaker.cc";
const DEFAULT_WITHOUT_SIGN_IN_DAYS: u16 = 90;
const MAX_WITHOUT_SIGN_IN_DAYS: u16 = 365;
const DEFAULT_DEMO_SEED: u32 = 42;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Cloud,
    Selfhost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DemoSettings {
    pub seed: u32,
    /// Set: the clock of the demo venue stands still.
    pub now_us: Option<i64>,
}

impl DemoSettings {
    pub fn now_us(self) -> i64 {
        self.now_us.unwrap_or_else(now_us)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Database {
    Memory,
    File(PathBuf),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SsoSettings {
    pub auth_url: String,
    pub required_service: Option<String>,
    /// Admins of this service manage the modules.
    pub modules_service: String,
    pub verify_issuer: bool,
    pub audience: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub mode: Mode,
    pub demo: Option<DemoSettings>,
    /// An access token without a user of its own.
    pub(crate) api_token: Option<Secret>,
    pub allowed_origins: Vec<String>,
    /// Anybody may make an account with an email.
    pub registration_open: bool,
    pub database: Database,
    pub sso: SsoSettings,
    pub(crate) keys: KeySettings,
    pub(crate) modules: ModuleSettings,
    /// The process that reaches the exchanges without a typed connector.
    pub(crate) exchange_host: (Program, Duration),
    /// The broker that KuCoin counts the orders for.
    pub(crate) kucoin_partners: KucoinPartners,
    /// How long a conditional order may work while its person is signed out. 0: not at all.
    pub without_sign_in_us: i64,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let vars =
            std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)));
        Self::read(&vars.collect())
    }

    fn read(vars: &HashMap<String, String>) -> Result<Self, String> {
        let text = |name: &str| vars.get(name).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let port = match text("PORT") {
            None => DEFAULT_PORT,
            Some(raw) => raw.parse().map_err(|_| format!("PORT: not a port number: {raw}"))?,
        };
        let host = HostSettings::read(vars)?;
        let modules = ModuleSettings::read(vars, &host)?;
        let allowed_origins: Vec<String> = text("ALLOWED_ORIGINS")
            .iter()
            .flat_map(|list| list.split(','))
            .map(|origin| origin.trim().to_owned())
            .filter(|origin| !origin.is_empty())
            .collect();
        Ok(Self {
            host: text("LISTEN_HOST").unwrap_or_else(|| "0.0.0.0".to_owned()),
            port,
            mode: mode(text("PROFITMAKER_MODE").as_deref())?,
            demo: demo(&text)?,
            api_token: text("API_TOKEN").map(Secret::from),
            allowed_origins: if allowed_origins.is_empty() { dev_origins(port) } else { allowed_origins },
            registration_open: matches!(
                text("ALLOW_REGISTRATION").map(|raw| raw.to_lowercase()).as_deref(),
                Some("1" | "true" | "yes" | "on")
            ),
            database: database(text("DATABASE_URL").as_deref())?,
            sso: SsoSettings {
                auth_url: text("AUTH_URL")
                    .unwrap_or_else(|| DEFAULT_AUTH_URL.to_owned())
                    .trim_end_matches('/')
                    .to_owned(),
                required_service: text("AUTH_REQUIRED_SERVICE"),
                modules_service: modules.admin_service.clone(),
                verify_issuer: text("AUTH_VERIFY_ISSUER").as_deref() == Some("1"),
                audience: text("AUTH_AUDIENCE"),
            },
            keys: KeySettings::read(vars)?,
            modules,
            exchange_host: (host.program(Role::Exchanges, Environment::without_keys(vars)), host.idle),
            kucoin_partners: KucoinPartners::read(&text)?,
            without_sign_in_us: without_sign_in(text("PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS").as_deref())?,
        })
    }
}

/// The page served by this server and the Vite dev server.
fn dev_origins(port: u16) -> Vec<String> {
    ["localhost", "127.0.0.1"].iter().flat_map(|host| [port, 5173].map(|p| format!("http://{host}:{p}"))).collect()
}

fn mode(raw: Option<&str>) -> Result<Mode, String> {
    match raw {
        None | Some("selfhost") => Ok(Mode::Selfhost),
        Some("cloud") => Ok(Mode::Cloud),
        Some("local") => Err("PROFITMAKER_MODE=local: this server does not serve local mode yet".to_owned()),
        Some(other) => Err(format!("PROFITMAKER_MODE: expected local, cloud or selfhost, got {other}")),
    }
}

fn without_sign_in(raw: Option<&str>) -> Result<i64, String> {
    let days = match raw {
        None => DEFAULT_WITHOUT_SIGN_IN_DAYS,
        Some(raw) => raw.parse().ok().filter(|days| *days <= MAX_WITHOUT_SIGN_IN_DAYS).ok_or_else(|| {
            format!("PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS: expected whole days from 0 to 365, got \"{raw}\"")
        })?,
    };
    Ok(i64::from(days) * DAY)
}

fn demo(text: &impl Fn(&str) -> Option<String>) -> Result<Option<DemoSettings>, String> {
    let on = match text("PROFITMAKER_DEMO").map(|raw| raw.to_lowercase()).as_deref() {
        Some("1" | "true" | "yes" | "on") => true,
        None | Some("0" | "false" | "no" | "off") => false,
        Some(raw) => return Err(format!("PROFITMAKER_DEMO: expected 1/true/yes/on or 0/false/no/off, got \"{raw}\"")),
    };
    if !on {
        return Ok(None);
    }
    let now_us = text("PROFITMAKER_DEMO_NOW")
        .map(|raw| parse_clock(&raw))
        .transpose()
        .map_err(|reason| format!("PROFITMAKER_DEMO_NOW: {reason}"))?;
    let seed = match text("PROFITMAKER_DEMO_SEED") {
        None => DEFAULT_DEMO_SEED,
        Some(raw) => {
            raw.parse().map_err(|_| format!("PROFITMAKER_DEMO_SEED: not an integer from 0 to 4294967295: {raw}"))?
        }
    };
    Ok(Some(DemoSettings { seed, now_us }))
}

fn database(url: Option<&str>) -> Result<Database, String> {
    let url = url.ok_or("DATABASE_URL is not set: use file:<path>")?;
    if url.starts_with("postgres://") || url.starts_with("postgresql://") {
        return Err("DATABASE_URL: this server keeps its data in SQLite: use file:<path>".to_owned());
    }
    let path = url
        .strip_prefix("file:")
        .or_else(|| url.strip_prefix("sqlite:"))
        .ok_or("DATABASE_URL must start with file: or sqlite:")?;
    match path.strip_prefix("//").unwrap_or(path) {
        "" => Err("DATABASE_URL names no file".to_owned()),
        ":memory:" => Ok(Database::Memory),
        path => Ok(Database::File(PathBuf::from(path))),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn read(vars: &[(&str, &str)]) -> Result<Config, String> {
        let vars = [("DATABASE_URL", "file::memory:")].iter().chain(vars);
        Config::read(&vars.map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect())
    }

    #[test]
    fn a_printed_config_holds_no_secret() {
        let master = "5f".repeat(32);
        let config = read(&[
            ("API_TOKEN", "token-in-clear"),
            ("KEYS_MASTER_KEY", &master),
            ("EXCHANGE__MAIN__EXCHANGE", "okx"),
            ("EXCHANGE__MAIN__API_KEY", "key-in-clear"),
            ("EXCHANGE__MAIN__SECRET", "secret-in-clear"),
            ("EXCHANGE__MAIN__OWNER", "ann@example.com"),
        ]);
        let printed = format!("{:?}", config.unwrap());
        assert!(printed.contains("ann@example.com"), "{printed}");
        assert!(!printed.contains("in-clear") && !printed.contains(&master), "{printed}");
    }

    #[test]
    fn defaults() {
        let config = read(&[]).unwrap();
        assert_eq!((config.port, config.mode, config.demo), (3001, Mode::Selfhost, None));
        assert_eq!(config.database, Database::Memory);
        assert!(config.allowed_origins.contains(&"http://localhost:5173".to_owned()));
        assert_eq!(config.sso.auth_url, DEFAULT_AUTH_URL);
    }

    #[test]
    fn a_blank_token_is_no_token() {
        assert_eq!(read(&[("API_TOKEN", "  ")]).unwrap().api_token, None);
    }

    #[test]
    fn registration_is_closed_unless_opened() {
        let open = |raw: &str| read(&[("ALLOW_REGISTRATION", raw)]).unwrap().registration_open;
        assert!(["1", "true", "Yes", " on "].into_iter().all(open));
        assert!(!["", "0", "no", "maybe"].into_iter().any(open));
    }

    #[test]
    fn days_that_an_order_works_without_a_sign_in() {
        let days = |raw: &str| {
            read(&[("PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS", raw)]).map(|config| config.without_sign_in_us / DAY)
        };
        assert_eq!([days(""), days("0"), days("365")], [Ok(90), Ok(0), Ok(365)]);
        for raw in ["366", "-1", "1.5", "a week"] {
            assert!(days(raw).unwrap_err().ends_with(&format!("got \"{raw}\"")), "{raw}");
        }
    }

    #[test]
    fn demo_settings() {
        let demo = |vars: &[(&str, &str)]| read(vars).map(|config| config.demo);
        assert_eq!(demo(&[("PROFITMAKER_DEMO", "on")]), Ok(Some(DemoSettings { seed: 42, now_us: None })));
        let fixed =
            [("PROFITMAKER_DEMO", "1"), ("PROFITMAKER_DEMO_NOW", "1700000000000000"), ("PROFITMAKER_DEMO_SEED", "7")];
        assert_eq!(demo(&fixed), Ok(Some(DemoSettings { seed: 7, now_us: Some(1_700_000_000_000_000) })));
        assert!(demo(&[("PROFITMAKER_DEMO", "maybe")]).unwrap_err().starts_with("PROFITMAKER_DEMO: expected"));
        let bad_seed = [("PROFITMAKER_DEMO", "1"), ("PROFITMAKER_DEMO_SEED", "-1")];
        assert!(demo(&bad_seed).unwrap_err().starts_with("PROFITMAKER_DEMO_SEED: not an integer"));
        let bad_clock = [("PROFITMAKER_DEMO", "1"), ("PROFITMAKER_DEMO_NOW", "noon")];
        assert!(demo(&bad_clock).unwrap_err().starts_with("PROFITMAKER_DEMO_NOW: "));
    }

    #[test]
    fn database_urls() {
        assert_eq!(database(Some("file:///data/pm.sqlite")), Ok(Database::File("/data/pm.sqlite".into())));
        assert_eq!(database(Some("sqlite:data/pm.sqlite")), Ok(Database::File("data/pm.sqlite".into())));
        for bad in [None, Some("postgres://db/pm"), Some("mysql://db"), Some("file:")] {
            assert!(database(bad).is_err(), "{bad:?}");
        }
    }
}

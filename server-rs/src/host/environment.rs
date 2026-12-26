use std::collections::{BTreeMap, HashMap};
use std::fmt;

/// Secrets of the server and the files that hold them. The code of modules runs in the helper process.
const WITHHELD: [&str; 14] = [
    "API_TOKEN",
    "AUTH_INTERNAL_SECRET",
    "DATABASE_URL",
    "EXCHANGE_ACCOUNTS_FILE",
    "EXCHANGE_ACCOUNTS_OWNER",
    "EXCHANGE_KEYS_SECRET",
    "KEYBOOK_BIN",
    "KEYBOOK_FOLDER",
    "KEYS_MASTER_KEY",
    "KEYS_MASTER_KEY_PREVIOUS",
    "MODULES_ADMIN_TOKEN",
    "NEWS_WAREHOUSE_TOKEN",
    "PROFITMAKER_REMOTE_PROVIDERS",
    "USER_SECRETS_KEY",
];

const WITHHELD_PREFIXES: [&str; 2] = ["EXCHANGE__", "KUCOIN_BROKER_"];

/// The environment of a helper process. It is never printed: modules keep keys of their own in it.
#[derive(Clone, Default)]
pub struct Environment(BTreeMap<String, String>);

impl Environment {
    /// All of the server's environment but its own secrets, except those `handed_over` on purpose.
    pub fn without_secrets(vars: &HashMap<String, String>, handed_over: &[&str]) -> Self {
        let withheld = |name: &str| {
            let secret = WITHHELD.contains(&name) || WITHHELD_PREFIXES.iter().any(|prefix| name.starts_with(prefix));
            secret && !handed_over.contains(&name)
        };
        Self(
            vars.iter()
                .filter(|(name, _)| !withheld(name))
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect(),
        )
    }

    /// The server's environment without anything that is named like a secret, whoever it belongs to.
    pub fn without_keys(vars: &HashMap<String, String>) -> Self {
        let Self(mut kept) = Self::without_secrets(vars, &[]);
        kept.retain(|name, _| !["_KEY", "_SECRET", "_TOKEN", "_PASSWORD"].iter().any(|end| name.ends_with(end)));
        Self(kept)
    }

    pub fn set(&mut self, name: &str, value: String) {
        self.0.insert(name.to_owned(), value);
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &String)> {
        self.0.iter()
    }
}

impl fmt::Debug for Environment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Environment({} variables)", self.0.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn environment(names: &[&str], handed_over: &[&str]) -> Vec<String> {
        let vars = names.iter().map(|name| ((*name).to_owned(), "value-in-clear".to_owned())).collect();
        let environment = Environment::without_secrets(&vars, handed_over);
        assert!(!format!("{environment:?}").contains("in-clear"));
        environment.0.into_keys().collect()
    }

    #[test]
    fn secrets_stay_in_the_server_unless_they_are_handed_over() {
        let names = ["AUTH_INTERNAL_SECRET", "API_TOKEN", "EXCHANGE__MAIN__SECRET", "LISTINGAPIS_API_KEY", "PATH"];
        assert_eq!(environment(&names, &[]), ["LISTINGAPIS_API_KEY", "PATH"]);
        let vars = names.iter().map(|name| ((*name).to_owned(), String::new())).collect();
        assert_eq!(Environment::without_keys(&vars).0.into_keys().collect::<Vec<_>>(), ["PATH"]);
        let handed_over = environment(&names, &["AUTH_INTERNAL_SECRET"]);
        assert_eq!(handed_over, ["AUTH_INTERNAL_SECRET", "LISTINGAPIS_API_KEY", "PATH"]);
    }

    /// A new secret of the server lands in the documentation, and so in this test.
    #[test]
    fn every_documented_secret_is_withheld() {
        let documented = include_str!("../../../docs/configuration.md");
        let variable = regex_lite::Regex::new(r"\b[A-Z][A-Z0-9_]*_(?:TOKEN|SECRET|KEY|KEY_PREVIOUS)\b").unwrap();
        // They belong to the pages and to the command line, or name a header.
        let not_of_the_server = |name: &str| name.starts_with("VITE_") || name == "PROFITMAKER_TOKEN";
        let secrets: Vec<&str> = variable
            .find_iter(documented)
            .map(|found| found.as_str())
            .filter(|name| !not_of_the_server(name))
            .collect();
        assert!(secrets.contains(&"KEYS_MASTER_KEY") && secrets.contains(&"AUTH_INTERNAL_SECRET"), "{secrets:?}");
        assert_eq!(environment(&secrets, &[]), Vec::<String>::new());
    }
}

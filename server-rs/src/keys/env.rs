//! Accounts in the settings of the server: a file, or environment variables. Nobody edits them here.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use async_trait::async_trait;
use serde_json::{Map, Value};

use super::shape::{self, ExchangeKeys};
use super::{Account, KeySource, Kind, Owner, only_of, only_reads};
use crate::contract::{AccessLevel, ApiError, ErrorCode};
use crate::db::{Db, users};

const FILE: &str = "EXCHANGE_ACCOUNTS_FILE";
const OWNER: &str = "EXCHANGE_ACCOUNTS_OWNER";
const VARIABLE: &str = "EXCHANGE__";
const FIELDS: [&str; 8] = ["exchange", "label", "owner", "api_key", "secret", "password", "sub_account", "read_only"];
const ID_CHARS: usize = 64;

/// One account as somebody wrote it, and how to name it in an error.
type Entry = (String, Map<String, Value>);

/// An account from the settings, before its owner is looked up.
#[derive(Clone, Debug)]
pub struct EnvAccount {
    id: String,
    /// An email.
    owner: Option<String>,
    exchange: String,
    label: Option<String>,
    read_only: bool,
    keys: ExchangeKeys,
}

pub fn read(vars: &HashMap<String, String>) -> Result<Vec<EnvAccount>, String> {
    let text = |name: &str| vars.get(name).map(|value| value.trim()).filter(|value| !value.is_empty());
    let mut entries = text(FILE).map(|path| from_file(Path::new(path))).transpose()?.unwrap_or_default();
    entries.extend(from_variables(vars)?);
    let mut ids = HashSet::new();
    let accounts = entries.iter().map(|(name, entry)| {
        let account = account(name, entry, text(OWNER))?;
        if !ids.insert(account.id.clone()) {
            return Err(format!(
                "two exchange accounts of this server are called \"{}\": give each its own label",
                account.id
            ));
        }
        Ok(account)
    });
    accounts.collect()
}

fn from_file(path: &Path) -> Result<Vec<Entry>, String> {
    let name = format!("{FILE} {}", path.display());
    let unreadable = |error: std::io::Error| format!("{name} cannot be read ({error})");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(path).map_err(unreadable)?.permissions().mode() & 0o077 != 0 {
            return Err(format!("{name} can be read by other users of this computer: chmod 600 it"));
        }
    }
    // The reason of the parser is left out: it can quote the file.
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).map_err(unreadable)?)
        .map_err(|_| format!("{name} is not valid JSON"))?;
    let Some(accounts) = file.get("accounts").and_then(Value::as_array) else {
        return Err(format!("{name} must be {{\"accounts\": [...]}}"));
    };
    let entries = accounts.iter().enumerate().map(|(index, entry)| {
        let name = format!("{name}, account {}", index + 1);
        let entry = entry.as_object().ok_or_else(|| format!("{name} must be an object"))?;
        if entry.keys().any(|field| !FIELDS.contains(&field.as_str())) {
            let known = FIELDS.join(", ");
            return Err(format!("{name} has a field this server does not know; it takes {known}"));
        }
        Ok((name, entry.clone()))
    });
    entries.collect()
}

/// `EXCHANGE__<LABEL>__<FIELD>`
fn from_variables(vars: &HashMap<String, String>) -> Result<Vec<Entry>, String> {
    let mut entries: BTreeMap<&str, Map<String, Value>> = BTreeMap::new();
    let names: BTreeMap<_, _> = vars.iter().filter(|(name, _)| name.starts_with(VARIABLE)).collect();
    for (name, value) in names {
        let (label, field) = setting(name).ok_or_else(|| {
            format!(
                "{name} is not a setting this server knows: use EXCHANGE__<LABEL>__API_KEY, __SECRET, __EXCHANGE, \
                 __PASSWORD, __SUB_ACCOUNT, __OWNER or __READ_ONLY"
            )
        })?;
        let value = match (field.as_str(), value.trim().to_lowercase().as_str()) {
            ("read_only", "true") => Value::Bool(true),
            ("read_only", "false") => Value::Bool(false),
            ("read_only", _) => return Err(format!("{name} must be true or false")),
            _ => Value::String(value.clone()),
        };
        let entry = entries.entry(label).or_default();
        entry.insert("label".to_owned(), label.to_lowercase().replace('_', " ").into());
        entry.insert(field, value);
    }
    Ok(entries.into_iter().map(|(label, entry)| (format!("{VARIABLE}{label}"), entry)).collect())
}

/// The label and the field of a variable.
fn setting(name: &str) -> Option<(&str, String)> {
    let (label, field) = name.strip_prefix(VARIABLE)?.rsplit_once("__")?;
    let is_word =
        |word: &str| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
    let known = ["API_KEY", "SECRET", "PASSWORD", "SUB_ACCOUNT", "EXCHANGE", "OWNER", "READ_ONLY"].contains(&field);
    (known && label.split('_').all(is_word)).then(|| (label, field.to_lowercase()))
}

fn account(name: &str, entry: &Map<String, Value>, default_owner: Option<&str>) -> Result<EnvAccount, String> {
    let text = |field: &str| match entry.get(field) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(text)) => Ok(text.trim()),
        Some(_) => Err(format!("{name}: {field} must be text")),
    };
    let (exchange, label, owner) = (text("exchange")?, text("label")?, text("owner")?);
    let (api_key, secret, password) = (text("api_key")?, text("secret")?, text("password")?);
    let id = slug(label);
    if id.is_empty() {
        return Err(format!("{name}: label is missing (letters and digits, for example \"binance main\")"));
    }
    let read_only = match entry.get("read_only") {
        None | Some(Value::Null) => true,
        Some(Value::Bool(read_only)) => *read_only,
        Some(_) => return Err(format!("{name}: read_only must be true or false")),
    };
    if exchange.is_empty() {
        return Err(format!("{name}: exchange is missing"));
    }
    let keys = ExchangeKeys::new(api_key.into(), secret.into(), Some(password.into()))
        .map_err(|_| format!("{name}: api_key and secret are both needed"))?
        .with_sub_account(Some(text("sub_account")?.into()));
    let exchange = shape::exchange_id(exchange)
        .ok_or_else(|| format!("{name}: exchange is not an exchange id, for example binance"))?;
    let owner = [Some(owner), default_owner].into_iter().flatten().find(|owner| !owner.is_empty());
    Ok(EnvAccount { id, owner: owner.map(str::to_lowercase), exchange, label: shape::label(label), read_only, keys })
}

/// A label as a part of an id: `Binance main` is `binance-main`.
fn slug(label: &str) -> String {
    let words = label.to_lowercase();
    let words = words.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join("-").chars().take(ID_CHARS).collect()
}

pub struct EnvSource {
    accounts: Vec<Bound>,
}

struct Bound {
    /// A local id.
    owner: String,
    shown: Account,
    keys: ExchangeKeys,
}

impl EnvSource {
    /// Finds the owners by their emails, once: who takes over an email later gets no keys with it.
    pub async fn bind(accounts: &[EnvAccount], db: &Db) -> Result<Self, String> {
        let mut bound = Vec::with_capacity(accounts.len());
        for account in accounts {
            let id = &account.id;
            let Some(email) = account.owner.clone() else {
                return Err(format!(
                    "exchange account \"{id}\" needs an owner: set {OWNER} to the email of an account on this server"
                ));
            };
            let owner = db.run(move |db| users::by_email(db, &email)).await;
            let owner = owner.map_err(|_| "cannot look up the owners of the exchange accounts".to_owned())?;
            let Some((owner, _)) = owner else {
                return Err(format!(
                    "exchange account \"{id}\": nobody on this server has the email of its owner; register that \
                     account first"
                ));
            };
            let shown = Account {
                id: format!("{}:{id}", Kind::Env.id()),
                exchange: account.exchange.clone(),
                label: account.label.clone(),
                read_only: account.read_only,
                access_level: None,
                shared: false,
                source: Some(Kind::Env.id()),
                key_suffix: None,
                has_read_key: None,
                has_sub_account: None,
                created_ts_us: None,
            };
            bound.push(Bound { owner: owner.id, shown, keys: account.keys.clone() });
        }
        Ok(Self { accounts: bound })
    }

    fn of<'a>(&'a self, owner: &'a Owner) -> impl Iterator<Item = &'a Bound> {
        self.accounts.iter().filter(|account| account.owner == owner.id)
    }
}

#[async_trait]
impl KeySource for EnvSource {
    fn kind(&self) -> Kind {
        Kind::Env
    }

    fn accepts(&self, owner: &Owner) -> bool {
        self.of(owner).next().is_some()
    }

    async fn list(&self, owner: &Owner) -> Result<Vec<Account>, ApiError> {
        Ok(self.of(owner).map(|account| account.shown.clone()).collect())
    }

    async fn resolve(
        &self,
        owner: &Owner,
        id: &str,
        want: AccessLevel,
        exchange: &str,
    ) -> Result<ExchangeKeys, ApiError> {
        let account = self.of(owner).find(|account| Kind::of_account(&account.shown.id).1 == id);
        let missing = || ApiError::with(ErrorCode::NotFound, "no such account in this server's settings");
        let account = account.ok_or_else(missing)?;
        only_of(&account.shown.exchange, exchange)?;
        if want == AccessLevel::Trade && account.shown.read_only {
            return Err(only_reads());
        }
        Ok(account.keys.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Database;

    fn vars(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
    }

    fn file(name: &str, text: &str, mode: u32) -> String {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::temp_dir().join(format!("profitmaker-{}-{name}.json", std::process::id()));
        std::fs::write(&path, text).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        path.to_str().unwrap().to_owned()
    }

    #[test]
    fn variables_make_accounts() {
        let accounts = read(&vars(&[
            ("EXCHANGE__BINANCE_MAIN__EXCHANGE", "Binance"),
            ("EXCHANGE__BINANCE_MAIN__API_KEY", "key"),
            ("EXCHANGE__BINANCE_MAIN__SECRET", "secret"),
            ("EXCHANGE__BINANCE_MAIN__READ_ONLY", " False "),
            ("EXCHANGE__OKX2__EXCHANGE", "okx"),
            ("EXCHANGE__OKX2__API_KEY", "key"),
            ("EXCHANGE__OKX2__SECRET", "secret"),
            ("EXCHANGE__OKX2__OWNER", "Bob@Example.test"),
            ("EXCHANGE__OKX2__SUB_ACCOUNT", " desk "),
            ("EXCHANGE_ACCOUNTS_OWNER", "Alice@example.test"),
        ]))
        .unwrap();
        let [first, second] = &accounts[..] else { panic!("two accounts") };
        assert_eq!((first.id.as_str(), first.exchange.as_str()), ("binance-main", "binance"));
        assert_eq!(first.label.as_deref(), Some("binance main"));
        assert_eq!(first.owner.as_deref(), Some("alice@example.test"));
        assert!(!first.read_only);
        assert_eq!((second.id.as_str(), second.read_only), ("okx2", true));
        assert_eq!(second.owner.as_deref(), Some("bob@example.test"));
        assert_eq!((&first.keys.sub_account, &second.keys.sub_account), (&None, &Some("desk".into())));
    }

    #[test]
    fn a_wrong_variable_stops_the_start() {
        for (name, value, error) in [
            ("EXCHANGE__A__TOKEN", "x", "EXCHANGE__A__TOKEN is not a setting this server knows"),
            ("EXCHANGE__A__B__SECRET", "x", "EXCHANGE__A__B__SECRET is not a setting this server knows"),
            ("EXCHANGE__a__SECRET", "x", "EXCHANGE__a__SECRET is not a setting this server knows"),
            ("EXCHANGE__A__READ_ONLY", "yes", "EXCHANGE__A__READ_ONLY must be true or false"),
            ("EXCHANGE__A__SECRET", "hidden", "EXCHANGE__A: exchange is missing"),
            ("EXCHANGE__A__EXCHANGE", "okx", "EXCHANGE__A: api_key and secret are both needed"),
        ] {
            let said = read(&vars(&[(name, value)])).unwrap_err();
            assert!(said.starts_with(error) && !said.contains("hidden"), "{said}");
        }
    }

    #[test]
    fn a_file_makes_accounts() {
        let entry =
            r#"{"label":"Main one","exchange":"okx","api_key":"k","secret":"s","password":null,"sub_account":"desk"}"#;
        let path = file("good", &format!(r#"{{"accounts":[{entry}]}}"#), 0o600);
        let accounts = read(&vars(&[(FILE, &path)])).unwrap();
        assert_eq!((accounts[0].id.as_str(), accounts[0].label.as_deref()), ("main-one", Some("Main one")));
        assert!(accounts[0].read_only && accounts[0].owner.is_none());
        assert_eq!(accounts[0].keys.sub_account, Some("desk".into()));
        let twice = file("twice", &format!(r#"{{"accounts":[{entry},{entry}]}}"#), 0o600);
        assert!(read(&vars(&[(FILE, &twice)])).unwrap_err().contains("are called \"main-one\""));
        for (name, text, mode, error) in [
            ("open", "{}", 0o644, "can be read by other users of this computer: chmod 600 it"),
            ("broken", "{\"hidden", 0o600, "is not valid JSON"),
            ("list", "[]", 0o600, "must be {\"accounts\": [...]}"),
            ("text", r#"{"accounts":["hidden"]}"#, 0o600, ", account 1 must be an object"),
            ("field", r#"{"accounts":[{"apikey":"hidden"}]}"#, 0o600, "; it takes exchange, label, owner, api_key"),
            ("number", r#"{"accounts":[{"label":7}]}"#, 0o600, ", account 1: label must be text"),
            ("label", r#"{"accounts":[{"label":"--"}]}"#, 0o600, ", account 1: label is missing"),
            ("flag", r#"{"accounts":[{"label":"a","read_only":"no"}]}"#, 0o600, ": read_only must be true or false"),
        ] {
            let said = read(&vars(&[(FILE, &file(name, text, mode))])).unwrap_err();
            assert!(said.contains(error) && !said.contains("hidden"), "{said}");
        }
        assert!(read(&vars(&[(FILE, "/nowhere/accounts.json")])).unwrap_err().contains("cannot be read ("));
    }

    #[tokio::test]
    async fn an_account_belongs_to_the_person_with_the_email() {
        let db = Db::open(&Database::Memory).unwrap();
        let person = db
            .run(|db| users::register(db, "alice@example.test", None, "hash", "token"))
            .await
            .unwrap()
            .expect("a new person");
        let account = |owner: Option<&str>| EnvAccount {
            id: "main".to_owned(),
            owner: owner.map(str::to_owned),
            exchange: "okx".to_owned(),
            label: None,
            read_only: true,
            keys: ExchangeKeys::new("the-key".into(), "the-secret".into(), None).unwrap(),
        };
        let source = EnvSource::bind(&[account(Some("alice@example.test"))], &db).await.unwrap();
        let owner = |id: &str| Owner { id: id.to_owned(), sso: None };
        assert!(source.accepts(&owner(&person.id)) && !source.accepts(&owner("somebody")));
        assert_eq!(source.list(&owner(&person.id)).await.unwrap()[0].id, "env:main");
        let code = async |id: &str, account: &str, want| {
            let keys = source.resolve(&owner(id), account, want, "okx").await;
            keys.map(|keys| keys.api_key).map_err(|error| error.code)
        };
        assert_eq!(code(&person.id, "main", AccessLevel::Read).await, Ok("the-key".into()));
        assert_eq!(code(&person.id, "main", AccessLevel::Trade).await, Err(ErrorCode::Forbidden));
        assert_eq!(code("somebody", "main", AccessLevel::Read).await, Err(ErrorCode::NotFound));
        assert_eq!(code(&person.id, "other", AccessLevel::Read).await, Err(ErrorCode::NotFound));
        let elsewhere = source.resolve(&owner(&person.id), "main", AccessLevel::Read, "bybit").await.unwrap_err();
        let said = (elsewhere.code, elsewhere.message.as_str());
        assert_eq!(said, (ErrorCode::BadRequest, "this account is of okx"));
        assert!(EnvSource::bind(&[account(None)], &db).await.is_err());
        let error = EnvSource::bind(&[account(Some("carol@example.test"))], &db).await.err().unwrap();
        assert!(error.contains("nobody on this server") && !error.contains("carol"));
    }
}

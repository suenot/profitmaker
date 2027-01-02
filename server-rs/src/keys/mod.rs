//! Exchange accounts and the places that keep their keys.

mod audit;
mod auth;
mod database;
mod env;
mod held;
mod sealed;
mod service;
mod shape;

use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;

pub use database::rotate;
pub use held::{HeldSignIns, Hold};
pub use sealed::MasterKeys;
#[cfg(test)]
pub use sealed::tests as master_key;
pub use shape::ExchangeKeys;

use audit::Audit;

use crate::contract::{AccessLevel, Account, ApiError, ErrorCode, Grant, KeySourceInfo, TsUs};
use crate::db::Db;
use crate::exchange_ids::same_exchange;
use crate::secret::Secret;

/// Whose accounts are meant.
#[derive(Clone, Debug)]
pub struct Owner {
    /// The local id of the person.
    pub id: String,
    /// `None`: the person signed in to this server alone.
    pub sso: Option<SsoSignIn>,
}

/// What the key of a person without an SSO sign-in starts with.
const LOCAL: &str = "local:";

impl Owner {
    /// The name of the person in stored rows and in the log.
    pub fn key(&self) -> String {
        match &self.sso {
            Some(sso) => sso.user_id.clone(),
            None => format!("{LOCAL}{}", self.id),
        }
    }

    /// The id at auth.marketmaker.cc in such a name.
    pub fn sso_id(key: &str) -> Option<&str> {
        (!key.starts_with(LOCAL)).then_some(key)
    }
}

/// A person of auth.marketmaker.cc, and what shows that they agree.
#[derive(Clone, Debug)]
pub struct SsoSignIn {
    /// The id of the person there.
    pub user_id: String,
    /// `None`: this server needs none for the account.
    pub proof: Option<Proof>,
    /// A role of the person covers the modules of this server.
    pub manages_modules: bool,
}

/// What lets the server use the accounts of a person.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Proof {
    Token(Secret),
    /// A standing permission for one account, by its id. It outlives the sign-in.
    Permit(String),
}

impl SsoSignIn {
    pub fn new(user_id: impl Into<String>, token: Secret) -> Self {
        Self { user_id: user_id.into(), proof: Some(Proof::Token(token)), manages_modules: false }
    }

    fn token(&self) -> Result<&Secret, ApiError> {
        match &self.proof {
            Some(Proof::Token(token)) => Ok(token),
            Some(Proof::Permit(_)) | None => Err(ApiError::with(ErrorCode::Unauthorized, auth::SIGN_IN_AGAIN)),
        }
    }
}

/// A standing permission to trade with one account while its person is signed out.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Permit {
    pub id: String,
    pub until_us: TsUs,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Auth,
    Keychain,
    Keybook,
    Env,
    Database,
}

impl Kind {
    /// In the order in which people see them.
    const ALL: [Self; 5] = [Self::Auth, Self::Keychain, Self::Keybook, Self::Env, Self::Database];

    const fn id(self) -> &'static str {
        match self {
            Self::Auth => "auth",
            Self::Keychain => "keychain",
            Self::Keybook => "keybook",
            Self::Env => "env",
            Self::Database => "db",
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Auth => "MarketMaker account",
            Self::Keychain => "The keychain of a computer",
            Self::Keybook => "KeyBook",
            Self::Env => "This server's settings",
            Self::Database => "This server's database",
        }
    }

    /// What a server lacks that cannot offer this source.
    const fn needs(self) -> &'static str {
        match self {
            Self::Auth => "",
            Self::Keychain => "needs a local install (PROFITMAKER_MODE=local) on a system with a keychain",
            Self::Keybook => "needs a local install (PROFITMAKER_MODE=local)",
            Self::Env => "needs accounts in EXCHANGE_ACCOUNTS_FILE or EXCHANGE__<LABEL>__* variables",
            Self::Database => "needs KEYS_MASTER_KEY (openssl rand -hex 32)",
        }
    }

    fn by_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.id() == id)
    }

    /// The source of an account, and its id there. An id without a known source belongs to auth.
    fn of_account(account_id: &str) -> (Self, &str) {
        account_id
            .split_once(':')
            .and_then(|(source, id)| Some((Self::by_id(source)?, id)))
            .unwrap_or((Self::Auth, account_id))
    }
}

/// The key sources in the settings of the server.
#[derive(Clone, Debug)]
pub struct KeySettings {
    kinds: Vec<Kind>,
    pub master: Option<MasterKeys>,
    env_accounts: Vec<env::EnvAccount>,
    service: service::ServiceSettings,
}

impl KeySettings {
    pub fn read(vars: &HashMap<String, String>) -> Result<Self, String> {
        let master = MasterKeys::read(vars)?;
        let mut named = Vec::new();
        let list = vars.get("KEY_SOURCES").map(|list| list.to_lowercase()).unwrap_or_default();
        for id in list.split(|c: char| c == ',' || c.is_whitespace()).filter(|id| !id.is_empty()) {
            let kind = Kind::by_id(id).ok_or_else(|| {
                let known = Kind::ALL.map(Kind::id).join(", ");
                format!("KEY_SOURCES: there is no key source \"{id}\"; this server knows {known}")
            })?;
            if !named.contains(&kind) {
                named.push(kind);
            }
        }
        // Accounts in the settings that nobody asked for may stay as wrong as they are.
        let env_accounts = if named.is_empty() || named.contains(&Kind::Env) { env::read(vars)? } else { Vec::new() };
        let is_here = |kind: &Kind| match kind {
            Kind::Auth => true,
            // Both belong to a person at their own computer.
            Kind::Keychain | Kind::Keybook => false,
            Kind::Env => !env_accounts.is_empty(),
            Kind::Database => master.is_some(),
        };
        if let Some(kind) = named.iter().find(|kind| !is_here(kind)) {
            return Err(format!("KEY_SOURCES: {} {}", kind.id(), kind.needs()));
        }
        let kinds = if named.is_empty() { Kind::ALL.into_iter().filter(is_here).collect() } else { named };
        Ok(Self { kinds, master, env_accounts, service: service::ServiceSettings::read(vars) })
    }
}

/// An account to add.
pub struct NewAccount {
    pub exchange: String,
    pub label: Option<String>,
    pub keys: ExchangeKeys,
    pub read_only: bool,
}

/// Changes of an account. `None` leaves a field as it is.
#[derive(Default)]
pub struct Edit {
    /// An empty one takes the name away.
    pub label: Option<String>,
    /// The API key and its secret.
    pub keys: Option<(Secret, Secret)>,
    /// An empty one takes the password away.
    pub password: Option<Secret>,
    /// An empty one takes the sub-account away.
    pub sub_account: Option<Secret>,
    pub read_only: Option<bool>,
    /// The key pair for people who may only read; `Some(None)` takes it away.
    pub read_key: Option<Option<ExchangeKeys>>,
}

impl Edit {
    fn is_empty(&self) -> bool {
        self.label.is_none()
            && self.keys.is_none()
            && self.password.is_none()
            && self.sub_account.is_none()
            && self.read_only.is_none()
            && self.read_key.is_none()
    }
}

/// A place that keeps exchange keys. Account ids inside a source come without its prefix.
#[async_trait]
trait KeySource: Send + Sync {
    fn kind(&self) -> Kind;

    /// This person can have accounts here.
    fn accepts(&self, owner: &Owner) -> bool;

    async fn list(&self, owner: &Owner) -> Result<Vec<Account>, ApiError>;

    /// The keys of an account, for reading or for trading at this exchange.
    async fn resolve(
        &self,
        owner: &Owner,
        id: &str,
        want: AccessLevel,
        exchange: &str,
    ) -> Result<ExchangeKeys, ApiError>;

    /// Drops what is remembered of the keys of an account.
    fn forget(&self, _id: &str) {}

    /// Drops remembered keys whose time is over.
    fn sweep(&self) {}

    fn editor(&self) -> Option<&dyn Editor> {
        None
    }

    fn sharing(&self) -> Option<&dyn Sharing> {
        None
    }

    /// `Some`: the keys come only with a sign-in or a standing permission.
    fn standing(&self) -> Option<&dyn Standing> {
        None
    }
}

/// A source whose accounts are added and changed here.
#[async_trait]
trait Editor: Send + Sync {
    async fn create(&self, owner: &Owner, account: NewAccount) -> Result<Account, ApiError>;

    async fn update(&self, owner: &Owner, id: &str, edit: Edit) -> Result<Account, ApiError>;

    async fn remove(&self, owner: &Owner, id: &str) -> Result<(), ApiError>;
}

/// A source whose accounts other people can be let into.
#[async_trait]
trait Sharing: Send + Sync {
    async fn grants(&self, owner: &Owner, id: &str) -> Result<Vec<Grant>, ApiError>;

    async fn share(&self, owner: &Owner, id: &str, email: &str, access: AccessLevel) -> Result<Grant, ApiError>;

    async fn revoke(&self, owner: &Owner, id: &str, grant_id: &str) -> Result<(), ApiError>;
}

/// A source that can let the server trade with an account while its person is signed out.
#[async_trait]
trait Standing: Send + Sync {
    async fn permit(&self, sso: &SsoSignIn, id: &str, for_us: TsUs) -> Result<Permit, ApiError>;

    async fn end(&self, permit: &str) -> Result<(), ApiError>;
}

/// The key sources of this server.
pub struct Keys {
    sources: Vec<Box<dyn KeySource>>,
    audit: Audit,
    /// The sign-ins that conditional orders need.
    pub held: Arc<HeldSignIns>,
}

impl Keys {
    pub async fn open(settings: &KeySettings, auth_url: &str, db: &Db) -> Result<Self, String> {
        let mut sources: Vec<Box<dyn KeySource>> = Vec::new();
        for kind in &settings.kinds {
            match kind {
                Kind::Auth => sources.push(Box::new(auth::AuthSource::new(auth_url, &settings.service)?)),
                Kind::Env => sources.push(Box::new(env::EnvSource::bind(&settings.env_accounts, db).await?)),
                Kind::Database => {
                    let master = settings.master.clone();
                    sources.extend(master.map(|master| {
                        Box::new(database::DatabaseSource::new(db.clone(), master)) as Box<dyn KeySource>
                    }));
                }
                Kind::Keychain | Kind::Keybook => {}
            }
        }
        Ok(Self { sources, audit: Audit::default(), held: Arc::default() })
    }

    /// The sources this person has.
    pub fn sources(&self, owner: &Owner) -> Vec<KeySourceInfo> {
        self.accepting(owner)
            .map(|source| KeySourceInfo {
                id: source.kind().id(),
                label: source.kind().label(),
                writable: source.editor().is_some(),
                shareable: source.sharing().is_some(),
            })
            .collect()
    }

    pub async fn accounts(&self, owner: &Owner) -> Result<Vec<Account>, ApiError> {
        let mut accounts = Vec::new();
        for source in self.accepting(owner) {
            accounts.extend(source.list(owner).await?);
        }
        Ok(accounts)
    }

    /// The keys of an account for a request to this exchange, and the id of the account in its shortest form.
    /// An account of another exchange is refused.
    pub async fn resolve(
        &self,
        owner: &Owner,
        account_id: &str,
        want: AccessLevel,
        exchange: &str,
    ) -> Result<(String, ExchangeKeys), ApiError> {
        let (kind, id) = Kind::of_account(account_id);
        let account_id = if kind == Kind::Auth { id.to_owned() } else { format!("{}:{id}", kind.id()) };
        let keys = match self.source(kind, owner) {
            Some(source) => source.resolve(owner, id, want, exchange).await,
            None => {
                let reason = format!("this sign-in cannot use exchange accounts kept in: {}", kind.label());
                Err(ApiError::with(ErrorCode::Forbidden, reason))
            }
        };
        self.audit.used(owner, kind, &account_id, want, keys.as_ref().err().map(|error| error.code));
        if let Some(SsoSignIn { user_id, proof: Some(Proof::Token(token)), .. }) = &owner.sso
            && keys.as_ref().is_err_and(|error| error.code == ErrorCode::Unauthorized)
        {
            self.held.refused(user_id, token);
        }
        Ok((account_id, keys?))
    }

    /// Some accounts here give their keys only with the sign-in of their person.
    pub fn need_sign_in(&self) -> bool {
        self.sources.iter().any(|source| source.standing().is_some())
    }

    /// The keys of this account come only with the sign-in of its person.
    pub fn needs_sign_in(&self, account_id: &str) -> bool {
        self.standing(account_id).is_some()
    }

    /// Asks for a permission to trade with an account while its person is signed out.
    pub async fn permit(&self, owner: &Owner, account_id: &str, for_us: TsUs) -> Result<Permit, ApiError> {
        let (Some((standing, id)), Some(sso)) = (self.standing(account_id), &owner.sso) else {
            return Err(refused("this server needs no sign-in for the keys of this account".to_owned()));
        };
        let permit = standing.permit(sso, id, for_us).await;
        self.audit.permitted(owner, Kind::Auth, id, permit.as_ref().err().map(|error| error.code));
        permit
    }

    /// Gives a permission back. One that is over already is no error.
    pub async fn end_permit(&self, account_id: &str, permit: &str) -> Result<(), ApiError> {
        match self.standing(account_id) {
            Some((standing, _)) => standing.end(permit).await,
            None => Ok(()),
        }
    }

    fn standing<'a>(&self, account_id: &'a str) -> Option<(&dyn Standing, &'a str)> {
        let (kind, id) = Kind::of_account(account_id);
        let source = self.sources.iter().find(|source| source.kind() == kind)?;
        Some((source.standing()?, id))
    }

    /// The keys of this account are asked for anew next time.
    pub fn forget(&self, account_id: &str) {
        let (kind, id) = Kind::of_account(account_id);
        self.sources.iter().filter(|source| source.kind() == kind).for_each(|source| source.forget(id));
    }

    /// Drops remembered keys whose time is over.
    pub fn sweep(&self) {
        self.sources.iter().for_each(|source| source.sweep());
    }

    pub async fn create(&self, owner: &Owner, source_id: &str, account: NewAccount) -> Result<Account, ApiError> {
        let source = Kind::by_id(source_id).and_then(|kind| self.source(kind, owner));
        let Some(editor) = source.and_then(|source| source.editor()) else {
            return Err(refused(format!("accounts cannot be added to {source_id} here")));
        };
        let id = crate::exchange_ids::canonical_exchange_id(&account.exchange);
        let missing = crate::providers::unsupported_credentials(&id);
        if !missing.is_empty() {
            let needs = missing.join(", ");
            return Err(refused(format!("{id} accounts are not supported yet (requires {needs}).")));
        }
        editor.create(owner, account).await
    }

    pub async fn update(&self, owner: &Owner, account_id: &str, edit: Edit) -> Result<Account, ApiError> {
        let (editor, id) = self.editor(owner, account_id, "edited")?;
        if edit.is_empty() {
            return Err(ApiError::with(ErrorCode::BadRequest, "nothing to change"));
        }
        let updated = editor.update(owner, id, edit).await;
        // Also after a failure: the change may have been made, and only its answer lost.
        self.forget(account_id);
        updated
    }

    pub async fn remove(&self, owner: &Owner, account_id: &str) -> Result<(), ApiError> {
        let (editor, id) = self.editor(owner, account_id, "removed")?;
        let removed = editor.remove(owner, id).await;
        self.forget(account_id);
        removed
    }

    pub async fn grants(&self, owner: &Owner, account_id: &str) -> Result<Vec<Grant>, ApiError> {
        let (sharing, id) = self.sharing(owner, account_id)?;
        sharing.grants(owner, id).await
    }

    pub async fn share(
        &self,
        owner: &Owner,
        account_id: &str,
        email: &str,
        access: AccessLevel,
    ) -> Result<Grant, ApiError> {
        let (sharing, id) = self.sharing(owner, account_id)?;
        let shared = sharing.share(owner, id, email, access).await;
        self.forget(account_id);
        shared
    }

    pub async fn revoke(&self, owner: &Owner, account_id: &str, grant_id: &str) -> Result<(), ApiError> {
        let (sharing, id) = self.sharing(owner, account_id)?;
        let revoked = sharing.revoke(owner, id, grant_id).await;
        self.forget(account_id);
        revoked
    }

    fn accepting<'a>(&'a self, owner: &'a Owner) -> impl Iterator<Item = &'a dyn KeySource> {
        self.sources.iter().map(AsRef::as_ref).filter(|source| source.accepts(owner))
    }

    fn source<'a>(&'a self, kind: Kind, owner: &'a Owner) -> Option<&'a dyn KeySource> {
        self.accepting(owner).find(|source| source.kind() == kind)
    }

    fn editor<'a>(
        &'a self,
        owner: &'a Owner,
        account_id: &'a str,
        changed: &str,
    ) -> Result<(&'a dyn Editor, &'a str), ApiError> {
        let (kind, id) = Kind::of_account(account_id);
        let editor = self.source(kind, owner).and_then(|source| source.editor());
        editor
            .map(|editor| (editor, id))
            .ok_or_else(|| refused(format!("{} accounts are {changed} where they were added", kind.label())))
    }

    fn sharing<'a>(&'a self, owner: &'a Owner, account_id: &'a str) -> Result<(&'a dyn Sharing, &'a str), ApiError> {
        let (kind, id) = Kind::of_account(account_id);
        let sharing = self.source(kind, owner).and_then(|source| source.sharing());
        sharing
            .map(|sharing| (sharing, id))
            .ok_or_else(|| refused(format!("accounts of {} cannot be shared", kind.label())))
    }
}

/// Keys must never sign a request to an exchange they are not for.
fn only_of(account_exchange: &str, asked: &str) -> Result<(), ApiError> {
    if same_exchange(account_exchange, asked) {
        return Ok(());
    }
    Err(ApiError::with(ErrorCode::BadRequest, format!("this account is of {account_exchange}")))
}

fn only_reads() -> ApiError {
    ApiError::with(ErrorCode::Forbidden, "this account can only read")
}

fn refused(reason: String) -> ApiError {
    ApiError::with(ErrorCode::NotSupported, reason)
}

#[cfg(test)]
mod tests {
    use super::sealed::tests::KEY;
    use super::*;

    fn read(vars: &[(&str, &str)]) -> Result<KeySettings, String> {
        KeySettings::read(&vars.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect())
    }

    #[test]
    fn every_source_that_works_here_is_on() {
        assert_eq!(read(&[]).unwrap().kinds, [Kind::Auth]);
        assert_eq!(read(&[("KEYS_MASTER_KEY", KEY)]).unwrap().kinds, [Kind::Auth, Kind::Database]);
        let account = [("EXCHANGE__MAIN__EXCHANGE", "binance"), ("EXCHANGE__MAIN__API_KEY", "k")];
        assert!(read(&account).unwrap_err().contains("api_key and secret are both needed"));
        // The settings of a source that is off are not looked at.
        let off = [&account[..], &[("KEY_SOURCES", "auth")]].concat();
        assert_eq!(read(&off).unwrap().kinds, [Kind::Auth]);
    }

    #[test]
    fn key_sources_names_them_in_order() {
        let both = [("KEYS_MASTER_KEY", KEY), ("KEY_SOURCES", " DB, auth db ")];
        assert_eq!(read(&both).unwrap().kinds, [Kind::Database, Kind::Auth]);
        for (list, error) in [
            (
                "vault",
                "KEY_SOURCES: there is no key source \"vault\"; this server knows auth, keychain, keybook, env, db",
            ),
            ("auth,db", "KEY_SOURCES: db needs KEYS_MASTER_KEY (openssl rand -hex 32)"),
            ("keybook", "KEY_SOURCES: keybook needs a local install (PROFITMAKER_MODE=local)"),
            ("env", "KEY_SOURCES: env needs accounts in EXCHANGE_ACCOUNTS_FILE or EXCHANGE__<LABEL>__* variables"),
        ] {
            assert_eq!(read(&[("KEY_SOURCES", list)]).unwrap_err(), error);
        }
    }

    #[test]
    fn an_account_id_names_its_source() {
        assert_eq!(Kind::of_account("db:1"), (Kind::Database, "1"));
        assert_eq!(Kind::of_account("auth:c1"), (Kind::Auth, "c1"));
        for id in ["c1", ":c1", "vault:c1"] {
            assert_eq!(Kind::of_account(id), (Kind::Auth, id));
        }
    }

    struct CountingEditor {
        calls: Arc<std::sync::atomic::AtomicUsize>,
    }

    #[async_trait]
    impl KeySource for CountingEditor {
        fn kind(&self) -> Kind {
            Kind::Database
        }

        fn accepts(&self, _owner: &Owner) -> bool {
            true
        }

        async fn list(&self, _owner: &Owner) -> Result<Vec<Account>, ApiError> {
            Ok(Vec::new())
        }

        async fn resolve(
            &self,
            _owner: &Owner,
            _id: &str,
            _want: AccessLevel,
            _exchange: &str,
        ) -> Result<ExchangeKeys, ApiError> {
            Err(refused("unused".to_owned()))
        }

        fn editor(&self) -> Option<&dyn Editor> {
            Some(self)
        }
    }

    #[async_trait]
    impl Editor for CountingEditor {
        async fn create(&self, _owner: &Owner, account: NewAccount) -> Result<Account, ApiError> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(Account {
                id: "db:1".to_owned(),
                exchange: account.exchange,
                label: account.label,
                read_only: account.read_only,
                access_level: Some(AccessLevel::Trade),
                shared: false,
                source: Some(Kind::Database.id()),
                key_suffix: None,
                has_read_key: None,
                has_sub_account: None,
                created_ts_us: None,
            })
        }

        async fn update(&self, _owner: &Owner, _id: &str, _edit: Edit) -> Result<Account, ApiError> {
            Err(refused("unused".to_owned()))
        }

        async fn remove(&self, _owner: &Owner, _id: &str) -> Result<(), ApiError> {
            Err(refused("unused".to_owned()))
        }
    }

    fn test_keys() -> (Keys, Arc<std::sync::atomic::AtomicUsize>) {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let source = CountingEditor { calls: Arc::clone(&calls) };
        let keys = Keys { sources: vec![Box::new(source)], audit: Audit::default(), held: Arc::default() };
        (keys, calls)
    }

    fn new_account(exchange: &str, api_key: &str, secret: &str, password: &str) -> NewAccount {
        let keys =
            ExchangeKeys::new(Secret::from(api_key), Secret::from(secret), Some(Secret::from(password))).unwrap();
        NewAccount { exchange: exchange.to_owned(), label: None, keys, read_only: false }
    }

    #[tokio::test]
    async fn create_refuses_exchanges_with_unsupported_credentials() {
        let (keys, calls) = test_keys();
        let owner = Owner { id: "u1".to_owned(), sso: None };
        let (api_key, secret, password) = ("ak-live-key-111", "sk-live-secret-999", "pw-live-pass-222");

        for exchange in ["hyperliquid", "  HyperLiquid  "] {
            let error = keys.create(&owner, "db", new_account(exchange, api_key, secret, password)).await.unwrap_err();
            assert_eq!(error.code, ErrorCode::NotSupported);
            assert!(error.message.contains("hyperliquid"), "{}", error.message);
            assert!(error.message.contains("privateKey"), "{}", error.message);
            assert!(error.message.contains("walletAddress"), "{}", error.message);
            for leaked in [api_key, secret, password] {
                assert!(!error.message.contains(leaked), "leaked secret in {}", error.message);
            }
        }
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn create_accepts_supported_and_aliased_exchanges() {
        let (keys, calls) = test_keys();
        let owner = Owner { id: "u1".to_owned(), sso: None };

        let exchanges = ["binance", "okx", "  GateIO  ", "  Huobi  "];
        for exchange in exchanges {
            let account = keys.create(&owner, "db", new_account(exchange, "key", "secret", "pass")).await.unwrap();
            assert_eq!(account.id, "db:1");
        }
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), exchanges.len());
    }
}

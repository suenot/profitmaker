//! Accounts in the database of this server, sealed with its master key.

use async_trait::async_trait;
use rusqlite::Connection;
use uuid::Uuid;

use super::sealed::MasterKeys;
use super::shape::{self, ExchangeKeys};
use super::{Account, Edit, Editor, KeySource, Kind, NewAccount, Owner, only_of, only_reads};
use crate::contract::{AccessLevel, ApiError, ErrorCode};
use crate::db::credentials::{self, Credential};
use crate::db::{Db, Done};
use crate::time::now_us;

const MAX_ACCOUNTS: i64 = 100;

pub struct DatabaseSource {
    db: Db,
    master: MasterKeys,
}

impl DatabaseSource {
    pub fn new(db: Db, master: MasterKeys) -> Self {
        Self { db, master }
    }
}

#[async_trait]
impl KeySource for DatabaseSource {
    fn kind(&self) -> Kind {
        Kind::Database
    }

    fn accepts(&self, _owner: &Owner) -> bool {
        true
    }

    async fn list(&self, owner: &Owner) -> Result<Vec<Account>, ApiError> {
        let user = owner.id.clone();
        let rows = self.db.run(move |db| credentials::list(db, &user)).await?;
        Ok(rows.into_iter().map(|row| shown(row, None)).collect())
    }

    async fn resolve(
        &self,
        owner: &Owner,
        id: &str,
        want: AccessLevel,
        exchange: &str,
    ) -> Result<ExchangeKeys, ApiError> {
        let (user, id) = (owner.id.clone(), id.to_owned());
        let row = self.db.run(move |db| credentials::get(db, &user, &id)).await?.ok_or_else(no_such_account)?;
        only_of(&row.exchange, exchange)?;
        if want == AccessLevel::Trade && row.read_only {
            return Err(only_reads());
        }
        open(&self.master, &row).ok_or_else(does_not_open)
    }

    fn editor(&self) -> Option<&dyn Editor> {
        Some(self)
    }
}

#[async_trait]
impl Editor for DatabaseSource {
    async fn create(&self, owner: &Owner, account: NewAccount) -> Result<Account, ApiError> {
        let exchange = shape::exchange_id(&account.exchange)
            .ok_or_else(|| ApiError::with(ErrorCode::BadRequest, "unknown exchange id"))?;
        let mut row = Credential {
            id: Uuid::new_v4().to_string(),
            user_id: owner.id.clone(),
            exchange,
            label: account.label.as_deref().and_then(shape::label),
            read_only: account.read_only,
            sealed: String::new(),
            key_id: String::new(),
            created_at_us: now_us(),
        };
        seal(&self.master, &mut row, &account.keys);
        let named = account.keys.sub_account.is_some();
        let row = self.db.write(move |db| {
            if credentials::count(db, &row.user_id)? >= MAX_ACCOUNTS {
                let reason = format!("at most {MAX_ACCOUNTS} exchange accounts here; remove one first");
                return Err(ApiError::with(ErrorCode::Conflict, reason).into());
            }
            credentials::insert(db, &row)?;
            Ok(row)
        });
        row.await.map(|row| shown(row, Some(named)))
    }

    async fn update(&self, owner: &Owner, id: &str, edit: Edit) -> Result<Account, ApiError> {
        if edit.read_key.is_some() {
            return Err(ApiError::with(
                ErrorCode::NotSupported,
                "accounts kept on this server are not shared, so they need no read-only key",
            ));
        }
        let (user, id, master) = (owner.id.clone(), id.to_owned(), self.master.clone());
        self.db.write(move |db| change(db, &master, &user, &id, edit)).await.map(|(row, named)| shown(row, named))
    }

    async fn remove(&self, owner: &Owner, id: &str) -> Result<(), ApiError> {
        let (user, id) = (owner.id.clone(), id.to_owned());
        let removed = self.db.run(move |db| credentials::remove(db, &user, &id)).await?;
        if removed { Ok(()) } else { Err(no_such_account()) }
    }
}

/// The changed account, and if it has a sub-account: only the opened keys tell.
fn change(db: &Connection, master: &MasterKeys, user: &str, id: &str, edit: Edit) -> Done<(Credential, Option<bool>)> {
    let mut named = None;
    let mut row = credentials::get(db, user, id)?.ok_or_else(no_such_account)?;
    let read_only = edit.read_only.unwrap_or(row.read_only);
    let new_keys = edit.keys.is_some() || edit.password.is_some() || edit.sub_account.is_some();
    if new_keys || read_only != row.read_only {
        let kept = open(master, &row);
        let (kept_pair, kept_password, kept_sub_account) = match kept {
            Some(kept) => (Some((kept.api_key, kept.secret)), kept.password, kept.sub_account),
            None => (None, None, None),
        };
        // A new key repairs an account that does not open any more.
        let (api_key, secret) = edit.keys.or(kept_pair).ok_or_else(does_not_open)?;
        let keys = ExchangeKeys::new(api_key, secret, edit.password.or(kept_password))?
            .with_sub_account(edit.sub_account.or(kept_sub_account));
        row.read_only = read_only;
        seal(master, &mut row, &keys);
        named = Some(keys.sub_account.is_some());
    }
    if let Some(label) = edit.label {
        row.label = shape::label(&label);
    }
    credentials::update(db, &row)?;
    Ok((row, named))
}

/// What rotation did with the accounts that another key had sealed.
#[derive(Debug, PartialEq, Eq)]
pub struct Rotated {
    pub moved: usize,
    /// Neither key of the server opens them.
    pub unreadable: usize,
}

/// Seals every account with the current master key.
pub async fn rotate(db: &Db, master: MasterKeys) -> Result<Rotated, ApiError> {
    db.write(move |db| {
        let mut rotated = Rotated { moved: 0, unreadable: 0 };
        for mut row in credentials::sealed_without(db, master.current().id())? {
            match open(&master, &row) {
                Some(keys) => {
                    seal(&master, &mut row, &keys);
                    credentials::update(db, &row)?;
                    rotated.moved += 1;
                }
                None => rotated.unreadable += 1,
            }
        }
        Ok(rotated)
    })
    .await
}

fn open(master: &MasterKeys, row: &Credential) -> Option<ExchangeKeys> {
    let key = master.by_id(&row.key_id)?;
    ExchangeKeys::from_text(&key.open(&row.user_id, &sealed_name(row), &row.sealed)?)
}

fn seal(master: &MasterKeys, row: &mut Credential, keys: &ExchangeKeys) {
    let key = master.current();
    row.sealed = key.seal(&row.user_id, &sealed_name(row), &keys.to_text());
    row.key_id = key.id().to_owned();
}

/// Whoever edits the database cannot turn a read-only account into one that trades,
/// or give its keys to another exchange.
fn sealed_name(row: &Credential) -> String {
    let access = if row.read_only { "read" } else { "trade" };
    format!("exchange_credentials:{}:{}:{access}", row.id, row.exchange)
}

fn shown(row: Credential, has_sub_account: Option<bool>) -> Account {
    Account {
        id: format!("{}:{}", Kind::Database.id(), row.id),
        exchange: row.exchange,
        label: row.label,
        read_only: row.read_only,
        access_level: None,
        shared: false,
        source: Some(Kind::Database.id()),
        key_suffix: None,
        has_read_key: None,
        has_sub_account,
        created_ts_us: Some(row.created_at_us),
    }
}

fn does_not_open() -> ApiError {
    let reason =
        "this server cannot open the keys of this account: its KEYS_MASTER_KEY changed. Enter the API key again";
    ApiError::with(ErrorCode::UpstreamUnavailable, reason)
}

fn no_such_account() -> ApiError {
    ApiError::with(ErrorCode::NotFound, "no such account")
}

#[cfg(test)]
mod tests {
    use super::super::sealed::tests::{KEY, OLD_KEY, master};
    use super::*;
    use crate::config::Database;
    use crate::db::users;
    use crate::secret::Secret;

    async fn person(db: &Db, name: &str) -> Owner {
        let (email, token) = (format!("{name}@example.test"), format!("token-of-{name}"));
        let person = db.run(move |db| users::register(db, &email, None, "hash", &token)).await.unwrap();
        Owner { id: person.expect("a new person").id, sso: None }
    }

    async fn server(current: &str, previous: Option<&str>, db: &Db) -> DatabaseSource {
        DatabaseSource::new(db.clone(), master(current, previous).unwrap().unwrap())
    }

    fn account(password: Option<&str>) -> NewAccount {
        NewAccount {
            exchange: " Binance ".to_owned(),
            label: Some(" main ".to_owned()),
            keys: ExchangeKeys::new("key".into(), "secret".into(), password.map(Secret::from)).unwrap(),
            read_only: false,
        }
    }

    /// The keys as the database has them now.
    async fn kept(source: &DatabaseSource, owner: &Owner) -> Option<ExchangeKeys> {
        let user = owner.id.clone();
        let rows = source.db.run(move |db| credentials::list(db, &user)).await.unwrap();
        open(&source.master, &rows[0])
    }

    #[tokio::test]
    async fn keeps_accounts_sealed_and_apart() {
        let db = Db::open(&Database::Memory).unwrap();
        let source = server(KEY, None, &db).await;
        let (alice, bob) = (person(&db, "alice").await, person(&db, "bob").await);
        let made = source.create(&alice, account(Some("pass"))).await.unwrap();
        assert_eq!((made.exchange.as_str(), made.label.as_deref()), ("binance", Some("main")));
        assert_eq!(made.has_sub_account, Some(false));
        // The list does not open the keys, so it cannot tell.
        assert_eq!(source.list(&alice).await.unwrap(), [Account { has_sub_account: None, ..made.clone() }]);
        assert!(source.list(&bob).await.unwrap().is_empty());
        let id = made.id.strip_prefix("db:").unwrap();
        let rename = || Edit { label: Some("mine".to_owned()), ..Edit::default() };
        assert!(source.update(&bob, id, rename()).await.is_err());
        assert!(source.remove(&bob, id).await.is_err());

        let edit = Edit { label: Some(" ".to_owned()), read_only: Some(true), ..Edit::default() };
        let changed = source.update(&alice, id, edit).await.unwrap();
        assert_eq!((changed.label, changed.read_only), (None, true));
        let keys = kept(&source, &alice).await.unwrap();
        assert_eq!((keys.api_key.expose(), keys.password.unwrap().expose()), ("key", "pass"));

        let edit = Edit { password: Some("".into()), ..Edit::default() };
        source.update(&alice, id, edit).await.unwrap();
        assert_eq!(kept(&source, &alice).await.unwrap().password, None);
        assert!(source.update(&alice, id, Edit { read_key: Some(None), ..Edit::default() }).await.is_err());
        let read = source.resolve(&alice, id, AccessLevel::Read, "binance").await.unwrap();
        assert_eq!((read.api_key.expose(), read.secret.expose()), ("key", "secret"));
        let trade = source.resolve(&alice, id, AccessLevel::Trade, "binanceusdm").await.unwrap_err();
        assert_eq!((trade.code, trade.message.as_str()), (ErrorCode::Forbidden, "this account can only read"));
        let elsewhere = source.resolve(&alice, id, AccessLevel::Read, "bybit").await.unwrap_err();
        let said = (elsewhere.code, elsewhere.message.as_str());
        assert_eq!(said, (ErrorCode::BadRequest, "this account is of binance"));
        let foreign = source.resolve(&bob, id, AccessLevel::Read, "bybit").await.unwrap_err();
        assert_eq!(foreign.code, ErrorCode::NotFound);
        source.remove(&alice, id).await.unwrap();
        assert!(source.remove(&alice, id).await.is_err());
    }

    #[tokio::test]
    async fn an_edit_keeps_the_sub_account_unless_it_names_one() {
        let db = Db::open(&Database::Memory).unwrap();
        let source = server(KEY, None, &db).await;
        let alice = person(&db, "alice").await;
        let mut new = account(Some("pass"));
        new.keys = new.keys.with_sub_account(Some("desk-1".into()));
        let made = source.create(&alice, new).await.unwrap();
        let id = made.id.strip_prefix("db:").unwrap();
        let name = async || {
            let keys = kept(&source, &alice).await.unwrap();
            keys.sub_account.map(|name| name.expose().to_owned())
        };

        for edit in [
            Edit { read_only: Some(true), ..Edit::default() },
            Edit { password: Some("other".into()), ..Edit::default() },
            Edit { keys: Some(("new".into(), "pair".into())), ..Edit::default() },
            Edit { label: Some("mine".to_owned()), ..Edit::default() },
        ] {
            source.update(&alice, id, edit).await.unwrap();
            assert_eq!(name().await.as_deref(), Some("desk-1"));
        }
        let to = |name: &str| Edit { sub_account: Some(name.into()), ..Edit::default() };
        source.update(&alice, id, to(" desk-2 ")).await.unwrap();
        assert_eq!(name().await.as_deref(), Some("desk-2"));
        source.update(&alice, id, to("")).await.unwrap();
        assert_eq!(name().await, None);
        let keys = kept(&source, &alice).await.unwrap();
        assert_eq!((keys.api_key.expose(), keys.password.unwrap().expose()), ("new", "other"));
    }

    #[tokio::test]
    async fn somebody_who_edits_the_database_gains_no_access() {
        let db = Db::open(&Database::Memory).unwrap();
        let source = server(KEY, None, &db).await;
        let alice = person(&db, "alice").await;
        source.create(&alice, NewAccount { read_only: true, ..account(None) }).await.unwrap();
        assert!(kept(&source, &alice).await.is_some());
        db.run(|db| db.execute("UPDATE exchange_credentials SET read_only = 0", [])).await.unwrap();
        assert!(kept(&source, &alice).await.is_none());
    }

    #[tokio::test]
    async fn rotation_moves_accounts_to_the_current_key() {
        let db = Db::open(&Database::Memory).unwrap();
        let alice = person(&db, "alice").await;
        let made = server(OLD_KEY, None, &db).await.create(&alice, account(None)).await.unwrap();
        let id = made.id.strip_prefix("db:").unwrap();

        // Without the old key only a new API key helps.
        let lost = server(KEY, None, &db).await;
        assert_eq!(rotate(&db, lost.master.clone()).await.unwrap(), Rotated { moved: 0, unreadable: 1 });
        let read_only = Edit { read_only: Some(true), ..Edit::default() };
        assert!(lost.update(&alice, id, read_only).await.unwrap_err().message.contains("Enter the API key again"));

        let source = server(KEY, Some(OLD_KEY), &db).await;
        assert_eq!(rotate(&db, source.master.clone()).await.unwrap(), Rotated { moved: 1, unreadable: 0 });
        assert_eq!(rotate(&db, source.master.clone()).await.unwrap(), Rotated { moved: 0, unreadable: 0 });
        assert!(kept(&lost, &alice).await.is_some());

        let other = server(OLD_KEY, None, &db).await;
        let edit = Edit { keys: Some(("new".into(), "pair".into())), ..Edit::default() };
        other.update(&alice, id, edit).await.unwrap();
        assert_eq!(kept(&other, &alice).await.unwrap().api_key.expose(), "new");
    }

    #[tokio::test]
    async fn a_person_has_at_most_a_hundred() {
        let db = Db::open(&Database::Memory).unwrap();
        let source = server(KEY, None, &db).await;
        let alice = person(&db, "alice").await;
        for _ in 0..MAX_ACCOUNTS {
            source.create(&alice, account(None)).await.unwrap();
        }
        assert_eq!(source.create(&alice, account(None)).await.unwrap_err().code, ErrorCode::Conflict);
    }
}

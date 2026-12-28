//! The exchange accounts of the caller. Their secrets come in and never go out.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};

use super::{Answered, answer, not_served};
use crate::app::{App, Caller};
use crate::contract::{AccessLevel, Accounts, ApiError, ErrorCode, KeySources};
use crate::keys::{Edit, ExchangeKeys, NewAccount};
use crate::secret::Secret;

#[derive(Deserialize)]
struct Create {
    source: String,
    exchange: String,
    label: Option<String>,
    api_key: Secret,
    secret: Secret,
    password: Option<Secret>,
    sub_account: Option<Secret>,
    #[serde(default)]
    read_only: bool,
}

#[derive(Deserialize)]
struct Update {
    account_id: String,
    label: Option<String>,
    api_key: Option<Secret>,
    secret: Option<Secret>,
    password: Option<Secret>,
    sub_account: Option<Secret>,
    read_only: Option<bool>,
    #[serde(default, deserialize_with = "also_null")]
    read_key: Option<Option<ReadKey>>,
}

#[derive(Deserialize)]
struct ReadKey {
    api_key: Secret,
    secret: Secret,
    password: Option<Secret>,
}

#[derive(Deserialize)]
struct OfAccount {
    account_id: String,
}

#[derive(Deserialize)]
struct Share {
    account_id: String,
    email: String,
    access_level: AccessLevel,
}

#[derive(Deserialize)]
struct Revoke {
    account_id: String,
    grant_id: String,
}

/// `null` takes the read key away, a missing field leaves it.
fn also_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

pub async fn run(app: &App, caller: &Caller, name: &str, input: Value) -> Result<Answered, ApiError> {
    let Some(owner) = caller.owner() else {
        return match name {
            "accounts.list" => answer(&Accounts { accounts: Vec::new() }, None),
            "accounts.sources" => answer(&KeySources { sources: Vec::new() }, None),
            _ => {
                let reason = "exchange accounts are managed from the terminal page";
                Err(ApiError::with(ErrorCode::Unauthorized, reason))
            }
        };
    };
    let keys = &app.keys;
    match name {
        "accounts.list" => answer(&Accounts { accounts: keys.accounts(owner).await? }, None),
        "accounts.sources" => answer(&KeySources { sources: keys.sources(owner) }, None),
        "accounts.create" => {
            let new: Create = read(input)?;
            let account = NewAccount {
                exchange: new.exchange,
                label: new.label,
                keys: ExchangeKeys::new(new.api_key, new.secret, new.password)?.with_sub_account(new.sub_account),
                read_only: new.read_only,
            };
            answer(&keys.create(owner, &new.source, account).await?, None)
        }
        "accounts.update" => {
            let update: Update = read(input)?;
            let account_id = update.account_id.clone();
            answer(&keys.update(owner, &account_id, edit(update)?).await?, None)
        }
        "accounts.remove" => {
            let OfAccount { account_id } = read(input)?;
            keys.remove(owner, &account_id).await?;
            answer(&json!({ "account_id": account_id }), None)
        }
        "accounts.grants" => {
            let OfAccount { account_id } = read(input)?;
            let grants = keys.grants(owner, &account_id).await?;
            answer(&json!({ "account_id": account_id, "grants": grants }), None)
        }
        "accounts.share" => {
            let Share { account_id, email, access_level } = read(input)?;
            let grant = keys.share(owner, &account_id, &email, access_level).await?;
            answer(&json!({ "account_id": account_id, "grant": grant }), None)
        }
        "accounts.revoke" => {
            let Revoke { account_id, grant_id } = read(input)?;
            keys.revoke(owner, &account_id, &grant_id).await?;
            answer(&json!({ "account_id": account_id, "grant_id": grant_id }), None)
        }
        _ => Err(not_served(name)),
    }
}

/// The catalog has checked the input. Should they ever differ, the answer must not quote a secret.
fn read<T: DeserializeOwned>(input: Value) -> Result<T, ApiError> {
    serde_json::from_value(input)
        .map_err(|_| ApiError::with(ErrorCode::BadRequest, "the input does not fit the command"))
}

fn edit(update: Update) -> Result<Edit, ApiError> {
    let keys = match (update.api_key, update.secret) {
        (Some(api_key), Some(secret)) => {
            let ExchangeKeys { api_key, secret, .. } = ExchangeKeys::new(api_key, secret, None)?;
            Some((api_key, secret))
        }
        (None, None) => None,
        _ => {
            let reason = "a new API key needs its secret, and a new secret its key";
            return Err(ApiError::with(ErrorCode::BadRequest, reason));
        }
    };
    let read_key = match update.read_key {
        Some(Some(key)) => Some(Some(ExchangeKeys::new(key.api_key, key.secret, key.password)?)),
        Some(None) => Some(None),
        None => None,
    };
    Ok(Edit {
        label: update.label,
        keys,
        password: update.password,
        sub_account: update.sub_account,
        read_only: update.read_only,
        read_key,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::Catalog;

    fn update(input: Value) -> Result<Edit, ApiError> {
        edit(read(input)?)
    }

    #[test]
    fn a_missing_read_key_stays_and_null_takes_it_away() {
        assert_eq!(update(json!({"account_id":"a"})).unwrap().read_key, None);
        assert_eq!(update(json!({"account_id":"a","read_key":null})).unwrap().read_key, Some(None));
        let key = json!({"account_id":"a","read_key":{"api_key":"k","secret":"s","password":""}});
        assert_eq!(update(key).unwrap().read_key.unwrap().unwrap().password, None);
    }

    #[test]
    fn a_key_and_its_secret_change_together() {
        for half in ["api_key", "secret"] {
            let error = update(json!({"account_id":"a", half:"x"})).err().unwrap();
            assert_eq!(error.message, "a new API key needs its secret, and a new secret its key");
        }
        assert!(update(json!({"account_id":"a","api_key":" ","secret":"x"})).is_err());
        let password = update(json!({"account_id":"a","password":""})).unwrap().password;
        assert!(password.is_some_and(|password| password.is_empty()));
    }

    #[test]
    fn a_missing_sub_account_stays_and_an_empty_one_takes_it_away() {
        let catalog = Catalog::load();
        let sent = |mut input: Value| {
            catalog.get("accounts.update").unwrap().check(&mut input).unwrap();
            update(input).unwrap().sub_account
        };
        assert!(sent(json!({"account_id":"a","label":"b"})).is_none());
        assert_eq!(sent(json!({"account_id":"a","sub_account":"desk"})).unwrap().expose(), "desk");
        assert!(sent(json!({"account_id":"a","sub_account":""})).unwrap().is_empty());
    }

    #[test]
    fn a_refused_input_does_not_quote_a_secret() {
        let secret = "hidden".repeat(1_000);
        let mut input = json!({"source":"db","exchange":"okx","api_key":"k","secret":secret});
        let error = Catalog::load().get("accounts.create").unwrap().check(&mut input).unwrap_err();
        assert!(!format!("{error:?}").contains("hidden"));
        let error = read::<Create>(json!({"source":"db","exchange":"okx","api_key":["hidden"],"secret":"s"}));
        assert!(!format!("{:?}", error.err()).contains("hidden"));
    }
}

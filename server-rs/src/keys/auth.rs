//! Accounts of auth.marketmaker.cc. The caller's own sign-in opens them; no secret of this server does.

use std::time::Duration;

use async_trait::async_trait;
use reqwest::header::CONTENT_TYPE;
use reqwest::{Client, Method, Url, redirect};
use serde_json::{Map, Value, json};

use super::service::{KeyService, ServiceSettings};
use super::{
    Account, Edit, Editor, ExchangeKeys, Grant, KeySource, Kind, NewAccount, Owner, Permit, Sharing, SsoSignIn,
    Standing, only_of,
};
use crate::contract::{AccessLevel, ApiError, ErrorCode, TsUs};
use crate::secret::Secret;
use crate::time::parse_iso;

pub(super) const TIMEOUT: Duration = Duration::from_secs(10);
const SUFFIX_CHARS: usize = 8;
const LONGEST_REASON: usize = 200;

pub(super) const SIGN_IN_AGAIN: &str = "The accounts service did not accept the sign-in. Sign in again.";
const NOT_OWN: &str = "No such account among your own ones.";
const NAME_TAKEN: &str = "You already have an account with this name on this exchange. Give it another name.";

/// Words for a refusal that say more than the ones of the service.
type Say = &'static [(u16, &'static str)];

pub struct AuthSource {
    accounts: Url,
    client: Client,
    service: KeyService,
}

impl AuthSource {
    pub fn new(auth_url: &str, service: &ServiceSettings) -> Result<Self, String> {
        let bad_url = || format!("AUTH_URL: not a web address: {auth_url}");
        let mut accounts = Url::parse(auth_url).map_err(|_| bad_url())?;
        accounts.path_segments_mut().map_err(|()| bad_url())?.pop_if_empty().extend(["api", "v1", "me", "exchanges"]);
        let client = Client::builder()
            .timeout(TIMEOUT)
            // A connection the service has closed meanwhile would fail a change that must not be sent twice.
            .pool_max_idle_per_host(0)
            // A redirect would carry the keys to another address.
            .redirect(redirect::Policy::none())
            .build()
            .map_err(|error| format!("cannot set up the client of the accounts service: {error}"))?;
        let service = KeyService::new(service, client.clone())?;
        Ok(Self { accounts, client, service })
    }

    /// The address below the accounts. An id that the address would lose or read as a step up names nothing.
    fn url(&self, path: &[&str]) -> Option<Url> {
        if path.iter().any(|part| matches!(*part, "" | "." | "..")) {
            return None;
        }
        let mut url = self.accounts.clone();
        url.path_segments_mut().ok()?.extend(path);
        Some(url)
    }

    /// The status and the body of the answer.
    async fn send(
        &self,
        owner: &Owner,
        method: Method,
        path: &[&str],
        body: Option<&Map<String, Value>>,
    ) -> Result<(u16, Value), ApiError> {
        let Some(sso) = &owner.sso else {
            return Err(ApiError::with(ErrorCode::Unauthorized, "MarketMaker accounts need an SSO sign-in"));
        };
        let url = self.url(path).ok_or_else(|| ApiError::with(ErrorCode::NotFound, NOT_OWN))?;
        let mut request = self.client.request(method, url).bearer_auth(sso.token()?.expose());
        if let Some(body) = body {
            request = request.header(CONTENT_TYPE, "application/json").body(json!(body).to_string());
        }
        let answer = async {
            let response = request.send().await?;
            Ok::<_, reqwest::Error>((response.status().as_u16(), response.text().await?))
        };
        match answer.await {
            Ok((status, text)) if text.trim().is_empty() => Ok((status, Value::Null)),
            Ok((status, text)) => Ok((status, serde_json::from_str(&text).unwrap_or_default())),
            Err(error) => {
                tracing::warn!("accounts service: {}", error.without_url());
                Ok((503, Value::Null))
            }
        }
    }

    /// The body of a good answer.
    async fn call(
        &self,
        owner: &Owner,
        method: Method,
        path: &[&str],
        body: Option<Map<String, Value>>,
        say: Say,
    ) -> Result<Value, ApiError> {
        let (status, answer) = self.send(owner, method, path, body.as_ref()).await?;
        if (200..300).contains(&status) {
            return Ok(answer);
        }
        let secrets = body.iter().flatten().filter(|(field, _)| SECRET_FIELDS.contains(&field.as_str()));
        let secrets: Vec<_> = secrets.filter_map(|(_, value)| value.as_str()).collect();
        Err(refusal(status, &answer, say, &secrets))
    }
}

const SECRET_FIELDS: [&str; 7] =
    ["api_key", "api_secret", "passphrase", "sub_account", "api_key_ro", "api_secret_ro", "passphrase_ro"];

fn refusal(status: u16, answer: &Value, say: Say, secrets: &[&str]) -> ApiError {
    let code = match status {
        401 => {
            return ApiError::with(ErrorCode::Unauthorized, SIGN_IN_AGAIN);
        }
        403 => ErrorCode::Forbidden,
        404 => ErrorCode::NotFound,
        409 => ErrorCode::Conflict,
        400 | 422 => ErrorCode::BadRequest,
        _ => {
            let reason = format!("The accounts service answered {status}. Try again in a minute.");
            return ApiError::with(ErrorCode::UpstreamUnavailable, reason);
        }
    };
    let known = say.iter().find(|(at, _)| *at == status).map(|(_, words)| (*words).to_owned());
    let reason = known
        .or_else(|| safe_words(answer.get("error")?.as_str()?, secrets))
        .unwrap_or_else(|| "The accounts service refused the change.".to_owned());
    ApiError::with(code, reason)
}

/// The reason of the service, unless it could repeat a key.
pub(super) fn safe_words(said: &str, secrets: &[&str]) -> Option<String> {
    let said = said.trim();
    let repeats = secrets.iter().any(|secret| !secret.is_empty() && said.contains(secret));
    let like_a_key = said
        .split(|c: char| !(c.is_ascii_alphanumeric() || "+/=_-".contains(c)))
        .any(|word| word.len() >= 32 || (word.len() >= 16 && word.bytes().any(|byte| byte.is_ascii_digit())));
    let fits = !said.is_empty() && said.chars().count() <= LONGEST_REASON && !repeats && !like_a_key;
    fits.then(|| said.to_owned())
}

#[async_trait]
impl KeySource for AuthSource {
    fn kind(&self) -> Kind {
        Kind::Auth
    }

    fn accepts(&self, owner: &Owner) -> bool {
        owner.sso.is_some()
    }

    async fn list(&self, owner: &Owner) -> Result<Vec<Account>, ApiError> {
        let (status, answer) = self.send(owner, Method::GET, &[], None).await?;
        match status {
            200..300 => {
                let rows = answer.as_array().or_else(|| answer.get("accounts")?.as_array());
                Ok(rows.into_iter().flatten().filter_map(account).collect())
            }
            401 | 403 => {
                let reason = "The accounts service did not accept the sign-in.";
                Err(ApiError::with(ErrorCode::Unauthorized, reason))
            }
            _ => {
                let reason = format!("The accounts service answered {status}.");
                Err(ApiError::with(ErrorCode::UpstreamUnavailable, reason))
            }
        }
    }

    async fn resolve(
        &self,
        owner: &Owner,
        id: &str,
        want: AccessLevel,
        exchange: &str,
    ) -> Result<ExchangeKeys, ApiError> {
        let sso = owner.sso.as_ref();
        let sso =
            sso.ok_or_else(|| ApiError::with(ErrorCode::Forbidden, "MarketMaker accounts need an SSO sign-in"))?;
        let given = self.service.keys(sso, id, want).await?;
        if let Some(own) = &given.exchange {
            only_of(own, exchange)?;
        }
        Ok(given.keys)
    }

    fn forget(&self, id: &str) {
        self.service.forget(id);
    }

    fn sweep(&self) {
        self.service.sweep();
    }

    fn editor(&self) -> Option<&dyn Editor> {
        Some(self)
    }

    fn sharing(&self) -> Option<&dyn Sharing> {
        Some(self)
    }

    fn standing(&self) -> Option<&dyn Standing> {
        self.service.needs_sign_in().then_some(self)
    }
}

#[async_trait]
impl Standing for AuthSource {
    async fn permit(&self, sso: &SsoSignIn, id: &str, for_us: TsUs) -> Result<Permit, ApiError> {
        self.service.permit(sso, id, for_us).await
    }

    async fn end(&self, permit: &str) -> Result<(), ApiError> {
        self.service.end(permit).await
    }
}

#[async_trait]
impl Editor for AuthSource {
    async fn create(&self, owner: &Owner, new: NewAccount) -> Result<Account, ApiError> {
        let mut body = Map::new();
        body.insert("exchange".to_owned(), new.exchange.trim().to_lowercase().into());
        if let Some(label) = new.label.as_deref().map(str::trim).filter(|label| !label.is_empty()) {
            body.insert("label".to_owned(), label.into());
        }
        put(&mut body, "api_key", &new.keys.api_key);
        put(&mut body, "api_secret", &new.keys.secret);
        if let Some(password) = &new.keys.password {
            put(&mut body, "passphrase", password);
        }
        if let Some(sub_account) = &new.keys.sub_account {
            put(&mut body, "sub_account", sub_account);
        }
        body.insert("read_only".to_owned(), new.read_only.into());
        let named = Some(new.keys.sub_account.is_some());
        kept(&self.call(owner, Method::POST, &[], Some(body), &[(409, NAME_TAKEN)]).await?, named)
    }

    async fn update(&self, owner: &Owner, id: &str, edit: Edit) -> Result<Account, ApiError> {
        let mut body = Map::new();
        if let Some(label) = &edit.label {
            body.insert("label".to_owned(), label.trim().into());
        }
        if let Some((api_key, secret)) = &edit.keys {
            put(&mut body, "api_key", api_key);
            put(&mut body, "api_secret", secret);
        }
        if let Some(password) = &edit.password {
            put(&mut body, "passphrase", password);
        }
        if let Some(sub_account) = &edit.sub_account {
            put(&mut body, "sub_account", sub_account);
        }
        if let Some(read_only) = edit.read_only {
            body.insert("read_only".to_owned(), read_only.into());
        }
        if let Some(read_key) = &edit.read_key {
            // Empty text takes the key away.
            let none = Secret::from("");
            let part = |part: fn(&super::ExchangeKeys) -> Option<&Secret>| read_key.as_ref().and_then(part);
            put(&mut body, "api_key_ro", part(|keys| Some(&keys.api_key)).unwrap_or(&none));
            put(&mut body, "api_secret_ro", part(|keys| Some(&keys.secret)).unwrap_or(&none));
            put(&mut body, "passphrase_ro", part(|keys| keys.password.as_ref()).unwrap_or(&none));
        }
        let say: Say = &[(404, NOT_OWN), (409, NAME_TAKEN)];
        let named = edit.sub_account.as_ref().map(|name| !name.is_empty());
        kept(&self.call(owner, Method::PATCH, &[id], Some(body), say).await?, named)
    }

    async fn remove(&self, owner: &Owner, id: &str) -> Result<(), ApiError> {
        self.call(owner, Method::DELETE, &[id], None, &[(404, NOT_OWN)]).await.map(drop)
    }
}

#[async_trait]
impl Sharing for AuthSource {
    async fn grants(&self, owner: &Owner, id: &str) -> Result<Vec<Grant>, ApiError> {
        let say: Say = &[(403, NOT_OWN), (404, NOT_OWN)];
        let answer = self.call(owner, Method::GET, &[id, "grants"], None, say).await?;
        let grant = |row: &Value| {
            Some(Grant {
                id: text(row, "id")?,
                email: text(row, "grantee_email"),
                access_level: access_level(row)?,
                created_ts_us: created(row),
            })
        };
        Ok(answer.as_array().into_iter().flatten().filter_map(grant).collect())
    }

    async fn share(&self, owner: &Owner, id: &str, email: &str, access: AccessLevel) -> Result<Grant, ApiError> {
        let mut body = Map::new();
        body.insert("grantee_email".to_owned(), email.trim().into());
        body.insert("access_level".to_owned(), json!(access));
        let say: Say = &[(403, NOT_OWN), (404, "No MarketMaker user signs in with this email.")];
        let row = self.call(owner, Method::POST, &[id, "grants"], Some(body), say).await?;
        let Some(id) = text(&row, "id") else {
            return Err(ApiError::with(
                ErrorCode::UpstreamUnavailable,
                "The accounts service gave no id of the access. Open the account again to see who has it.",
            ));
        };
        Ok(Grant {
            id,
            email: text(&row, "grantee_email").or_else(|| Some(email.trim().to_owned())),
            access_level: access_level(&row).unwrap_or(access),
            created_ts_us: created(&row),
        })
    }

    async fn revoke(&self, owner: &Owner, id: &str, grant_id: &str) -> Result<(), ApiError> {
        let say: Say = &[(403, NOT_OWN), (404, "This person no longer has access.")];
        self.call(owner, Method::DELETE, &[id, "grants", grant_id], None, say).await.map(drop)
    }
}

fn put(body: &mut Map<String, Value>, field: &str, secret: &Secret) {
    body.insert(field.to_owned(), secret.expose().into());
}

/// The account in the answer to a change. The person who changed it owns it.
/// The service names a sub-account in the list alone: `named` is what the change itself tells about it.
fn kept(row: &Value, named: Option<bool>) -> Result<Account, ApiError> {
    let account = account(row).ok_or_else(|| {
        ApiError::with(
            ErrorCode::UpstreamUnavailable,
            "The accounts service kept the change but did not describe the account. Reload the list.",
        )
    })?;
    Ok(Account {
        access_level: account.access_level.or(Some(AccessLevel::Trade)),
        shared: false,
        has_sub_account: account.has_sub_account.or(named),
        ..account
    })
}

/// `None`: the row does not say which account it is.
fn account(row: &Value) -> Option<Account> {
    let is_true = |field: &str| row.get(field).and_then(Value::as_bool);
    Some(Account {
        id: text(row, "id")?,
        exchange: text(row, "exchange")?,
        label: text(row, "label"),
        read_only: is_true("read_only") == Some(true),
        access_level: access_level(row),
        shared: is_true("shared") == Some(true),
        source: None,
        key_suffix: text(row, "api_key_suffix").map(|suffix| {
            let skipped = suffix.chars().count().saturating_sub(SUFFIX_CHARS);
            suffix.chars().skip(skipped).collect()
        }),
        has_read_key: is_true("has_ro_keys"),
        has_sub_account: is_true("has_sub_account"),
        created_ts_us: created(row),
    })
}

/// Blank text counts as missing.
fn text(row: &Value, field: &str) -> Option<String> {
    let text = row.get(field)?.as_str()?;
    (!text.trim().is_empty()).then(|| text.to_owned())
}

fn access_level(row: &Value) -> Option<AccessLevel> {
    serde_json::from_value(row.get("access_level")?.clone()).ok()
}

fn created(row: &Value) -> Option<i64> {
    parse_iso(row.get("created_at")?.as_str()?)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::body::Bytes;
    use axum::http::{HeaderMap, StatusCode, Uri};
    use tokio::net::TcpListener;

    use super::super::SsoSignIn;
    use super::*;

    /// What the service was asked: method, path with query, sign-in and body.
    type Asked = Arc<Mutex<Vec<(String, String, String, Value)>>>;

    /// A service that gives every request the same answer.
    async fn service(status: u16, answer: &'static str) -> (AuthSource, Asked) {
        let asked = Asked::default();
        let log = Arc::clone(&asked);
        let handler = move |method: axum::http::Method, uri: Uri, headers: HeaderMap, body: Bytes| {
            let sign_in = headers.get("authorization").and_then(|value| value.to_str().ok()).unwrap_or_default();
            let body = serde_json::from_slice(&body).unwrap_or_default();
            log.lock().unwrap().push((method.to_string(), uri.to_string(), sign_in.to_owned(), body));
            async move { (StatusCode::from_u16(status).unwrap(), [("location", "/elsewhere")], answer) }
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, Router::new().fallback(handler)).await });
        (source(&format!("http://{address}/base")).unwrap(), asked)
    }

    fn source(url: &str) -> Result<AuthSource, String> {
        AuthSource::new(url, &ServiceSettings::read(&HashMap::new()))
    }

    fn owner() -> Owner {
        let sso = SsoSignIn::new("person", "sign-in".into());
        Owner { id: "local".to_owned(), sso: Some(sso) }
    }

    fn keys() -> super::super::ExchangeKeys {
        super::super::ExchangeKeys::new("the-key".into(), "the-secret".into(), None).unwrap()
    }

    const ROW: &str = r#"{"id":"c1","exchange":"okx","label":" ","api_key_suffix":"0123456789",
        "has_ro_keys":true,"created_at":"2026-12-01T00:00:00Z","shared":true}"#;

    #[tokio::test]
    async fn sends_the_change_with_the_sign_in_of_the_caller() {
        let (source, asked) = service(200, ROW).await;
        let new =
            NewAccount { exchange: " OKX ".to_owned(), label: Some(" ".to_owned()), keys: keys(), read_only: true };
        let account = source.create(&owner(), new).await.unwrap();
        assert_eq!((account.id.as_str(), account.label, account.shared), ("c1", None, false));
        assert_eq!((account.access_level, account.has_read_key), (Some(AccessLevel::Trade), Some(true)));
        assert_eq!(account.key_suffix.as_deref(), Some("23456789"));
        assert_eq!(account.created_ts_us, Some(1_796_083_200_000_000));
        let edit = Edit { label: Some(" ".to_owned()), read_key: Some(None), ..Edit::default() };
        source.update(&owner(), "a/b?c", edit).await.unwrap();
        source.revoke(&owner(), "c1", "g 1").await.unwrap();
        let asked = asked.lock().unwrap();
        let body = json!({"exchange":"okx","api_key":"the-key","api_secret":"the-secret","read_only":true});
        let sign_in = "Bearer sign-in".to_owned();
        assert_eq!(asked[0], ("POST".to_owned(), "/base/api/v1/me/exchanges".to_owned(), sign_in, body));
        assert_eq!(asked[1].1, "/base/api/v1/me/exchanges/a%2Fb%3Fc");
        assert_eq!(asked[1].3, json!({"label":"","api_key_ro":"","api_secret_ro":"","passphrase_ro":""}));
        assert_eq!((asked[2].0.as_str(), asked[2].1.as_str()), ("DELETE", "/base/api/v1/me/exchanges/c1/grants/g%201"));
    }

    #[tokio::test]
    async fn keeps_a_sub_account_there_and_never_repeats_it() {
        let new = |name: &str| NewAccount {
            exchange: "cex".to_owned(),
            label: None,
            keys: keys().with_sub_account(Some(name.into())),
            read_only: false,
        };
        let edit = |name: &str| Edit { sub_account: Some(name.into()), ..Edit::default() };
        let (source, asked) = service(200, ROW).await;
        assert_eq!(source.create(&owner(), new(" desk ")).await.unwrap().has_sub_account, Some(true));
        assert_eq!(source.create(&owner(), new(" ")).await.unwrap().has_sub_account, Some(false));
        assert_eq!(source.update(&owner(), "c1", edit(" desk ")).await.unwrap().has_sub_account, Some(true));
        assert_eq!(source.update(&owner(), "c1", edit("")).await.unwrap().has_sub_account, Some(false));
        assert_eq!(source.update(&owner(), "c1", Edit::default()).await.unwrap().has_sub_account, None);
        let sent: Vec<_> = asked.lock().unwrap().iter().map(|asked| asked.3.get("sub_account").cloned()).collect();
        assert_eq!(sent, [Some(json!("desk")), None, Some(json!("desk")), Some(json!("")), None]);
        let (source, _) = service(400, r#"{"error":"no sub-account desk here"}"#).await;
        let error = source.create(&owner(), new("desk")).await.unwrap_err();
        assert_eq!(error.message, "The accounts service refused the change.");
    }

    #[tokio::test]
    async fn an_id_cannot_lead_to_another_address() {
        let (source, asked) = service(200, "").await;
        for id in ["", ".", ".."] {
            assert_eq!(source.remove(&owner(), id).await.unwrap_err().code, ErrorCode::NotFound);
            assert_eq!(source.revoke(&owner(), "c1", id).await.unwrap_err().code, ErrorCode::NotFound);
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_redirect_does_not_get_the_keys() {
        let (source, asked) = service(307, "").await;
        let new = NewAccount { exchange: "okx".to_owned(), label: None, keys: keys(), read_only: false };
        let error = source.create(&owner(), new).await.unwrap_err();
        assert_eq!(error.message, "The accounts service answered 307. Try again in a minute.");
        assert_eq!(asked.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn needs_a_sign_in_and_a_service_that_answers() {
        let source = source("http://127.0.0.1:1").unwrap();
        let without = Owner { id: "local".to_owned(), sso: None };
        assert!(!source.accepts(&without));
        assert_eq!(source.remove(&without, "c1").await.unwrap_err().code, ErrorCode::Unauthorized);
        assert_eq!(source.list(&owner()).await.unwrap_err().message, "The accounts service answered 503.");
        assert!(self::source("mailto:somebody").is_err() && self::source("nowhere").is_err());
    }

    #[tokio::test]
    async fn keys_are_for_the_exchange_of_the_account() {
        const NAMED: &str =
            r#"{"exchange":"okx","api_key":"the-key","api_secret":"the-secret","access_level":"trade"}"#;
        const UNNAMED: &str = r#"{"api_key":"the-key","api_secret":"the-secret","access_level":"trade"}"#;
        let source = async |answer| {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, Router::new().fallback(async move || answer)).await });
            let vars = [("AUTH_INTERNAL_URL", url.clone()), ("AUTH_INTERNAL_SECRET", "of-the-server".to_owned())];
            let settings = ServiceSettings::read(&vars.map(|(name, value)| (name.to_owned(), value)).into());
            AuthSource::new(&url, &settings).unwrap()
        };
        let named = source(NAMED).await;
        assert_eq!(named.resolve(&owner(), "c1", AccessLevel::Trade, "okx").await.unwrap(), keys());
        // Kept keys are compared too.
        let elsewhere = named.resolve(&owner(), "c1", AccessLevel::Trade, "bybit").await.unwrap_err();
        let said = (elsewhere.code, elsewhere.message.as_str());
        assert_eq!(said, (ErrorCode::BadRequest, "this account is of okx"));
        // An older service does not name the exchange.
        let unnamed = source(UNNAMED).await;
        assert_eq!(unnamed.resolve(&owner(), "c1", AccessLevel::Trade, "bybit").await.unwrap(), keys());
    }

    #[tokio::test]
    async fn lists_what_has_an_id() {
        let (source, _) =
            service(200, r#"{"accounts":[{"id":"c1","exchange":"okx","access_level":"read"},{"id":"x"}]}"#).await;
        let accounts = source.list(&owner()).await.unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!((accounts[0].access_level, accounts[0].read_only), (Some(AccessLevel::Read), false));
        let (source, _) = service(403, "").await;
        assert_eq!(source.list(&owner()).await.unwrap_err().code, ErrorCode::Unauthorized);
    }

    #[test]
    fn a_refusal_never_repeats_a_key() {
        let said =
            |status, reason: &str| refusal(status, &json!({ "error": reason }), &[(409, NAME_TAKEN)], &["shh", ""]);
        assert_eq!(said(400, " exchange is not supported ").message, "exchange is not supported");
        assert_eq!(said(409, "duplicate").message, NAME_TAKEN);
        assert_eq!(said(401, "expired").code, ErrorCode::Unauthorized);
        assert_eq!(said(500, "trace").message, "The accounts service answered 500. Try again in a minute.");
        for reason in ["", "bad value: shh", "bad abcdefgh12345678", &"a".repeat(32), &"no ".repeat(100)] {
            let error = said(422, reason);
            assert_eq!(error.message, "The accounts service refused the change.", "{reason}");
            assert_eq!(error.code, ErrorCode::BadRequest);
        }
    }
}

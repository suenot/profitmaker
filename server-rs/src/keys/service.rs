//! The service that gives out the keys of auth.marketmaker.cc accounts to servers with its secret.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use futures_util::FutureExt;
use futures_util::future::{BoxFuture, Shared};
use reqwest::header::CONTENT_TYPE;
use reqwest::{Client, Url};
use serde_json::{Value, json};

use super::auth::{SIGN_IN_AGAIN, TIMEOUT, safe_words};
use super::{ExchangeKeys, SsoSignIn};
use crate::contract::{AccessLevel, ApiError, ErrorCode};
use crate::secret::Secret;

const DEFAULT_URL: &str = "https://auth.marketmaker.cc";
/// How long keys taken back at the service keep working here.
const KEPT_FOR: Duration = Duration::from_secs(60);
const MAX_KEPT: usize = 500;

const MISCONFIGURED: &str = "central account credentials are misconfigured on this server";
const GRANT_OVER: &str = "The permission to use this account without a sign-in is over.";

/// Where the keys come from, in the settings of the server.
#[derive(Clone, Debug)]
pub struct ServiceSettings {
    url: String,
    secret: Option<Secret>,
    /// The service gives keys only together with the sign-in of the person.
    needs_sign_in: bool,
}

impl ServiceSettings {
    pub fn read(vars: &HashMap<String, String>) -> Self {
        let text = |name: &str| vars.get(name).map(|text| text.trim()).filter(|text| !text.is_empty());
        let secret = |name: &str| text(name).map(Secret::from);
        match text("EXCHANGE_KEYS_URL") {
            // The secret of auth is never sent to another service.
            Some(url) => Self { url: url.to_owned(), secret: secret("EXCHANGE_KEYS_SECRET"), needs_sign_in: true },
            None => Self {
                url: text("AUTH_INTERNAL_URL").unwrap_or(DEFAULT_URL).to_owned(),
                secret: secret("AUTH_INTERNAL_SECRET"),
                needs_sign_in: false,
            },
        }
    }
}

/// Whose keys, of which account, for what.
type Wanted = (String, String, AccessLevel);

type Asking = Shared<BoxFuture<'static, Result<ExchangeKeys, ApiError>>>;

struct Kept {
    keys: ExchangeKeys,
    since: Instant,
}

/// A request on its way. Callers with the same sign-in wait for it together.
#[derive(Clone)]
struct Flight {
    token: Secret,
    since: Instant,
    answer: Asking,
}

#[derive(Default)]
struct Cache {
    kept: HashMap<Wanted, Kept>,
    flights: HashMap<Wanted, Flight>,
}

pub struct KeyService {
    address: Url,
    secret: Option<Secret>,
    needs_sign_in: bool,
    client: Client,
    cache: Mutex<Cache>,
}

impl KeyService {
    pub fn new(settings: &ServiceSettings, client: Client) -> Result<Self, String> {
        let bad_url = || format!("the address of the key service is not a web address: {}", settings.url);
        let mut address = Url::parse(&settings.url).map_err(|_| bad_url())?;
        let path = ["api", "v1", "internal", "exchange-credentials"];
        address.path_segments_mut().map_err(|()| bad_url())?.pop_if_empty().extend(path);
        let ServiceSettings { secret, needs_sign_in, .. } = settings.clone();
        Ok(Self { address, secret, needs_sign_in, client, cache: Mutex::default() })
    }

    pub async fn keys(&self, sso: &SsoSignIn, id: &str, want: AccessLevel) -> Result<ExchangeKeys, ApiError> {
        let Some(secret) = &self.secret else {
            let reason = "central account credentials are not configured on this server";
            return Err(ApiError::with(ErrorCode::UpstreamUnavailable, reason));
        };
        let wanted = (sso.user_id.clone(), id.to_owned(), want);
        let flight = {
            let mut cache = self.cache();
            if let Some(kept) = cache.kept.get(&wanted).filter(|kept| kept.since.elapsed() < KEPT_FOR) {
                return Ok(kept.keys.clone());
            }
            // One that everybody left behind is not worth waiting for.
            let joined = cache.flights.get(&wanted);
            match joined.filter(|flight| flight.token == sso.token && flight.since.elapsed() < TIMEOUT) {
                Some(flight) => flight.clone(),
                None => {
                    let request = Request {
                        client: self.client.clone(),
                        address: self.address.clone(),
                        secret: secret.clone(),
                        user_id: sso.user_id.clone(),
                        token: self.needs_sign_in.then(|| sso.token.clone()),
                        id: id.to_owned(),
                    };
                    let answer = async move { request.keys(want).await }.boxed().shared();
                    let flight = Flight { token: sso.token.clone(), since: Instant::now(), answer };
                    cache.flights.insert(wanted.clone(), flight.clone());
                    flight
                }
            }
        };
        let answer = flight.answer.clone().await;
        let mut cache = self.cache();
        // Another request has taken its place, or the account changed meanwhile: these keys may be old.
        if cache.flights.get(&wanted).is_some_and(|current| current.answer.ptr_eq(&flight.answer)) {
            cache.flights.remove(&wanted);
            if let Ok(keys) = &answer {
                cache.keep(wanted, keys.clone());
            }
        }
        answer
    }

    /// The account changed, or the exchange refused its keys.
    pub fn forget(&self, id: &str) {
        let mut cache = self.cache();
        cache.kept.retain(|(_, account, _), _| account != id);
        cache.flights.retain(|(_, account, _), _| account != id);
    }

    /// Drops keys that nobody asked for again.
    pub fn sweep(&self) {
        self.cache().sweep();
    }

    fn cache(&self) -> MutexGuard<'_, Cache> {
        self.cache.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Cache {
    fn keep(&mut self, wanted: Wanted, keys: ExchangeKeys) {
        if self.kept.len() >= MAX_KEPT {
            self.sweep();
        }
        while self.kept.len() >= MAX_KEPT
            && let Some(oldest) = self.kept.iter().min_by_key(|(_, kept)| kept.since).map(|(wanted, _)| wanted.clone())
        {
            self.kept.remove(&oldest);
        }
        self.kept.insert(wanted, Kept { keys, since: Instant::now() });
    }

    fn sweep(&mut self) {
        self.kept.retain(|_, kept| kept.since.elapsed() < KEPT_FOR);
        self.flights.retain(|_, flight| flight.since.elapsed() < TIMEOUT);
    }
}

/// What the service needs to know to give out keys.
struct Request {
    client: Client,
    address: Url,
    secret: Secret,
    user_id: String,
    token: Option<Secret>,
    id: String,
}

impl Request {
    /// An account without a key pair for reading is read with the one that trades, if this person may trade.
    async fn keys(&self, want: AccessLevel) -> Result<ExchangeKeys, ApiError> {
        let refused = match self.ask(want).await {
            Err(error) if want == AccessLevel::Read && error.code == ErrorCode::Forbidden => error,
            answer => return answer,
        };
        match self.ask(AccessLevel::Trade).await {
            Err(error) if error.code == ErrorCode::Forbidden => Err(refused),
            answer => answer,
        }
    }

    async fn ask(&self, want: AccessLevel) -> Result<ExchangeKeys, ApiError> {
        let unavailable = |reason: &str| ApiError::with(ErrorCode::UpstreamUnavailable, reason);
        let mut body = json!({ "credential_id": self.id, "requester_user_id": self.user_id, "want": want });
        if let Some(token) = &self.token {
            body["user_token"] = token.expose().into();
        }
        let request = self.client.post(self.address.clone()).header("X-Internal-Secret", self.secret.expose());
        let answer = async {
            let response = request.header(CONTENT_TYPE, "application/json").body(body.to_string()).send().await?;
            Ok::<_, reqwest::Error>((response.status().as_u16(), response.text().await?))
        };
        let (status, text) = answer.await.map_err(|error| {
            tracing::warn!("key service: {}", error.without_url());
            unavailable("auth service is unreachable")
        })?;
        let answer: Value = serde_json::from_str(&text).unwrap_or_default();
        if !(200..300).contains(&status) {
            let said = answer.get("error").and_then(Value::as_str).unwrap_or_default();
            let secrets: Vec<_> = [Some(&self.secret), self.token.as_ref()].into_iter().flatten().collect();
            let secrets: Vec<_> = secrets.into_iter().map(Secret::expose).collect();
            return Err(refusal(status, safe_words(said, &secrets).as_deref()));
        }

        let text = |field: &str| answer.get(field).and_then(Value::as_str).unwrap_or_default();
        let password = Some(text("passphrase").into());
        let keys = ExchangeKeys::new(text("api_key").into(), text("api_secret").into(), password)
            .map_err(|_| unavailable("auth returned an incomplete credential"))?;
        let given_to_read = match answer.get("access_level").and_then(Value::as_str) {
            Some(level) => level != "trade",
            None => want == AccessLevel::Read,
        };
        let read_only = answer.get("read_only").and_then(Value::as_bool).unwrap_or(given_to_read);
        if want == AccessLevel::Trade && (given_to_read || read_only) {
            return Err(ApiError::with(ErrorCode::Forbidden, "account is read-only; trading is not permitted"));
        }
        Ok(keys)
    }
}

fn refusal(status: u16, said: Option<&str>) -> ApiError {
    let (code, reason) = match (status, said) {
        (401 | 410 | 503, _) | (403, Some("client address not allowed" | "https required")) => {
            (ErrorCode::UpstreamUnavailable, MISCONFIGURED)
        }
        (403, Some("user token invalid")) => (ErrorCode::Unauthorized, SIGN_IN_AGAIN),
        (403, Some("standing grant invalid" | "standing grant expired")) => (ErrorCode::Unauthorized, GRANT_OVER),
        (403, said) => {
            (ErrorCode::Forbidden, said.unwrap_or("not permitted for this account at the requested access level"))
        }
        (404, _) => (ErrorCode::NotFound, "exchange account not found"),
        (429, _) => (ErrorCode::UpstreamUnavailable, "Too many account requests right now. Try again in a minute."),
        (400 | 422, said) => (ErrorCode::BadRequest, said.unwrap_or("credential fetch failed")),
        (_, said) => (ErrorCode::UpstreamUnavailable, said.unwrap_or("credential fetch failed")),
    };
    ApiError::with(code, reason)
}

#[cfg(test)]
mod tests;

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
use super::{ExchangeKeys, Permit, Proof, SsoSignIn};
use crate::contract::{AccessLevel, ApiError, ErrorCode, TsUs};
use crate::secret::Secret;

const DEFAULT_URL: &str = "https://auth.marketmaker.cc";
/// How long keys taken back at the service keep working here.
const KEPT_FOR: Duration = Duration::from_secs(60);
const MAX_KEPT: usize = 500;

const MISCONFIGURED: &str = "central account credentials are misconfigured on this server";
const PERMIT_OVER: &str = "The permission to use this account without a sign-in is over.";
const NO_PERMITS: &str = "The key service lets no order fire while its owner is signed out.";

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

/// What the service gave for an account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Given {
    pub keys: ExchangeKeys,
    /// The exchange of the account, if the service names it.
    pub exchange: Option<String>,
}

type Asking = Shared<BoxFuture<'static, Result<Given, ApiError>>>;

struct Kept {
    given: Given,
    since: Instant,
}

/// A request on its way. Callers with the same sign-in wait for it together.
#[derive(Clone)]
struct Flight {
    proof: Option<Proof>,
    since: Instant,
    answer: Asking,
}

#[derive(Default)]
struct Cache {
    kept: HashMap<Wanted, Kept>,
    flights: HashMap<Wanted, Flight>,
}

pub struct KeyService {
    /// `None`: this server has no secret to open it with.
    door: Option<Door>,
    needs_sign_in: bool,
    cache: Mutex<Cache>,
}

impl KeyService {
    pub fn new(settings: &ServiceSettings, client: Client) -> Result<Self, String> {
        let bad_url = || format!("the address of the key service is not a web address: {}", settings.url);
        let mut address = Url::parse(&settings.url).map_err(|_| bad_url())?;
        address.path_segments_mut().map_err(|()| bad_url())?.pop_if_empty().extend(["api", "v1", "internal"]);
        let door = settings.secret.clone().map(|secret| Door { client, address, secret });
        Ok(Self { door, needs_sign_in: settings.needs_sign_in, cache: Mutex::default() })
    }

    /// The service gives keys only together with the sign-in of the person, or with a permission.
    pub fn needs_sign_in(&self) -> bool {
        self.needs_sign_in
    }

    fn door(&self) -> Result<&Door, ApiError> {
        self.door.as_ref().ok_or_else(|| unavailable("central account credentials are not configured on this server"))
    }

    /// Asks for a permission to trade with this account while its person is signed out.
    pub async fn permit(&self, sso: &SsoSignIn, id: &str, for_us: TsUs) -> Result<Permit, ApiError> {
        let token = sso.token()?;
        let body = json!({
            "credential_id": id,
            "requester_user_id": sso.user_id,
            "ttl_us": for_us,
            "user_token": token.expose(),
        });
        let answer = self.door()?.ask(&["standing-grants"], &body, Some(token)).await?;
        if !answer.is_ok() {
            return Err(answer.no_permit());
        }
        let given = |answer: &Value| {
            let permit = answer.get("grant_id")?.as_str().filter(|id| !id.is_empty())?;
            Some(Permit { id: permit.to_owned(), until_us: answer.get("expires_ts_us")?.as_i64()? })
        };
        given(&answer.body).ok_or_else(|| unavailable("the key service answered with no permission"))
    }

    /// Gives a permission back. One that is over already is no error.
    pub async fn end(&self, permit: &str) -> Result<(), ApiError> {
        let answer = self.door()?.ask(&["standing-grants", "revoke"], &json!({ "grant_id": permit }), None).await?;
        if answer.is_ok() { Ok(()) } else { Err(answer.no_permit()) }
    }

    pub async fn keys(&self, sso: &SsoSignIn, id: &str, want: AccessLevel) -> Result<Given, ApiError> {
        let door = self.door()?;
        let wanted = (sso.user_id.clone(), id.to_owned(), want);
        let flight = {
            let mut cache = self.cache();
            if let Some(kept) = cache.kept.get(&wanted).filter(|kept| kept.since.elapsed() < KEPT_FOR) {
                return Ok(kept.given.clone());
            }
            // One that everybody left behind is not worth waiting for.
            let joined = cache.flights.get(&wanted);
            match joined.filter(|flight| flight.proof == sso.proof && flight.since.elapsed() < TIMEOUT) {
                Some(flight) => flight.clone(),
                None => {
                    let request = Request {
                        door: door.clone(),
                        user_id: sso.user_id.clone(),
                        proof: sso.proof.clone().filter(|_| self.needs_sign_in),
                        id: id.to_owned(),
                    };
                    let answer = async move { request.keys(want).await }.boxed().shared();
                    let flight = Flight { proof: sso.proof.clone(), since: Instant::now(), answer };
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
            if let Ok(given) = &answer {
                cache.keep(wanted, given.clone());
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
    fn keep(&mut self, wanted: Wanted, given: Given) {
        if self.kept.len() >= MAX_KEPT {
            self.sweep();
        }
        while self.kept.len() >= MAX_KEPT
            && let Some(oldest) = self.kept.iter().min_by_key(|(_, kept)| kept.since).map(|(wanted, _)| wanted.clone())
        {
            self.kept.remove(&oldest);
        }
        self.kept.insert(wanted, Kept { given, since: Instant::now() });
    }

    fn sweep(&mut self) {
        self.kept.retain(|_, kept| kept.since.elapsed() < KEPT_FOR);
        self.flights.retain(|_, flight| flight.since.elapsed() < TIMEOUT);
    }
}

/// The calls of the service that are for servers alone.
#[derive(Clone)]
struct Door {
    client: Client,
    address: Url,
    secret: Secret,
}

struct Answered {
    status: u16,
    body: Value,
    /// Why the service refused, in its own words.
    said: Option<String>,
}

impl Door {
    /// `token` is the sign-in in the body, if there is one: the service must not repeat it.
    async fn ask(&self, call: &[&str], body: &Value, token: Option<&Secret>) -> Result<Answered, ApiError> {
        let mut address = self.address.clone();
        if let Ok(mut path) = address.path_segments_mut() {
            path.extend(call);
        }
        let request = self.client.post(address).header("X-Internal-Secret", self.secret.expose());
        let answer = async {
            let response = request.header(CONTENT_TYPE, "application/json").body(body.to_string()).send().await?;
            Ok::<_, reqwest::Error>((response.status().as_u16(), response.text().await?))
        };
        let (status, text) = answer.await.map_err(|error| {
            tracing::warn!("key service: {}", error.without_url());
            unavailable("auth service is unreachable")
        })?;
        let body: Value = serde_json::from_str(&text).unwrap_or_default();
        let said = body.get("error").and_then(Value::as_str).unwrap_or_default();
        let secrets: Vec<_> = [Some(&self.secret), token].into_iter().flatten().map(Secret::expose).collect();
        let said = safe_words(said, &secrets);
        Ok(Answered { status, body, said })
    }
}

impl Answered {
    fn is_ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// Why there is no permission. A service without them does not know the call at all.
    fn no_permit(&self) -> ApiError {
        match (self.status, self.said.as_deref()) {
            (404, said) if said != Some("credentials not found") => ApiError::with(ErrorCode::Forbidden, NO_PERMITS),
            (status, said) => refusal(status, said),
        }
    }
}

/// What the service needs to know to give out keys.
struct Request {
    door: Door,
    user_id: String,
    proof: Option<Proof>,
    id: String,
}

impl Request {
    /// An account without a key pair for reading is read with the one that trades, if this person may trade.
    async fn keys(&self, want: AccessLevel) -> Result<Given, ApiError> {
        let refused = match self.ask(want).await {
            Err(error) if want == AccessLevel::Read && error.code == ErrorCode::Forbidden => error,
            answer => return answer,
        };
        match self.ask(AccessLevel::Trade).await {
            Err(error) if error.code == ErrorCode::Forbidden => Err(refused),
            answer => answer,
        }
    }

    async fn ask(&self, want: AccessLevel) -> Result<Given, ApiError> {
        let mut body = json!({ "credential_id": self.id, "requester_user_id": self.user_id, "want": want });
        let mut token = None;
        match &self.proof {
            Some(Proof::Token(sign_in)) => {
                body["user_token"] = sign_in.expose().into();
                token = Some(sign_in);
            }
            Some(Proof::Permit(id)) => body["grant_id"] = id.as_str().into(),
            None => {}
        }
        let answered = self.door.ask(&["exchange-credentials"], &body, token).await?;
        if !answered.is_ok() {
            return Err(refusal(answered.status, answered.said.as_deref()));
        }

        let answer = answered.body;
        let text = |field: &str| answer.get(field).and_then(Value::as_str).unwrap_or_default();
        let password = Some(text("passphrase").into());
        let keys = ExchangeKeys::new(text("api_key").into(), text("api_secret").into(), password)
            .map_err(|_| unavailable("auth returned an incomplete credential"))?
            .with_sub_account(Some(text("sub_account").into()));
        let given_to_read = match answer.get("access_level").and_then(Value::as_str) {
            Some(level) => level != "trade",
            None => want == AccessLevel::Read,
        };
        let read_only = answer.get("read_only").and_then(Value::as_bool).unwrap_or(given_to_read);
        if want == AccessLevel::Trade && (given_to_read || read_only) {
            return Err(ApiError::with(ErrorCode::Forbidden, "account is read-only; trading is not permitted"));
        }
        let exchange = Some(text("exchange")).filter(|exchange| !exchange.is_empty()).map(str::to_owned);
        Ok(Given { keys, exchange })
    }
}

fn unavailable(reason: &str) -> ApiError {
    ApiError::with(ErrorCode::UpstreamUnavailable, reason)
}

fn refusal(status: u16, said: Option<&str>) -> ApiError {
    let (code, reason) = match (status, said) {
        (401 | 410 | 503, _) | (403, Some("client address not allowed" | "https required")) => {
            (ErrorCode::UpstreamUnavailable, MISCONFIGURED)
        }
        (403, Some("user token invalid")) => (ErrorCode::Unauthorized, SIGN_IN_AGAIN),
        (403, Some("standing grant invalid" | "standing grant expired")) => (ErrorCode::Unauthorized, PERMIT_OVER),
        (403, Some("standing grants are turned off")) => (ErrorCode::Forbidden, NO_PERMITS),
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

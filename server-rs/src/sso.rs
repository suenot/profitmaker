//! Sign-in through auth.marketmaker.cc: checks its RS256 tokens against its published keys.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde::Deserialize;
use serde_json::Value;

use crate::config::SsoSettings;
use crate::contract::TsUs;
use crate::time::{SECOND, now_us};

const KEYS_LIVE: Duration = Duration::from_secs(600);
/// A token with an unknown key makes the server ask for the keys again, but not more often than this.
const KEYS_RETRY: Duration = Duration::from_secs(30);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);

/// Who a valid token speaks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claims {
    pub user_id: String,
    pub email: String,
    pub username: Option<String>,
    /// A role of the token covers the modules of this server.
    pub manages_modules: bool,
}

type PublicKey = RsaPublicKeyComponents<Vec<u8>>;

#[derive(Default)]
struct Keys {
    by_id: HashMap<String, Arc<PublicKey>>,
    loaded_at: Option<Instant>,
    tried_at: Option<Instant>,
}

impl Keys {
    /// A token that names no key fits when there is only one.
    fn find(&self, id: Option<&str>) -> Option<Arc<PublicKey>> {
        match id {
            Some(id) => self.by_id.get(id).cloned(),
            None if self.by_id.len() == 1 => self.by_id.values().next().cloned(),
            None => None,
        }
    }
}

pub struct Sso {
    settings: SsoSettings,
    http: reqwest::Client,
    keys: Mutex<Keys>,
    loading: tokio::sync::Mutex<()>,
}

impl Sso {
    pub fn new(settings: SsoSettings) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .build()
            .map_err(|error| format!("cannot set up the client of the auth server: {error}"))?;
        Ok(Self { settings, http, keys: Mutex::default(), loading: tokio::sync::Mutex::default() })
    }

    /// `None`: not a valid token of the auth server.
    pub async fn verify(&self, token: &str) -> Option<Claims> {
        let (signed, signature) = token.rsplit_once('.')?;
        let (header, payload) = signed.split_once('.')?;
        let header = decode_json(header)?;
        if header.get("alg")? != "RS256" {
            return None;
        }
        let claims = claims_of(&decode_json(payload)?, &self.settings, now_us())?;
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        let key = self.key(header.get("kid").and_then(Value::as_str)).await?;
        key.verify(&RSA_PKCS1_2048_8192_SHA256, signed.as_bytes(), &signature).ok()?;
        Some(claims)
    }

    fn keys(&self) -> MutexGuard<'_, Keys> {
        self.keys.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn key(&self, id: Option<&str>) -> Option<Arc<PublicKey>> {
        let (known, fresh) = {
            let keys = self.keys();
            (keys.find(id), keys.loaded_at.is_some_and(|at| at.elapsed() < KEYS_LIVE))
        };
        if known.is_some() && fresh {
            return known;
        }
        // One request loads the keys. The others wait for it only when they have no key at all.
        let _loading = match &known {
            Some(_) => match self.loading.try_lock() {
                Ok(guard) => guard,
                Err(_) => return known,
            },
            None => self.loading.lock().await,
        };
        let may_ask = {
            let mut keys = self.keys();
            if known.is_none() && keys.find(id).is_some() {
                return keys.find(id);
            }
            let may_ask = keys.tried_at.is_none_or(|at| at.elapsed() >= KEYS_RETRY);
            if may_ask {
                keys.tried_at = Some(Instant::now());
            }
            may_ask
        };
        if may_ask {
            match self.fetch().await {
                Ok(by_id) => {
                    let mut keys = self.keys();
                    keys.by_id = by_id;
                    keys.loaded_at = Some(Instant::now());
                }
                Err(error) => tracing::warn!("cannot load the keys of the auth server: {error}"),
            }
        }
        self.keys().find(id)
    }

    async fn fetch(&self) -> Result<HashMap<String, Arc<PublicKey>>, reqwest::Error> {
        let url = format!("{}/.well-known/jwks.json", self.settings.auth_url);
        let body = self.http.get(url).send().await?.error_for_status()?.bytes().await?;
        let keys = public_keys(&body);
        if keys.is_empty() {
            tracing::warn!("the auth server published no RSA key");
        }
        Ok(keys)
    }
}

fn public_keys(jwks: &[u8]) -> HashMap<String, Arc<PublicKey>> {
    #[derive(Deserialize)]
    struct Jwks {
        keys: Vec<Value>,
    }
    let key = |jwk: &Value| {
        let part = |name: &str| URL_SAFE_NO_PAD.decode(jwk.get(name)?.as_str()?).ok();
        let id = jwk.get("kid").and_then(Value::as_str).unwrap_or_default().to_owned();
        (jwk.get("kty")? == "RSA").then_some(())?;
        Some((id, Arc::new(PublicKey { n: part("n")?, e: part("e")? })))
    };
    serde_json::from_slice::<Jwks>(jwks).map(|jwks| jwks.keys.iter().filter_map(key).collect()).unwrap_or_default()
}

fn decode_json(part: &str) -> Option<Value> {
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(part).ok()?).ok()
}

/// When a token that was checked before ends.
pub fn ends_at(token: &str) -> Option<TsUs> {
    let expires = decode_json(token.split('.').nth(1)?)?.get("exp")?.as_f64()?;
    Some((expires * SECOND as f64) as TsUs)
}

fn claims_of(payload: &Value, settings: &SsoSettings, now_us: i64) -> Option<Claims> {
    let text = |name: &str| payload.get(name).and_then(Value::as_str);
    let expires = payload.get("exp")?.as_f64()?;
    if expires * SECOND as f64 <= now_us as f64 {
        return None;
    }
    let roles =
        payload.get("roles").filter(|roles| !roles.is_null()).or_else(|| payload.get("services"))?.as_object()?;
    if let Some(service) = &settings.required_service {
        let role = roles.get(service)?;
        if matches!(role, Value::Null | Value::Bool(false)) || role == "" || role.as_f64() == Some(0.0) {
            return None;
        }
    }
    if settings.verify_issuer {
        let host = settings.auth_url.split("://").last()?;
        text("iss").filter(|issuer| *issuer == host || *issuer == settings.auth_url)?;
    }
    if let Some(expected) = &settings.audience {
        let fits = match payload.get("aud")? {
            Value::Array(all) => all.iter().any(|audience| audience == expected),
            audience => audience == expected,
        };
        fits.then_some(())?;
    }
    let role = roles.get(&settings.modules_service).and_then(Value::as_str);
    Some(Claims {
        user_id: text("sub")?.into(),
        email: text("email")?.into(),
        username: text("username").map(Into::into),
        manages_modules: matches!(role, Some("admin" | "superuser")),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const NOW: i64 = 1_000 * SECOND;

    fn settings() -> SsoSettings {
        SsoSettings {
            auth_url: "https://auth.example.com".into(),
            required_service: None,
            modules_service: "profitmaker".into(),
            verify_issuer: false,
            audience: None,
        }
    }

    fn payload(change: impl FnOnce(&mut Value)) -> Value {
        let mut payload =
            json!({ "sub": "u1", "email": "a@example.com", "exp": 1_001, "roles": { "terminal": "user" } });
        change(&mut payload);
        payload
    }

    #[test]
    fn reads_who_the_token_speaks_for() {
        let claims = claims_of(&payload(|p| p["username"] = json!("alice")), &settings(), NOW).unwrap();
        assert_eq!((claims.user_id.as_str(), claims.username.as_deref()), ("u1", Some("alice")));
        let older = json!({ "sub": "u1", "email": "a@example.com", "exp": 1_001, "services": {} });
        assert!(claims_of(&older, &settings(), NOW).is_some());
    }

    #[test]
    fn refuses_what_is_missing_or_over() {
        for (field, value) in [
            ("exp", json!(1_000)),
            ("exp", json!("1001")),
            ("sub", json!(1)),
            ("email", json!(null)),
            ("roles", json!([])),
        ] {
            assert_eq!(claims_of(&payload(|p| p[field] = value.clone()), &settings(), NOW), None, "{field}: {value}");
        }
    }

    #[test]
    fn checks_service_issuer_and_audience_when_asked_to() {
        let strict = SsoSettings {
            required_service: Some("terminal".into()),
            verify_issuer: true,
            audience: Some("pm".into()),
            ..settings()
        };
        let good = payload(|p| (p["iss"], p["aud"]) = (json!("auth.example.com"), json!(["pm", "other"])));
        assert!(claims_of(&good, &strict, NOW).is_some());
        for (field, value) in
            [("iss", json!("evil.example")), ("aud", json!("other")), ("roles", json!({ "terminal": false }))]
        {
            let mut bad = good.clone();
            bad[field] = value;
            assert_eq!(claims_of(&bad, &strict, NOW), None, "{field}");
        }
    }

    #[test]
    fn only_an_admin_of_the_named_service_manages_modules() {
        let manages =
            |roles: Value| claims_of(&payload(|p| p["roles"] = roles), &settings(), NOW).unwrap().manages_modules;
        assert!(manages(json!({ "profitmaker": "admin" })));
        assert!(manages(json!({ "profitmaker": "superuser" })));
        for roles in
            [json!({}), json!({ "profitmaker": "user" }), json!({ "profitmaker": true }), json!({ "news": "admin" })]
        {
            assert!(!manages(roles.clone()), "{roles}");
        }
    }

    #[tokio::test]
    async fn refuses_other_algorithms_before_it_asks_for_keys() {
        let sso = Sso::new(SsoSettings { auth_url: "http://127.0.0.1:1".into(), ..settings() }).unwrap();
        let encode = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
        let body = encode(json!({ "sub": "u1", "email": "a@example.com", "exp": 9_999_999_999i64, "roles": {} }));
        for alg in ["none", "HS256"] {
            assert_eq!(sso.verify(&format!("{}.{body}.c2ln", encode(json!({ "alg": alg })))).await, None);
        }
        assert!(sso.keys().tried_at.is_none());
        assert_eq!(sso.verify("not-a-token").await, None);
    }
}

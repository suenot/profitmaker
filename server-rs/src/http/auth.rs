//! Sign-in with an email and a password. These routes are older than the contract: a failure
//! answers with `{"error": "<text>"}`.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, State};
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::gate::bearer;
use crate::app::App;
use crate::contract::ApiError;
use crate::db::sessions;
use crate::db::users::{self, Person};
use crate::sign_in::Locked;

const MIN_PASSWORD: usize = 6;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me))
}

struct Refusal {
    status: StatusCode,
    message: String,
    /// In seconds.
    retry_after: Option<u64>,
}

impl Refusal {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), retry_after: None }
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let retry_after = self.retry_after.map(|seconds| [(RETRY_AFTER, seconds.to_string())]);
        (self.status, retry_after, Json(json!({ "error": self.message }))).into_response()
    }
}

impl From<ApiError> for Refusal {
    fn from(error: ApiError) -> Self {
        let status = StatusCode::from_u16(error.code.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self::new(status, error.message)
    }
}

impl From<JsonRejection> for Refusal {
    fn from(rejection: JsonRejection) -> Self {
        Self::new(rejection.status(), rejection.body_text())
    }
}

impl From<Locked> for Refusal {
    fn from(locked: Locked) -> Self {
        let message = "Too many failed login attempts. Try again later.";
        Self { retry_after: Some(locked.seconds()), ..Self::new(StatusCode::TOO_MANY_REQUESTS, message) }
    }
}

type Answer = Result<Json<Value>, Refusal>;

type Body<T> = Result<Json<T>, JsonRejection>;

#[derive(Deserialize)]
struct Registration {
    email: String,
    password: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct Login {
    email: String,
    password: String,
}

async fn register(State(app): State<Arc<App>>, body: Body<Registration>) -> Answer {
    let Json(Registration { email, password, name }) = body?;
    if !app.config.registration_open {
        return Err(Refusal::new(StatusCode::FORBIDDEN, "Registration is disabled on this server"));
    }
    if !is_email(&email) {
        return Err(Refusal::new(StatusCode::BAD_REQUEST, "Invalid email format"));
    }
    // As JavaScript counts, and so the page.
    if password.encode_utf16().count() < MIN_PASSWORD {
        return Err(Refusal::new(StatusCode::BAD_REQUEST, "Password must be at least 6 characters"));
    }
    let taken = || Refusal::new(StatusCode::CONFLICT, "Email already registered");
    let email = email.to_lowercase();
    let wanted = email.clone();
    if app.db.run(move |db| users::by_email(db, &wanted)).await?.is_some() {
        return Err(taken());
    }
    let password_hash = app.passwords.hash(password).await?;
    let token = Uuid::new_v4().to_string();
    let session = token.clone();
    let person = app.db.run(move |db| users::register(db, &email, name.as_deref(), &password_hash, &session)).await?;
    // Somebody else may have taken the email since.
    person.map(|person| signed_in(&person, &token)).ok_or_else(taken)
}

async fn login(
    State(app): State<Arc<App>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Body<Login>,
) -> Answer {
    let Json(Login { email, password }) = body?;
    let email = email.to_lowercase();
    let address = client_address(&headers, peer.ip());
    app.attempts.start(&email, &address)?;
    let wanted = email.clone();
    let (person, hash) = app.db.run(move |db| users::by_email(db, &wanted)).await?.unzip();
    let fits = app.passwords.verify(password, hash).await?;
    let Some(person) = person.filter(|_| fits) else {
        return Err(Refusal::new(StatusCode::UNAUTHORIZED, "Invalid email or password"));
    };
    app.attempts.succeeded(&email, &address);
    let token = Uuid::new_v4().to_string();
    let (user, session) = (person.id.clone(), token.clone());
    app.db.run(move |db| sessions::create(db, &user, &session)).await?;
    Ok(signed_in(&person, &token))
}

async fn logout(State(app): State<Arc<App>>, headers: HeaderMap) -> Answer {
    let token = token(&headers)?;
    app.db.run(move |db| sessions::delete(db, &token)).await?;
    Ok(Json(json!({ "success": true })))
}

async fn me(State(app): State<Arc<App>>, headers: HeaderMap) -> Answer {
    let token = token(&headers)?;
    let person = app.db.run(move |db| sessions::person(db, &token)).await?;
    let person = person.ok_or_else(|| Refusal::new(StatusCode::UNAUTHORIZED, "Invalid or expired session"))?;
    Ok(Json(json!({ "user": person })))
}

fn signed_in(person: &Person, token: &str) -> Json<Value> {
    Json(json!({ "user": person, "token": token }))
}

fn token(headers: &HeaderMap) -> Result<String, Refusal> {
    let refusal = || Refusal::new(StatusCode::UNAUTHORIZED, "Authorization token required");
    bearer(headers).map(str::to_owned).ok_or_else(refusal)
}

/// Something, an at sign, and a host with a dot inside; no spaces.
fn is_email(text: &str) -> bool {
    let Some((name, host)) = text.split_once('@') else { return false };
    let plain = |part: &str| !part.contains(|c: char| c == '@' || c.is_whitespace());
    let has_inner_dot = |host: &[u8]| host.len() > 2 && host[1..host.len() - 1].contains(&b'.');
    !name.is_empty() && plain(name) && plain(host) && has_inner_dot(host.as_bytes())
}

/// Who a login attempt counts against. A client that connects from the internet cannot name
/// another address. A private peer is our own proxy, and its headers carry the client.
fn client_address(headers: &HeaderMap, peer: IpAddr) -> String {
    let named =
        |name: &str| headers.get(name)?.to_str().ok()?.split(',').next().map(str::trim).filter(|s| !s.is_empty());
    let proxied = is_private(peer).then(|| named("x-real-ip").or_else(|| named("x-forwarded-for"))).flatten();
    proxied.map_or_else(|| peer.to_canonical().to_string(), str::to_owned)
}

fn is_private(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_an_email() {
        for good in ["a@b.c", "Ann.Lee+x@mail.example.com", "почта@пример.рф", "a@b..c"] {
            assert!(is_email(good), "{good}");
        }
        for bad in ["", "nobody", "@b.c", "a@", "a@b", "a@.b", "a@b.", "a@@b.c", "a@b@c.d", "a b@c.d", "a@b.c "] {
            assert!(!is_email(bad), "{bad}");
        }
    }

    #[test]
    fn believes_the_headers_of_our_proxy_only() {
        let address = |peer: &str, headers: &[(&'static str, &str)]| {
            let headers = headers.iter().map(|(name, value)| (name.parse().unwrap(), value.parse().unwrap())).collect();
            client_address(&headers, peer.parse().unwrap())
        };
        let forged = [("x-real-ip", "192.0.2.7"), ("x-forwarded-for", "192.0.2.8")];
        assert_eq!(address("203.0.113.5", &forged), "203.0.113.5");
        assert_eq!(address("2001:db8::1", &forged), "2001:db8::1");
        for proxy in
            ["127.0.0.1", "10.0.0.1", "172.18.0.2", "192.168.1.1", "::1", "::ffff:172.18.0.2", "fd00::1", "fe80::1"]
        {
            assert_eq!(address(proxy, &forged), "192.0.2.7", "{proxy}");
        }
        assert_eq!(address("172.18.0.2", &[("x-forwarded-for", " 192.0.2.8 , 10.0.0.1")]), "192.0.2.8");
        assert_eq!(address("172.18.0.2", &[("x-real-ip", " ")]), "172.18.0.2");
        assert_eq!(address("172.32.0.1", &forged), "172.32.0.1");
    }
}

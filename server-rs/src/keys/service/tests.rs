use std::sync::Arc;

use axum::Router;
use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode, Uri};
use tokio::net::TcpListener;

use super::*;

/// What the service was asked: path, secret and body.
type Asked = Arc<Mutex<Vec<(String, String, Value)>>>;

/// A service that gives the first answer to the first request, and the last one to all that follow.
async fn service(needs_sign_in: bool, answers: Vec<(u16, &'static str)>) -> (KeyService, Asked) {
    let asked = Asked::default();
    let log = Arc::clone(&asked);
    let handler = move |uri: Uri, headers: HeaderMap, body: Bytes| {
        let secret = headers.get("x-internal-secret").and_then(|value| value.to_str().ok()).unwrap_or_default();
        let body = serde_json::from_slice(&body).unwrap_or_default();
        let mut log = log.lock().unwrap();
        let (status, answer) = answers[log.len().min(answers.len() - 1)];
        log.push((uri.to_string(), secret.to_owned(), body));
        async move {
            // Long enough for another question to come in between.
            tokio::time::sleep(Duration::from_millis(20)).await;
            (StatusCode::from_u16(status).unwrap(), answer)
        }
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, Router::new().fallback(handler)).await });
    let (url, secret) = if needs_sign_in {
        ("EXCHANGE_KEYS_URL", "EXCHANGE_KEYS_SECRET")
    } else {
        ("AUTH_INTERNAL_URL", "AUTH_INTERNAL_SECRET")
    };
    let vars = [(url, format!("http://{address}")), (secret, "of-the-server".to_owned())];
    let settings = ServiceSettings::read(&vars.map(|(name, value)| (name.to_owned(), value)).into());
    (KeyService::new(&settings, Client::new()).unwrap(), asked)
}

fn person(token: &str) -> SsoSignIn {
    SsoSignIn::new("person", token.into())
}

const FOR_READING: &str = r#"{"api_key":"the-key","api_secret":"the-secret","passphrase":"","access_level":"read"}"#;
const FOR_TRADING: &str = r#"{"api_key":"the-key","api_secret":"the-secret","passphrase":"words","sub_account":"desk","access_level":"trade"}"#;

#[tokio::test]
async fn asks_with_the_secret_of_the_server_and_keeps_the_keys_for_a_while() {
    let (service, asked) = service(false, vec![(200, FOR_READING)]).await;
    let given = service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap();
    let keys = &given.keys;
    assert_eq!((keys.api_key.expose(), keys.secret.expose(), keys.password.as_ref()), ("the-key", "the-secret", None));
    assert_eq!(service.keys(&person("newer"), "c1", AccessLevel::Read).await.unwrap(), given);
    {
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        let body = json!({"credential_id": "c1", "requester_user_id": "person", "want": "read"});
        let path = "/api/v1/internal/exchange-credentials".to_owned();
        assert_eq!(asked[0], (path, "of-the-server".to_owned(), body));
    }
    service.forget("another");
    service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap();
    assert_eq!(asked.lock().unwrap().len(), 1);
    service.forget("c1");
    service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap();
    assert_eq!(asked.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn keys_of_one_person_are_not_given_to_another() {
    let (service, asked) = service(false, vec![(200, FOR_READING), (404, "{}")]).await;
    service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap();
    let other = SsoSignIn::new("other", "sign-in".into());
    let error = service.keys(&other, "c1", AccessLevel::Read).await.unwrap_err();
    assert_eq!((error.code, error.message.as_str()), (ErrorCode::NotFound, "exchange account not found"));
    assert_eq!(asked.lock().unwrap()[1].2["requester_user_id"], "other");
}

#[tokio::test]
async fn questions_at_the_same_time_are_one_request() {
    let (service, asked) = service(true, vec![(200, FOR_READING)]).await;
    let same = person("sign-in");
    let ask = || service.keys(&same, "c1", AccessLevel::Read);
    let (a, b, c) = tokio::join!(ask(), ask(), ask());
    assert!(a.is_ok() && a == b && b == c);
    let asked = asked.lock().unwrap();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].2["user_token"], "sign-in");
}

#[tokio::test]
async fn a_permission_takes_the_place_of_the_sign_in() {
    let given = r#"{"grant_id":"p1","expires_ts_us":1800000000000000}"#;
    let (service, asked) = service(true, vec![(201, given), (200, FOR_TRADING), (200, "{}")]).await;
    let permit = service.permit(&person("sign-in"), "c1", 60_000_000).await.unwrap();
    assert_eq!(permit, Permit { id: "p1".to_owned(), until_us: 1_800_000_000_000_000 });
    let away =
        SsoSignIn { user_id: "person".to_owned(), proof: Some(Proof::Permit(permit.id)), manages_modules: false };
    service.keys(&away, "c1", AccessLevel::Trade).await.unwrap();
    service.end("p1").await.unwrap();

    let asked = asked.lock().unwrap();
    let calls: Vec<_> = asked.iter().map(|(path, _, body)| (path.as_str(), body.clone())).collect();
    let expected = [
        (
            "/api/v1/internal/standing-grants",
            json!({"credential_id": "c1", "requester_user_id": "person", "ttl_us": 60_000_000, "user_token": "sign-in"}),
        ),
        (
            "/api/v1/internal/exchange-credentials",
            json!({"credential_id": "c1", "requester_user_id": "person", "want": "trade", "grant_id": "p1"}),
        ),
        ("/api/v1/internal/standing-grants/revoke", json!({"grant_id": "p1"})),
    ];
    assert_eq!(calls, expected);
}

#[tokio::test]
async fn says_why_there_is_no_permission() {
    let cases = [
        (404, "404 page not found", ErrorCode::Forbidden, NO_PERMITS),
        (404, r#"{"error":"credentials not found"}"#, ErrorCode::NotFound, "exchange account not found"),
        (403, r#"{"error":"user token invalid"}"#, ErrorCode::Unauthorized, SIGN_IN_AGAIN),
        (200, r#"{"grant_id":""}"#, ErrorCode::UpstreamUnavailable, "the key service answered with no permission"),
    ];
    for (status, answer, code, message) in cases {
        let (service, _) = service(true, vec![(status, answer)]).await;
        let error = service.permit(&person("sign-in"), "c1", 60_000_000).await.unwrap_err();
        assert_eq!((error.code, error.message.as_str()), (code, message), "{status} {answer}");
    }
}

#[tokio::test]
async fn an_account_for_reading_does_not_trade() {
    let (service, _) = service(false, vec![(200, FOR_READING)]).await;
    let error = service.keys(&person("sign-in"), "c1", AccessLevel::Trade).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::Forbidden);
    assert_eq!(error.message, "account is read-only; trading is not permitted");
}

#[tokio::test]
async fn keys_for_trading_come_with_their_passphrase_and_sub_account() {
    let (service, _) = service(false, vec![(200, FOR_TRADING)]).await;
    let given = service.keys(&person("sign-in"), "c1", AccessLevel::Trade).await.unwrap();
    assert_eq!(given.keys.password.unwrap().expose(), "words");
    assert_eq!(given.keys.sub_account.unwrap().expose(), "desk");
}

#[tokio::test]
async fn an_answer_without_keys_is_no_answer() {
    let (service, asked) = service(false, vec![(200, r#"{"api_key":"the-key"}"#)]).await;
    for _ in 0..2 {
        let error = service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap_err();
        assert_eq!(error.message, "auth returned an incomplete credential");
    }
    // A failure is not kept.
    assert!(asked.lock().unwrap().len() >= 2);
}

#[tokio::test]
async fn a_server_without_a_secret_asks_nobody() {
    let service = KeyService::new(&ServiceSettings::read(&HashMap::new()), Client::new()).unwrap();
    let error = service.keys(&person("sign-in"), "c1", AccessLevel::Read).await.unwrap_err();
    assert_eq!(error.message, "central account credentials are not configured on this server");
}

#[test]
fn the_secret_of_auth_stays_with_auth() {
    let vars = [("EXCHANGE_KEYS_URL", "https://keys.example.test"), ("AUTH_INTERNAL_SECRET", "of-auth")];
    let settings = ServiceSettings::read(&vars.map(|(name, value)| (name.to_owned(), value.to_owned())).into());
    assert!(settings.secret.is_none() && settings.needs_sign_in);
    let elsewhere = ServiceSettings { url: "mailto:somebody".to_owned(), ..settings };
    assert!(KeyService::new(&elsewhere, Client::new()).is_err());
}

#[test]
fn says_why_the_service_refused() {
    let cases = [
        (401, None, ErrorCode::UpstreamUnavailable, MISCONFIGURED),
        (403, Some("client address not allowed"), ErrorCode::UpstreamUnavailable, MISCONFIGURED),
        (403, Some("user token invalid"), ErrorCode::Unauthorized, SIGN_IN_AGAIN),
        (403, Some("standing grant expired"), ErrorCode::Unauthorized, PERMIT_OVER),
        (403, Some("standing grants are turned off"), ErrorCode::Forbidden, NO_PERMITS),
        (403, Some("shared for reading"), ErrorCode::Forbidden, "shared for reading"),
        (404, Some("credentials not found"), ErrorCode::NotFound, "exchange account not found"),
    ];
    for (status, said, code, message) in cases {
        let error = refusal(status, said);
        assert_eq!((error.code, error.message.as_str()), (code, message), "{status} {said:?}");
    }
    assert_eq!(refusal(429, None).code, ErrorCode::UpstreamUnavailable);
    assert_eq!(refusal(422, None).code, ErrorCode::BadRequest);
    assert_eq!(refusal(500, Some("a stack trace")).code, ErrorCode::UpstreamUnavailable);
}

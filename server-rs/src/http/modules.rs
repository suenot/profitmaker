//! The routes of modules: their list, their changes, the files that the page loads, and what a module answers itself.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post};
use axum::{Extension, Json, Router};
use futures_util::StreamExt;
use serde_json::{Map, Value, json};
use tokio::time::timeout;

use crate::app::{App, Caller};
use crate::modules::{Answer, Change, PageFile, TERMINAL_API};

pub const OPERATOR_TOKEN: &str = "x-modules-admin-token";

/// Headers of one connection. The next one has its own.
const HOP_BY_HOP: [HeaderName; 8] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    HeaderName::from_static("proxy-connection"),
    header::TE,
    header::TRAILER,
    header::TRANSFER_ENCODING,
    header::UPGRADE,
    header::EXPECT,
];
/// What a caller shows to this server is none of a module's business.
const CREDENTIALS: [HeaderName; 4] =
    [header::AUTHORIZATION, header::PROXY_AUTHORIZATION, header::COOKIE, HeaderName::from_static(OPERATOR_TOKEN)];
/// The server alone writes headers with this start: who calls, and what opens the process of the modules.
const OWN_HEADERS: &str = "x-pm-";

const LOGGED_BYTES: usize = 2048;

type Shared = State<Arc<App>>;

pub fn routes() -> Router<Arc<App>> {
    let change = |change: Change| move |app, caller, id, headers| change_module(change, app, caller, id, headers);
    Router::new()
        .route("/api/modules", get(list))
        .route("/api/modules/", get(list))
        .route("/api/modules/search", get(search))
        .route("/api/modules/install", post(install))
        .route("/api/modules/{id}", delete(change(Change::Uninstall)))
        .route("/api/modules/{id}/enable", post(change(Change::Enable)).fallback(forward))
        .route("/api/modules/{id}/disable", post(change(Change::Disable)).fallback(forward))
        .route("/api/modules/{id}/upgrade", post(change(Change::Upgrade)).fallback(forward))
        .route("/api/modules/{id}/", any(forward))
        .route("/api/modules/{id}/{*rest}", any(forward))
        .route("/modules/{id}/bundle.js", get(|app, Path(id): Path<String>| page_file(app, id, PageFile::Bundle)))
        .route("/modules/{id}/style.css", get(|app, Path(id): Path<String>| page_file(app, id, PageFile::Style)))
        .route(
            "/modules/{id}/assets/{*rest}",
            get(|app, Path((id, rest)): Path<(String, String)>| page_file(app, id, PageFile::Asset(rest))),
        )
}

async fn list(State(app): Shared, Extension(caller): Extension<Caller>) -> Response {
    let modules = app.modules.list().await;
    let shown: Vec<&Map<String, Value>> = modules.iter().map(|module| &module.shown).collect();
    let viewer = json!({ "canManage": caller.manages_modules() });
    Json(json!({ "modules": shown, "apiVersion": TERMINAL_API, "viewer": viewer })).into_response()
}

async fn search(State(app): Shared, Query(query): Query<HashMap<String, String>>) -> Response {
    send(app.modules.search(query.get("q").map_or("", String::as_str)).await)
}

async fn install(
    State(app): Shared,
    Extension(caller): Extension<Caller>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(refused) = refusal(&app, &caller, &headers) {
        return send(refused);
    }
    let package = if body.is_empty() { Ok(json!({})) } else { serde_json::from_slice(&body) };
    match package {
        Ok(package) => send(app.modules.install(package).await),
        Err(_) => send(Answer::failed(400, "install failed", "the body is not valid JSON")),
    }
}

async fn change_module(
    change: Change,
    State(app): Shared,
    Extension(caller): Extension<Caller>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    match refusal(&app, &caller, &headers) {
        Some(refused) => send(refused),
        None => send(app.modules.change(change, &id).await),
    }
}

fn refusal(app: &App, caller: &Caller, headers: &HeaderMap) -> Option<Answer> {
    let token = headers.get(OPERATOR_TOKEN).and_then(|token| token.to_str().ok());
    app.modules.refusal(caller.manages_modules(), token)
}

async fn page_file(State(app): Shared, id: String, file: PageFile) -> Response {
    let missing = match file {
        PageFile::Bundle => "module bundle not found",
        PageFile::Style => "module stylesheet not found",
        PageFile::Asset(_) => "asset not found",
    };
    let read = match app.modules.find(&id).await {
        Some(module) => tokio::task::spawn_blocking(move || module.read(&file)).await.ok().flatten(),
        None => None,
    };
    match read {
        // An upgrade replaces the file under the same name.
        Some((bytes, kind)) => {
            ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], bytes).into_response()
        }
        None => (StatusCode::NOT_FOUND, missing).into_response(),
    }
}

/// Passes a request on to the module that it names, and the answer back, both as they come in.
async fn forward(State(app): Shared, Extension(caller): Extension<Caller>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    // As the caller wrote it: the module sees its own escapes.
    let path = parts.uri.path_and_query().map_or("/", |path| path.as_str());
    let id = path.split(['/', '?']).nth(3).unwrap_or_default();
    if !app.modules.find(id).await.is_some_and(|module| module.has_routes()) {
        let error = format!("module \"{id}\" not found or has no routes");
        return send(Answer { status: StatusCode::NOT_FOUND, body: json!({ "error": error }) });
    }
    let Some(headers) = headers_for_module(&parts.headers, &caller) else { return send(Answer::internal()) };
    let process = match app.modules.lease().await {
        Ok(process) => process,
        Err(reason) => return send(Answer::no_process(&reason.to_string())),
    };
    let mut passed_on = process.request(parts.method, path).headers(headers);
    if body.size_hint().exact() != Some(0) {
        passed_on = passed_on.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    }
    let answer = match passed_on.send().await {
        Ok(answer) => answer,
        Err(error) => {
            tracing::warn!("module {id} did not answer: {}", error.without_url());
            return send(Answer::failed(502, "modules are not available", "the module did not answer"));
        }
    };
    if answer.status() == StatusCode::INTERNAL_SERVER_ERROR {
        log_failure(id, answer).await;
        return send(Answer::internal());
    }
    let mut response = Response::new(Body::empty());
    *response.status_mut() = answer.status();
    *response.headers_mut() = without_hop_by_hop(answer.headers());
    // The process counts as in use until the last byte.
    *response.body_mut() = Body::from_stream(answer.bytes_stream().inspect(move |_| {
        let _in_use = &process;
    }));
    response
}

/// `None`: the id of the caller fits into no header.
fn headers_for_module(given: &HeaderMap, caller: &Caller) -> Option<HeaderMap> {
    let mut headers = without_hop_by_hop(given);
    for name in &CREDENTIALS {
        headers.remove(name);
    }
    let own: Vec<_> = headers.keys().filter(|name| name.as_str().starts_with(OWN_HEADERS)).cloned().collect();
    for name in own {
        headers.remove(name);
    }
    // The access token of the server stands for no person.
    if let Some(owner) = caller.owner() {
        headers.insert("x-pm-user-id", HeaderValue::from_str(&owner.id).ok()?);
        if let Some(sign_in) = &owner.sso {
            headers.insert("x-pm-user-auth-id", HeaderValue::from_str(&sign_in.user_id).ok()?);
        }
    }
    Some(headers)
}

fn without_hop_by_hop(given: &HeaderMap) -> HeaderMap {
    let mut headers = given.clone();
    let named = given.get_all(header::CONNECTION).iter().filter_map(|names| names.to_str().ok());
    for name in named.flat_map(|names| names.split(',')) {
        headers.remove(name.trim());
    }
    for name in &HOP_BY_HOP {
        headers.remove(name);
    }
    headers
}

/// What went wrong in a module may name files and keys of the server, so only the log gets it.
async fn log_failure(id: &str, mut answer: reqwest::Response) {
    let text = match timeout(Duration::from_secs(1), answer.chunk()).await {
        Ok(Ok(Some(chunk))) => String::from_utf8_lossy(&chunk[..chunk.len().min(LOGGED_BYTES)]).into_owned(),
        _ => String::new(),
    };
    tracing::error!(target: "modules", "module {id} failed: {text}");
}

fn send(answer: Answer) -> Response {
    (answer.status, Json(answer.body)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{Owner, SsoSignIn};

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        pairs.iter().map(|(name, value)| (HeaderName::from_static(name), HeaderValue::from_static(value))).collect()
    }

    #[test]
    fn a_module_sees_who_calls_and_no_credentials() {
        let given = headers(&[
            ("authorization", "Bearer secret"),
            ("cookie", "session=secret"),
            ("x-modules-admin-token", "secret"),
            ("x-pm-user-id", "forged"),
            ("x-pm-host-operator", "1"),
            ("x-pm-host-token", "forged"),
            ("x-custom", "kept"),
        ]);
        let sign_in = SsoSignIn::new("person", "token".to_owned().into());
        let caller = Caller::User(Owner { id: "local".to_owned(), sso: Some(sign_in) });
        let expected = headers(&[("x-custom", "kept"), ("x-pm-user-id", "local"), ("x-pm-user-auth-id", "person")]);
        assert_eq!(headers_for_module(&given, &caller), Some(expected));
        let caller = Caller::ApiToken("local".to_owned());
        assert_eq!(headers_for_module(&given, &caller), Some(headers(&[("x-custom", "kept")])));
    }

    #[test]
    fn headers_of_one_connection_stay_there() {
        let given = headers(&[
            ("connection", "close, X-Hop"),
            ("x-hop", "1"),
            ("transfer-encoding", "chunked"),
            ("content-type", "text/plain"),
        ]);
        assert_eq!(without_hop_by_hop(&given), headers(&[("content-type", "text/plain")]));
    }
}

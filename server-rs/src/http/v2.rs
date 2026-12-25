use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::{any, get, post};
use axum::{Extension, Router};
use serde_json::{Map, Number, Value};

use super::reply;
use crate::app::{App, Caller};
use crate::commands::{self, CATALOG_JSON, Page};
use crate::contract::{ApiError, ErrorCode};

/// Reads that have a path of their own; each is a command with its input in the query string.
const READS: [(&str, &str); 11] = [
    ("/api/v2/account/list", "accounts.list"),
    ("/api/v2/providers", "providers.list"),
    ("/api/v2/market/exchanges", "market.exchanges"),
    ("/api/v2/market/symbols", "market.symbols"),
    ("/api/v2/market/info", "market.info"),
    ("/api/v2/market/ticker", "market.ticker"),
    ("/api/v2/market/orderbook", "market.orderbook"),
    ("/api/v2/market/trades", "market.trades"),
    ("/api/v2/market/candles", "market.candles"),
    ("/api/v2/market/footprint", "market.footprint"),
    ("/api/v2/market/futures-stats", "market.futuresStats"),
];

pub fn routes() -> Router<Arc<App>> {
    let routes = Router::new()
        .route("/api/v2/commands", get(|| async { reply::json(CATALOG_JSON) }))
        .route("/api/v2/commands/{name}", post(command))
        .route("/api/v2/account/{*read}", any(account));
    READS.into_iter().fold(routes, |routes, (path, name)| {
        routes.route(path, get(move |state, caller, query| read(name, state, caller, query)))
    })
}

async fn command(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    Path(name): Path<String>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let input = match body {
        Ok(body) if body.is_empty() => Value::Object(Map::new()),
        Ok(body) => match serde_json::from_slice(&body) {
            Ok(Value::Null) => Value::Object(Map::new()),
            Ok(input) => input,
            Err(_) => return reply::error(ApiError::with(ErrorCode::BadRequest, "the body is not valid JSON")),
        },
        Err(rejection) => return reply::error(ApiError::with(ErrorCode::BadRequest, rejection.body_text())),
    };
    let client = headers.get("x-client-id").and_then(|id| id.to_str().ok()).filter(|id| !id.is_empty());
    // Text that no header may hold is not a mode either.
    let expected_mode = headers.get("x-profitmaker-expect-mode").map(|mode| mode.to_str().unwrap_or_default());
    let page = Page { client, expected_mode };
    reply::answer(commands::run(&app, &caller, page, &name, input).await)
}

/// Reads of one exchange account.
async fn account(Extension(caller): Extension<Caller>) -> Response {
    if caller.owner().is_none() {
        let reason = "an access token uses no exchange accounts: sign in as yourself, or use the page of a local \
                      install";
        return reply::error(ApiError::with(ErrorCode::Unauthorized, reason));
    }
    reply::error(commands::not_served("the state of exchange accounts"))
}

async fn read(
    name: &'static str,
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    query: Result<Query<HashMap<String, String>>, QueryRejection>,
) -> Response {
    let query = match query {
        Ok(Query(query)) => query,
        Err(rejection) => return reply::error(ApiError::with(ErrorCode::BadRequest, rejection.body_text())),
    };
    let is_numeric = |field: &str| app.catalog.get(name).is_some_and(|spec| spec.is_numeric(field));
    let input = query.into_iter().map(|(field, text)| {
        let value = if is_numeric(&field) { number(text) } else { Value::String(text) };
        (field, value)
    });
    let input = Value::Object(input.collect());
    reply::answer(commands::run(&app, &caller, Page::default(), name, input).await)
}

/// Text that is no number stays text, and the check of the input names the field.
fn number(text: String) -> Value {
    match text.trim().parse::<Number>() {
        Ok(number) => Value::Number(number),
        Err(_) => Value::String(text),
    }
}

use axum::Json;
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;

use super::PROVIDER_HEADER;
use crate::commands::Answered;
use crate::contract::ApiError;

const JSON: HeaderValue = HeaderValue::from_static("application/json");

/// The error object of the contract with the status of its code.
pub fn error(error: ApiError) -> Response {
    let status = StatusCode::from_u16(error.code.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(json!({ "error": error }))).into_response()
}

pub fn json(body: impl Into<axum::body::Body>) -> Response {
    ([(CONTENT_TYPE, JSON)], body.into()).into_response()
}

/// The answer of a command; a header names the provider that gave it.
pub fn answer(result: Result<Answered, ApiError>) -> Response {
    let Answered { body, provider } = match result {
        Ok(answered) => answered,
        Err(failure) => return error(failure),
    };
    let mut response = json(String::from(Box::<str>::from(body)));
    if let Some(provider) = provider.and_then(|id| HeaderValue::try_from(id).ok()) {
        response.headers_mut().insert(PROVIDER_HEADER, provider);
    }
    response
}

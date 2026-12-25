use std::sync::Arc;

use axum::Json;
use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;

use super::{RUNTIME_PATH, reply, stream};
use crate::app::App;
use crate::contract::{ApiError, ErrorCode};

/// Lets nobody without a known token into `/api`, except where the page learns how to sign in and
/// to the stream, which signs its clients in itself.
/// Handlers behind it find the `Caller` in the request.
pub async fn gate(State(app): State<Arc<App>>, mut request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let open = [RUNTIME_PATH, stream::PATH].contains(&path) || path.starts_with("/api/auth/");
    if open || !path.starts_with("/api/") {
        return next.run(request).await;
    }
    let refuse = |code: ErrorCode, message: &str| {
        if path.starts_with("/api/v2/") {
            return reply::error(ApiError::with(code, message));
        }
        let status = StatusCode::from_u16(code.status()).unwrap_or(StatusCode::FORBIDDEN);
        (status, Json(json!({ "error": message }))).into_response()
    };
    let Some(token) = bearer(request.headers()) else {
        return refuse(ErrorCode::Unauthorized, "Access token required");
    };
    let Some(caller) = app.authenticate(token).await else {
        return refuse(ErrorCode::Forbidden, "Invalid token");
    };
    request.extensions_mut().insert(caller);
    next.run(request).await
}

/// The token of an `Authorization: Bearer` header.
pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let token = headers.get(AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")?.trim();
    (!token.is_empty()).then_some(token)
}

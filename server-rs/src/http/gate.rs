use std::sync::Arc;

use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::http::header::AUTHORIZATION;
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
    let header = request.headers().get(AUTHORIZATION).and_then(|value| value.to_str().ok());
    let Some(token) =
        header.and_then(|value| value.strip_prefix("Bearer ")).map(str::trim).filter(|token| !token.is_empty())
    else {
        return refuse(ErrorCode::Unauthorized, "Access token required");
    };
    let Some(caller) = app.authenticate(token).await else {
        return refuse(ErrorCode::Forbidden, "Invalid token");
    };
    request.extensions_mut().insert(caller);
    next.run(request).await
}

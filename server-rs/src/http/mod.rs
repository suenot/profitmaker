//! The HTTP side of the server.

mod auth;
mod gate;
mod modules;
mod reply;
mod stream;
mod v2;

use std::sync::Arc;

use axum::extract::State;
use axum::http::header::HeaderName;
use axum::http::{HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router, middleware};
use serde_json::{Value, json};
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::cors::{AllowHeaders, CorsLayer};

use crate::app::{App, VERSION};
use crate::contract::{ApiError, ErrorCode, RuntimeInfo};
use crate::time;

pub const PROVIDER_HEADER: HeaderName = HeaderName::from_static("x-profitmaker-provider");

const RUNTIME_PATH: &str = "/api/runtime";

pub fn router(app: Arc<App>) -> Result<Router, String> {
    let cors = cors(&app.config.allowed_origins)?;
    Ok(Router::new()
        .route("/health", get(health))
        .route(RUNTIME_PATH, get(runtime))
        .route(stream::PATH, get(stream::open))
        .merge(auth::routes())
        .merge(v2::routes())
        .merge(modules::routes())
        .fallback(unknown)
        .method_not_allowed_fallback(unknown)
        .layer(middleware::from_fn_with_state(Arc::clone(&app), gate::gate))
        .layer(CatchPanicLayer::custom(|_| reply::error(ApiError::new(ErrorCode::Internal))))
        .layer(cors)
        .with_state(app))
}

fn cors(origins: &[String]) -> Result<CorsLayer, String> {
    let origin =
        |raw: &String| HeaderValue::from_str(raw).map_err(|_| format!("ALLOWED_ORIGINS: not an origin: {raw}"));
    let methods = [Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE, Method::OPTIONS];
    Ok(CorsLayer::new()
        .allow_origin(origins.iter().map(origin).collect::<Result<Vec<_>, _>>()?)
        .allow_methods(methods)
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([PROVIDER_HEADER]))
}

async fn health(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "timestamp": time::iso(time::now_us()),
        "version": VERSION,
        "uptime": app.started.elapsed().as_secs_f64(),
        "db": app.db.is_up().await,
        "demo": app.config.demo.is_some(),
    }))
}

async fn runtime(State(app): State<Arc<App>>) -> Json<RuntimeInfo> {
    Json(app.runtime_info())
}

async fn unknown(method: Method, uri: Uri) -> Response {
    let path = uri.path();
    if path.starts_with("/api/v2/") {
        return reply::error(ApiError::with(ErrorCode::NotFound, format!("no {method} {path}")));
    }
    (StatusCode::NOT_FOUND, Json(json!({ "error": "Not found" }))).into_response()
}

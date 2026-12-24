//! The terminal API of Profitmaker in Rust: the same contract as packages/server, for less memory
//! and CPU.

mod app;
mod commands;
pub mod config;
/// The whole contract, also the parts nothing here uses yet.
#[allow(dead_code)]
mod contract;
mod db;
mod demo;
mod http;
mod market;
mod providers;
mod schema;
mod sso;
mod time;

use std::sync::Arc;

use config::Config;
use tokio::net::TcpListener;

/// Serves the API until the process is told to stop.
pub async fn serve(config: Config) -> Result<(), String> {
    let (host, port) = (config.host.clone(), config.port);
    let app = Arc::new(app::App::new(config)?);
    let router = http::router(Arc::clone(&app))?;
    let listener = TcpListener::bind((host.as_str(), port))
        .await
        .map_err(|error| format!("cannot listen on {host}:{port}: {error}"))?;
    let demo = if app.config.demo.is_some() { ", demo data" } else { "" };
    tracing::info!("profitmaker {} listens on {host}:{port}{demo}", app::VERSION);
    axum::serve(listener, router).with_graceful_shutdown(stopped()).await.map_err(|error| error.to_string())
}

async fn stopped() {
    let interrupted = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminated = signal(SignalKind::terminate()).expect("the process can listen for SIGTERM");
        tokio::select! {
            _ = interrupted => {}
            _ = terminated.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = interrupted.await;
    tracing::info!("stopping");
}

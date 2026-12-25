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
mod hash;
mod http;
mod market;
mod providers;
mod schema;
mod sign_in;
mod sso;
mod stream;
mod time;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use config::Config;
use tokio::net::TcpListener;
use tokio::time::{interval, timeout};

/// How long open streams may take to close when the server stops.
const CLOSING: Duration = Duration::from_secs(2);

const SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);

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
    tokio::spawn(sweep(Arc::clone(&app)));
    let stop = {
        let app = Arc::clone(&app);
        async move {
            stopped().await;
            app.stop();
        }
    };
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, service).with_graceful_shutdown(stop).await.map_err(|error| error.to_string())?;
    // It does not wait for WebSockets.
    let _ = timeout(CLOSING, app.connections_closed()).await;
    Ok(())
}

/// Runs until the process ends, the first time at once.
async fn sweep(app: Arc<app::App>) {
    let mut every = interval(SWEEP_EVERY);
    loop {
        every.tick().await;
        app.sweep().await;
    }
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

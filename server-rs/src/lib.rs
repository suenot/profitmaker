//! The terminal API of Profitmaker in Rust: the same contract as packages/server, for less memory
//! and CPU.

mod app;
mod commands;
mod conditional;
pub mod config;
/// The whole contract, also the parts nothing here uses yet.
#[allow(dead_code)]
mod contract;
mod db;
mod demo;
mod exchange_ids;
mod hash;
mod host;
mod http;
mod keys;
mod market;
mod modules;
mod order_feed;
mod proposals;
mod providers;
mod schema;
mod secret;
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

/// How long orders on their way to an exchange may take when the server stops.
const PLACING: Duration = Duration::from_secs(20);

const SWEEP_EVERY: Duration = Duration::from_secs(5 * 60);

/// Serves the API until the process is told to stop.
pub async fn serve(config: Config) -> Result<(), String> {
    let (host, port) = (config.host.clone(), config.port);
    let app = Arc::new(app::App::new(config).await?);
    let router = http::router(Arc::clone(&app))?;
    let listener = TcpListener::bind((host.as_str(), port))
        .await
        .map_err(|error| format!("cannot listen on {host}:{port}: {error}"))?;
    let demo = if app.config.demo.is_some() { ", demo data" } else { "" };
    tracing::info!("profitmaker {} listens on {host}:{port}{demo}", app::VERSION);
    app.modules.start().await;
    conditional::start(&app).await?;
    tokio::spawn(sweep(Arc::clone(&app)));
    let stop = {
        let app = Arc::clone(&app);
        async move {
            stopped().await;
            app.stop();
            // An open answer of a module would hold the server until the module ends it.
            tokio::spawn(async move { app.modules.close().await });
        }
    };
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, service).with_graceful_shutdown(stop).await.map_err(|error| error.to_string())?;
    // It does not wait for WebSockets.
    let _ = timeout(CLOSING, app.connections_closed()).await;
    if timeout(PLACING, app.conditional.all_placed()).await.is_err() {
        tracing::warn!("stopped while orders were on their way: the next start looks for them");
    }
    // Not sooner: a provider may have sent an order for one of the above. The modules save what they hold. The
    // processes themselves bound the wait.
    tokio::join!(app.modules.close(), app.registry.close());
    Ok(())
}

/// Seals the exchange accounts of the database with the current master key, after it changed.
pub async fn rotate_keys(config: Config) -> Result<(), String> {
    let Some(master) = config.keys.master else {
        return Err("KEYS_MASTER_KEY is not set: this server keeps no exchange accounts in its database".to_owned());
    };
    let has_previous = master.has_previous();
    let rotated = keys::rotate(&db::Db::open(&config.database)?, master).await;
    let rotated = rotated.map_err(|_| "the keys were not rotated".to_owned())?;
    let accounts = if rotated.moved == 1 { "account" } else { "accounts" };
    tracing::info!("{} {accounts} sealed again with the current KEYS_MASTER_KEY", rotated.moved);
    if rotated.unreadable > 0 {
        return Err(format!(
            "{} not opened by KEYS_MASTER_KEY or KEYS_MASTER_KEY_PREVIOUS: set the key they were saved with and run \
             this again",
            rotated.unreadable
        ));
    }
    if has_previous {
        tracing::info!("KEYS_MASTER_KEY_PREVIOUS can be removed now");
    }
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

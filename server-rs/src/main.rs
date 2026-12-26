use std::process::ExitCode;

use profitmaker_server::config::Config;

/// Gives memory back after a big answer of an exchange; the system allocator keeps it.
#[cfg(target_os = "linux")]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

/// The work is waiting for the network: two threads carry it. TOKIO_WORKER_THREADS overrides.
const WORKER_THREADS: usize = 2;

fn main() -> ExitCode {
    tracing_subscriber::fmt().with_target(false).init();
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let rotates = match (args.next(), args.next()) {
        (None, _) => false,
        (Some(command), None) if command == "keys:rotate" => true,
        _ => return Err("unknown arguments: use none to serve, or keys:rotate".to_owned()),
    };
    let config = Config::from_env()?;
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    if std::env::var_os("TOKIO_WORKER_THREADS").is_none() {
        runtime.worker_threads(WORKER_THREADS);
    }
    let runtime = runtime.enable_all().build().map_err(|error| format!("cannot start: {error}"))?;
    if rotates {
        return runtime.block_on(profitmaker_server::rotate_keys(config));
    }
    runtime.block_on(profitmaker_server::serve(config))
}

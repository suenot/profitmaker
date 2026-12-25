//! Commands: one named action each, the same for HTTP routes, agents and the stream.

mod catalog;
mod market;
mod state;
mod ui;

use serde::Serialize;
use serde_json::Value;
use serde_json::value::{RawValue, to_raw_value};

pub use catalog::{Access, Catalog, JSON as CATALOG_JSON, Target};

use crate::app::{App, Caller};
use crate::contract::{ApiError, ErrorCode};

/// The answer of a command, ready to send.
pub struct Answered {
    pub body: Box<RawValue>,
    /// The market data provider that answered.
    pub provider: Option<String>,
}

fn answer<T: Serialize>(value: &T, provider: Option<&str>) -> Result<Answered, ApiError> {
    let body = to_raw_value(value).map_err(|error| {
        tracing::error!("cannot write an answer: {error}");
        ApiError::new(ErrorCode::Internal)
    })?;
    Ok(Answered { body, provider: provider.map(str::to_owned) })
}

/// Checks the caller and the input against the catalog, then runs the command.
/// `client` is the page that sent it: it finds its own changes by this name.
pub async fn run(
    app: &App,
    caller: &Caller,
    client: Option<&str>,
    name: &str,
    mut input: Value,
) -> Result<Answered, ApiError> {
    let Some(spec) = app.catalog.get(name) else {
        return Err(ApiError::with(ErrorCode::NotFound, format!("unknown command '{name}'")));
    };
    if !caller.may(spec.access) {
        return Err(ApiError::with(ErrorCode::Forbidden, format!("{name} needs {} access", spec.access.as_str())));
    }
    spec.check(&mut input)?;
    match name {
        "runtime.info" => answer(&app.runtime_info(), None),
        "providers.list" => answer(&app.registry.info(), None),
        _ if name.starts_with("market.") => market::run(app, name, input).await,
        _ if spec.target == Target::Ui => ui::run(app, caller, name, &input).await,
        _ if ["dashboards.", "widgets.", "groups.", "settings."].iter().any(|area| name.starts_with(area)) => {
            state::run(app, caller, client, name, input).await
        }
        _ => Err(not_served(name)),
    }
}

/// The contract has it, this server does not answer it yet.
pub fn not_served(what: &str) -> ApiError {
    ApiError::with(ErrorCode::NotSupported, format!("this server does not serve {what} yet"))
}

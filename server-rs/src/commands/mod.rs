//! Commands: one named action each, the same for HTTP routes, agents and the stream.

mod account;
mod accounts;
mod catalog;
mod conditional;
mod market;
mod modules;
mod proposals;
mod state;
mod trade;
mod ui;

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::{RawValue, to_raw_value};

pub use account::open as open_account;
pub use catalog::{Access, Catalog, JSON as CATALOG_JSON, Target};
pub use trade::{OrderInput, place};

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

fn parse<T: for<'de> Deserialize<'de>>(input: Value) -> Result<T, ApiError> {
    serde_json::from_value(input).map_err(|error| ApiError::because(ErrorCode::BadRequest, &error.to_string()))
}

/// The terminal page that sent a command, as it describes itself.
#[derive(Clone, Copy, Default)]
pub struct Page<'a> {
    /// It finds its own changes by this name.
    pub client: Option<&'a str>,
    /// The mode of the server it was loaded from: `demo` or `live`.
    pub expected_mode: Option<&'a str>,
    /// Lets whoever knows it change the modules.
    pub operator_token: Option<&'a str>,
}

/// Checks the caller and the input against the catalog, then runs the command.
pub async fn run(
    app: &Arc<App>,
    caller: &Caller,
    page: Page<'_>,
    name: &str,
    mut input: Value,
) -> Result<Answered, ApiError> {
    let Some(spec) = app.catalog.get(name) else {
        return Err(ApiError::with(ErrorCode::NotFound, format!("unknown command '{name}'")));
    };
    if !caller.may(spec.access) {
        return Err(ApiError::with(ErrorCode::Forbidden, format!("{name} needs {} access", spec.access.as_str())));
    }
    if spec.access == Access::Trade {
        check_mode(page.expected_mode, app.config.demo.is_some())?;
    }
    spec.check(&mut input)?;
    match name {
        "runtime.info" => answer(&app.runtime_info(), None),
        "providers.list" => answer(&app.registry.now().info(), None),
        _ if name.starts_with("market.") => market::run(app, name, input).await,
        "orders.propose" | "orders.confirmProposal" | "orders.rejectProposal" => {
            proposals::run(app, caller, name, input).await
        }
        "orders.place" | "orders.cancel" | "orders.cancelAll" | "account.setLeverage" | "account.transfer" => {
            trade::run(app, caller, name, input).await
        }
        _ if name.starts_with("conditional.") => conditional::run(app, caller, page.client, name, input).await,
        _ if spec.target == Target::Ui => ui::run(app, caller, name, &input).await,
        _ if ["dashboards.", "widgets.", "groups.", "settings."].iter().any(|area| name.starts_with(area)) => {
            state::run(app, caller, page.client, name, input).await
        }
        _ if name.starts_with("modules.") => modules::run(app, caller, page.operator_token, name, input).await,
        _ if name.starts_with("account.") => account::run(app, caller, name, input).await,
        _ if name.starts_with("accounts.") => accounts::run(app, caller, name, input).await,
        _ => Err(not_served(name)),
    }
}

/// A page that was loaded in demo mode must not act on real accounts after a restart, or the reverse.
fn check_mode(expected: Option<&str>, demo: bool) -> Result<(), ApiError> {
    let words = |demo| if demo { "in demo mode" } else { "live" };
    let expected = match expected {
        None => return Ok(()),
        Some("demo") => true,
        Some("live") => false,
        Some(_) => {
            let reason = "X-Profitmaker-Expect-Mode must be demo or live";
            return Err(ApiError::with(ErrorCode::BadRequest, reason));
        }
    };
    if expected == demo {
        return Ok(());
    }
    let reason = format!(
        "This page was loaded while the server ran {}; it now runs {}. Reload the page before trading.",
        words(expected),
        words(demo)
    );
    Err(ApiError::with(ErrorCode::Conflict, reason))
}

/// The contract has it, this server does not answer it yet.
pub fn not_served(what: &str) -> ApiError {
    ApiError::with(ErrorCode::NotSupported, format!("this server does not serve {what} yet"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_of_another_mode_does_not_trade() {
        assert!(check_mode(None, true).is_ok());
        assert!(check_mode(Some("demo"), true).is_ok() && check_mode(Some("live"), false).is_ok());
        assert_eq!(check_mode(Some("Demo"), true).unwrap_err().code, ErrorCode::BadRequest);
        let error = check_mode(Some("demo"), false).unwrap_err();
        assert_eq!(error.code, ErrorCode::Conflict);
        assert_eq!(
            error.message,
            "This page was loaded while the server ran in demo mode; it now runs live. Reload the page before trading."
        );
    }
}

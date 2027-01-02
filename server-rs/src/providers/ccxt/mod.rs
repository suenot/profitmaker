//! The exchanges without a typed connector, through ccxt. It runs in Bun, in a process of its own that
//! starts with the first question and stops when nobody asks any more.

mod extras;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde::Deserialize;

pub use self::extras::CcxtAccounts;
use super::hosted::{Calls, HostedProvider};
use super::tradersdk;
use crate::contract::{DataSupport, DataType, Market, ProviderCapabilities, ServedExchanges, StreamMode};
use crate::host::{Host, Program, ProviderDescription};

/// Every exchange of the ccxt that the TypeScript server installs, what it can do there for an account, and any
/// required credentials this server cannot store yet. A test of that server keeps the file true.
const KNOWN_TO_CCXT: &str = include_str!("../../../ccxt-exchanges.json");

/// What is asked of ccxt on the exchanges of the library too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Ability {
    Ledger,
    /// Of contracts without a position.
    Leverages,
    Transfers,
}

#[derive(Deserialize)]
struct ExchangeEntry {
    abilities: Vec<Ability>,
    #[serde(default, rename = "unsupportedCredentials")]
    unsupported_credentials: Vec<String>,
}

type Abilities = BTreeMap<String, Vec<Ability>>;

fn catalog() -> &'static BTreeMap<String, ExchangeEntry> {
    static CATALOG: OnceLock<BTreeMap<String, ExchangeEntry>> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(KNOWN_TO_CCXT).expect("ccxt exchange catalog"))
}

fn known_to_ccxt() -> Abilities {
    catalog().iter().map(|(id, entry)| (id.clone(), entry.abilities.clone())).collect()
}

/// Required ccxt credentials this app has no field for (for example `walletAddress` or `privateKey`).
/// Empty for supported exchanges and non-ccxt ids.
pub fn unsupported_credentials(exchange: &str) -> Vec<String> {
    let id = crate::exchange_ids::canonical_exchange_id(exchange);
    match catalog().get(&id) {
        Some(entry) => entry.unsupported_credentials.clone(),
        None => Vec::new(),
    }
}

/// The provider of these exchanges, and the one of what the library does not read about an account on its own
/// exchanges. They share one process. `idle`: how long it stays without a question.
pub fn ccxt(program: Program, idle: Duration) -> (HostedProvider, CcxtAccounts) {
    let calls = Arc::new(Calls::Ccxt(Host::new(program, idle)));
    let of_the_library = tradersdk::served().map(str::to_owned).collect();
    let accounts = CcxtAccounts::new(of_the_library, known_to_ccxt(), Arc::clone(&calls));
    (HostedProvider::new(about(), calls), accounts)
}

fn about() -> ProviderDescription {
    let pushed = DataSupport { fetch: true, stream: Some(StreamMode::Push) };
    let asked = DataSupport { fetch: true, stream: None };
    let data = BTreeMap::from([
        (DataType::Ticker, pushed),
        (DataType::Orderbook, pushed),
        (DataType::Trades, pushed),
        (DataType::Candles, pushed),
        (DataType::FuturesStats, asked),
        (DataType::Balances, asked),
        (DataType::Orders, asked),
        (DataType::Positions, asked),
        (DataType::MyTrades, asked),
        (DataType::Ledger, asked),
        (DataType::Leverage, asked),
        (DataType::Transfers, asked),
    ]);
    ProviderDescription {
        id: "ccxt".to_owned(),
        display_name: "CCXT (built-in)".to_owned(),
        priority: 100,
        module_id: None,
        capabilities: ProviderCapabilities {
            exchanges: ServedExchanges::Listed(exchanges()),
            markets: vec![Market::Spot, Market::Margin, Market::Futures],
            data,
            trading: true,
        },
    }
}

/// Never one with a typed connector. The two count amounts differently, contracts here and coins there, so
/// one must not stand in for the other.
fn exchanges() -> Vec<String> {
    catalog().keys().filter(|id| !tradersdk::serves(id)).cloned().collect()
}

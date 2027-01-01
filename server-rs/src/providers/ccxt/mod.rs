//! The exchanges without a typed connector, through ccxt. It runs in Bun, in a process of its own that
//! starts with the first question and stops when nobody asks any more. The other side of the
//! conversation is `packages/server/src/host/exchanges.ts`.

mod account;
mod calls;
mod extras;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::stream::{self, BoxStream};
use futures_util::{StreamExt, TryStreamExt};
use serde::Deserialize;
use serde_json::json;

use self::calls::Calls;
pub use self::extras::CcxtAccounts;
use super::tradersdk;
use crate::contract::{
    Candles, DataSupport, DataType, FuturesStats, Instrument, Market, MarketInfo, OrderBook, ProviderCapabilities,
    ServedExchanges, StreamKind, StreamMode, Ticker, Timeframe, Trades, TsUs,
};
use crate::host::Program;
use crate::market::{AccountReader, Answer, MarketProvider, StreamRequest, Trader, Update};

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

pub struct CcxtProvider {
    capabilities: ProviderCapabilities,
    /// Shared with the provider of the account data: there is one process.
    calls: Arc<Calls>,
}

impl CcxtProvider {
    /// `idle`: how long the process stays without a question.
    pub fn new(program: Program, idle: Duration) -> Self {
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
        let capabilities = ProviderCapabilities {
            exchanges: ServedExchanges::Listed(exchanges()),
            markets: vec![Market::Spot, Market::Margin, Market::Futures],
            data,
            trading: true,
        };
        Self { capabilities, calls: Arc::new(Calls::new(program, idle)) }
    }

    /// The provider of what the library does not read about an account on its own exchanges.
    pub fn account_data(&self) -> CcxtAccounts {
        let exchanges = tradersdk::served().map(str::to_owned).collect();
        CcxtAccounts::new(exchanges, known_to_ccxt(), Arc::clone(&self.calls))
    }
}

/// Never one with a typed connector. The two count amounts differently, contracts here and coins there, so
/// one must not stand in for the other.
fn exchanges() -> Vec<String> {
    catalog().keys().filter(|id| !tradersdk::serves(id)).cloned().collect()
}

#[async_trait]
impl MarketProvider for CcxtProvider {
    fn id(&self) -> &str {
        "ccxt"
    }

    fn display_name(&self) -> &str {
        "CCXT (built-in)"
    }

    fn priority(&self) -> u32 {
        100
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.capabilities
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(exchanges())
    }

    async fn symbols(&self, exchange: &str, market: Market) -> Answer<Vec<String>> {
        self.calls.ask("symbols", &json!({ "exchange": exchange, "market": market })).await
    }

    async fn info(&self, at: &Instrument) -> Answer<Option<MarketInfo>> {
        self.calls.ask("marketInfo", at).await
    }

    async fn ticker(&self, at: &Instrument) -> Answer<Ticker> {
        self.calls.ask("ticker", at).await
    }

    async fn order_book(&self, at: &Instrument, limit: Option<usize>) -> Answer<OrderBook> {
        let Instrument { exchange, market, symbol } = at;
        let request = json!({ "exchange": exchange, "market": market, "symbol": symbol, "limit": limit });
        self.calls.ask("orderBook", &request).await
    }

    async fn trades(&self, at: &Instrument, since_us: Option<TsUs>, limit: Option<usize>) -> Answer<Trades> {
        let Instrument { exchange, market, symbol } = at;
        let request = json!({
            "exchange": exchange, "market": market, "symbol": symbol, "since_us": since_us, "limit": limit,
        });
        self.calls.ask("trades", &request).await
    }

    async fn candles(
        &self,
        at: &Instrument,
        timeframe: Timeframe,
        since_us: Option<TsUs>,
        limit: Option<usize>,
    ) -> Answer<Candles> {
        let Instrument { exchange, market, symbol } = at;
        let request = json!({
            "exchange": exchange, "market": market, "symbol": symbol,
            "timeframe": timeframe, "since_us": since_us, "limit": limit,
        });
        self.calls.ask("candles", &request).await
    }

    async fn futures_stats(&self, at: &Instrument) -> Answer<Option<FuturesStats>> {
        self.calls.ask("futuresStats", at).await
    }

    fn accounts(&self) -> Option<&dyn AccountReader> {
        Some(&*self.calls)
    }

    fn trader(&self) -> Option<&dyn Trader> {
        Some(&*self.calls)
    }

    fn stream<'a>(&'a self, request: &'a StreamRequest) -> Option<BoxStream<'a, Answer<Update>>> {
        let Instrument { exchange, market, symbol } = &request.at;
        let (kind, timeframe) = match request.kind {
            StreamKind::Ticker => ("ticker", None),
            StreamKind::Orderbook => ("orderbook", None),
            StreamKind::Trades => ("trades", None),
            StreamKind::Candles(timeframe) => ("candles", Some(timeframe)),
        };
        let asked = json!({
            "exchange": exchange, "market": market, "symbol": symbol, "type": kind, "timeframe": timeframe,
        });
        Some(stream::once(async move { self.calls.stream(&asked).await }).try_flatten().boxed())
    }

    async fn close(&self) {
        self.calls.close().await;
    }
}

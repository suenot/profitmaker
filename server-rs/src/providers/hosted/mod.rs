//! A provider that runs in a Bun process: ccxt, or one that a module brings. The other side of the conversation is
//! `packages/server/src/host/providerCalls.ts`.

mod account;
mod calls;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use async_trait::async_trait;
use futures_util::stream::{self, BoxStream};
use futures_util::{StreamExt, TryStreamExt};
use serde_json::json;

pub use self::calls::Calls;
use crate::contract::{
    Candles, FuturesStats, Instrument, Market, MarketInfo, OrderBook, ProviderCapabilities, ServedExchanges,
    StreamKind, Ticker, Timeframe, Trades, TsUs,
};
use crate::host::ProviderDescription;
use crate::market::{AccountReader, Answer, MarketProvider, StreamRequest, Trader, Update};
use crate::modules::Modules;

pub struct HostedProvider {
    about: Arc<ProviderDescription>,
    calls: Arc<Calls>,
}

impl HostedProvider {
    pub fn new(about: ProviderDescription, calls: Arc<Calls>) -> Self {
        Self { about: Arc::new(about), calls }
    }

    /// Those that the process of the modules has told about.
    pub fn all_of(modules: &Arc<Modules>) -> Vec<Arc<dyn MarketProvider>> {
        let hosted = |about: &Arc<ProviderDescription>| -> Arc<dyn MarketProvider> {
            let calls = Calls::Module { modules: Arc::clone(modules), provider: Arc::clone(about) };
            Arc::new(Self { about: Arc::clone(about), calls: Arc::new(calls) })
        };
        modules.providers().iter().map(hosted).collect()
    }
}

#[async_trait]
impl MarketProvider for HostedProvider {
    fn id(&self) -> &str {
        &self.about.id
    }

    fn display_name(&self) -> &str {
        &self.about.display_name
    }

    fn priority(&self) -> u32 {
        self.about.priority
    }

    fn module_id(&self) -> Option<&str> {
        self.about.module_id.as_deref()
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.about.capabilities
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(match &self.about.capabilities.exchanges {
            ServedExchanges::Listed(ids) => ids.clone(),
            // Such a provider has no list of its own.
            ServedExchanges::All => Vec::new(),
        })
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
        self.about.capabilities.trading.then_some(&*self.calls as &dyn AccountReader)
    }

    fn trader(&self) -> Option<&dyn Trader> {
        self.about.capabilities.trading.then_some(&*self.calls as &dyn Trader)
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

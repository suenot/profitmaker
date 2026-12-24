use async_trait::async_trait;

use crate::contract::{
    ApiError, Candles, FuturesStats, Instrument, Market, MarketInfo, OrderBook, ProviderCapabilities, Ticker,
    Timeframe, Trades, TsUs,
};

pub type Answer<T> = Result<T, ApiError>;

/// A source of market data. Its capabilities say what it can be asked for.
#[async_trait]
pub trait MarketProvider: Send + Sync {
    fn id(&self) -> &str;
    fn display_name(&self) -> &str;
    /// The lowest number is asked first.
    fn priority(&self) -> u32;
    fn capabilities(&self) -> &ProviderCapabilities;

    async fn exchanges(&self) -> Answer<Vec<String>>;
    async fn symbols(&self, exchange: &str, market: Market) -> Answer<Vec<String>>;
    /// `None`: the exchange does not list the symbol.
    async fn info(&self, at: &Instrument) -> Answer<Option<MarketInfo>>;
    async fn ticker(&self, at: &Instrument) -> Answer<Ticker>;
    async fn order_book(&self, at: &Instrument, limit: Option<usize>) -> Answer<OrderBook>;
    async fn trades(&self, at: &Instrument, since_us: Option<TsUs>, limit: Option<usize>) -> Answer<Trades>;
    async fn candles(
        &self,
        at: &Instrument,
        timeframe: Timeframe,
        since_us: Option<TsUs>,
        limit: Option<usize>,
    ) -> Answer<Candles>;
    /// `None`: the exchange has no contract for the symbol.
    async fn futures_stats(&self, at: &Instrument) -> Answer<Option<FuturesStats>>;
}

use async_trait::async_trait;
use futures_util::stream::BoxStream;

use crate::contract::{
    ApiError, Candles, FuturesStats, Instrument, Market, MarketInfo, OrderBook, ProviderCapabilities, StreamKind,
    Ticker, Timeframe, Trades, TsUs,
};

use super::{AccountReader, Trader};

pub type Answer<T> = Result<T, ApiError>;

/// What a live topic asks a provider for.
#[derive(Clone, Debug)]
pub struct StreamRequest {
    pub at: Instrument,
    pub kind: StreamKind,
}

/// A piece of a stream. It may repeat trades and candles that were sent before.
#[derive(Clone, Debug)]
pub enum Update {
    Ticker(Ticker),
    /// The whole book.
    Book(OrderBook),
    Trades(Trades),
    /// The bars that changed.
    Candles(Candles),
}

/// A source of market data. Its capabilities say what it can be asked for.
#[async_trait]
pub trait MarketProvider: Send + Sync {
    fn id(&self) -> &str;
    fn display_name(&self) -> &str;
    /// The lowest number is asked first.
    fn priority(&self) -> u32;
    /// The installed module it comes from. `None`: it is a part of the server.
    fn module_id(&self) -> Option<&str> {
        None
    }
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

    /// `None`: it knows nothing about accounts.
    fn accounts(&self) -> Option<&dyn AccountReader> {
        None
    }

    /// `None`: it only reads.
    fn trader(&self) -> Option<&dyn Trader> {
        None
    }

    /// Drops what it kept for accounts that nobody reads now.
    fn sweep(&self) {}

    /// The server stops: ends what the provider runs besides this process.
    async fn close(&self) {}

    /// Data that the exchange pushes. `None`: it does not; the server asks for the data again and
    /// again instead. The first error ends the stream.
    fn stream<'a>(&'a self, _request: &'a StreamRequest) -> Option<BoxStream<'a, Answer<Update>>> {
        None
    }
}

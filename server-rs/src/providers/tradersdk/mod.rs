//! Real exchanges, through the tradersdk library: one adapter per exchange and
//! market for public data, made when it is first asked for, and others for a
//! while that sign with the keys of an account.

mod accounts;
mod convert;
mod live;
mod open_orders;
mod order_id;
mod partners;
mod records;
mod stats;
#[cfg(test)]
mod tests;
mod trade;
mod venues;

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::stream::{self, BoxStream};
use futures_util::{StreamExt, TryStreamExt};
use tokio::time::timeout;
use tradersdk_providers::exchange::{Exchange, ExchangeResult, MarketType};

use self::accounts::SignedAdapters;
use self::convert::refused;
pub use self::partners::KucoinPartners;
use self::venues::{Connector, Real, VENUES};
use crate::contract::{
    ApiError, Candles, DataSupport, DataType, ErrorCode, FuturesStats, Instrument, Market, MarketInfo, OrderBook,
    ProviderCapabilities, ServedExchanges, StreamKind, StreamMode, Ticker, Timeframe, Trades, TsUs,
};
use crate::exchange_ids::ALIASES;
use crate::market::{AccountReader, Answer, MarketProvider, StreamRequest, Trader, Update};

/// The longest a call may take. The library gives up on one request sooner,
/// but a call may need several.
const PATIENCE: Duration = Duration::from_secs(20);

const BOOK_DEPTH: usize = 50;
const TRADES: usize = 100;
const CANDLES: usize = 500;
/// Shorter candles that the newest ones of a longer timeframe are put together
/// from. 500 candles of six hours would be 3000 of one hour: up to 20 s on an
/// exchange with small pages. The caller gets fewer and asks for earlier ones.
const PARTS: u32 = 1500;

/// By id and whether it is the futures market.
type Adapters = HashMap<(&'static str, bool), Arc<dyn Exchange>>;

/// The ids of the exchanges with an adapter, the other names among them.
fn served() -> impl Iterator<Item = &'static str> {
    VENUES.into_iter().chain(ALIASES.into_iter().map(|(alias, ..)| alias))
}

pub fn serves(exchange: &str) -> bool {
    served().any(|id| id == exchange)
}

pub struct TradersdkProvider {
    capabilities: ProviderCapabilities,
    connector: Box<dyn Connector>,
    open: Mutex<Adapters>,
    signed: SignedAdapters,
}

impl TradersdkProvider {
    pub fn new(partners: KucoinPartners) -> Self {
        Self::with(Box::new(Real::new(partners)))
    }

    fn with(connector: Box<dyn Connector>) -> Self {
        let polled = DataSupport { fetch: true, stream: Some(StreamMode::Pull) };
        let pushed = DataSupport { fetch: true, stream: Some(StreamMode::Push) };
        let asked = DataSupport { fetch: true, stream: None };
        let data = BTreeMap::from([
            (DataType::Ticker, polled),
            (DataType::Orderbook, pushed),
            (DataType::Trades, pushed),
            (DataType::Candles, polled),
            (DataType::FuturesStats, asked),
            (DataType::Balances, asked),
            (DataType::Orders, asked),
            (DataType::Positions, asked),
            (DataType::MyTrades, asked),
            (DataType::Leverage, asked),
            // Asked too, to be told that it cannot.
            (DataType::Ledger, asked),
            (DataType::Transfers, asked),
        ]);
        let capabilities = ProviderCapabilities {
            exchanges: ServedExchanges::Listed(served().map(str::to_owned).collect()),
            markets: vec![Market::Spot, Market::Margin, Market::Futures],
            data,
            trading: true,
        };
        Self { capabilities, connector, open: Mutex::default(), signed: SignedAdapters::default() }
    }

    fn venue(exchange: &str, market: Market) -> Answer<(&'static str, MarketType)> {
        let market = match market {
            // A margin account trades the spot market.
            Market::Spot | Market::Margin => MarketType::Spot,
            Market::Futures => MarketType::Swap,
        };
        let id = venues::find(exchange, market).ok_or_else(|| ApiError::new(ErrorCode::NotSupported))?;
        Ok((id, market))
    }

    fn exchange(&self, exchange: &str, market: Market) -> Answer<Arc<dyn Exchange>> {
        let (id, market) = Self::venue(exchange, market)?;
        let key = (id, market == MarketType::Swap);
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(found) = open.get(&key) {
            return Ok(Arc::clone(found));
        }
        let made = answered(self.connector.exchange(id, market, None))?;
        open.insert(key, Arc::clone(&made));
        Ok(made)
    }

    async fn live<'a>(&'a self, request: &'a StreamRequest) -> Answer<BoxStream<'a, Answer<Update>>> {
        let at = &request.at;
        let (id, market) = Self::venue(&at.exchange, at.market)?;
        let exchange = self.exchange(&at.exchange, at.market)?;
        let symbol = within(exchange.instrument(&at.symbol)).await?.native.clone();
        let stream = self.connector.stream(id, market).map_err(refused)?;
        match request.kind {
            StreamKind::Trades => live::trades(exchange, stream, symbol, at.clone()).await,
            StreamKind::Orderbook => live::books(stream, symbol, venues::live_depth(id), at.clone()).await,
            _ => Err(ApiError::new(ErrorCode::NotSupported)),
        }
    }
}

async fn in_time<T>(call: impl Future<Output = T>) -> Answer<T> {
    timeout(PATIENCE, call).await.map_err(|_| ApiError::new(ErrorCode::Timeout))
}

fn answered<T>(answer: ExchangeResult<T>) -> Answer<T> {
    answer.map_err(refused)
}

async fn within<T>(call: impl Future<Output = ExchangeResult<T>>) -> Answer<T> {
    answered(in_time(call).await?)
}

fn count(limit: usize) -> u32 {
    u32::try_from(limit).unwrap_or(u32::MAX)
}

#[async_trait]
impl MarketProvider for TradersdkProvider {
    fn id(&self) -> &str {
        "tradersdk"
    }

    fn display_name(&self) -> &str {
        "tradersdk"
    }

    fn priority(&self) -> u32 {
        50
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.capabilities
    }

    fn accounts(&self) -> Option<&dyn AccountReader> {
        Some(self)
    }

    fn trader(&self) -> Option<&dyn Trader> {
        Some(self)
    }

    fn sweep(&self) {
        self.signed.sweep();
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(VENUES.into_iter().map(str::to_owned).collect())
    }

    async fn symbols(&self, exchange: &str, market: Market) -> Answer<Vec<String>> {
        let exchange = self.exchange(exchange, market)?;
        let book = within(exchange.instruments()).await?;
        let active = book.all().iter().filter(|instrument| instrument.active);
        let mut symbols: Vec<String> = active.map(|instrument| instrument.symbol.clone()).collect();
        symbols.sort_unstable();
        Ok(symbols)
    }

    async fn info(&self, at: &Instrument) -> Answer<Option<MarketInfo>> {
        let exchange = self.exchange(&at.exchange, at.market)?;
        match within(exchange.instrument(&at.symbol)).await {
            Ok(found) => Ok(Some(convert::info(at, &found, &exchange.order_rules()))),
            Err(error) if error.code == ErrorCode::BadSymbol => Ok(None),
            Err(error) => Err(error),
        }
    }

    async fn ticker(&self, at: &Instrument) -> Answer<Ticker> {
        let exchange = self.exchange(&at.exchange, at.market)?;
        Ok(convert::ticker(at, &within(exchange.ticker(&at.symbol)).await?))
    }

    async fn order_book(&self, at: &Instrument, limit: Option<usize>) -> Answer<OrderBook> {
        let depth = limit.unwrap_or(BOOK_DEPTH);
        let exchange = self.exchange(&at.exchange, at.market)?;
        let book = within(exchange.order_book(&at.symbol, count(depth))).await?;
        Ok(convert::order_book(at, &book, depth))
    }

    async fn trades(&self, at: &Instrument, since_us: Option<TsUs>, limit: Option<usize>) -> Answer<Trades> {
        let exchange = self.exchange(&at.exchange, at.market)?;
        let latest = within(exchange.public_trades(&at.symbol, count(limit.unwrap_or(TRADES)))).await?;
        let mut trades = convert::trades(at, latest);
        if let Some(since_us) = since_us {
            trades.trades.retain(|trade| trade.ts_us >= since_us);
        }
        Ok(trades)
    }

    async fn candles(
        &self,
        at: &Instrument,
        timeframe: Timeframe,
        since_us: Option<TsUs>,
        limit: Option<usize>,
    ) -> Answer<Candles> {
        let limit = limit.unwrap_or(CANDLES);
        let exchange = self.exchange(&at.exchange, at.market)?;
        let intervals = convert::intervals(timeframe);
        let put_together = intervals.iter().any(|(_, parts)| *parts > 1);
        let since_us = since_us.map(|us| if put_together { convert::candle_start(us, timeframe) } else { us });
        for (n, &(interval, parts)) in intervals.iter().enumerate() {
            let last = n + 1 == intervals.len();
            let asked = count(limit).saturating_mul(parts);
            let asked = if parts > 1 && since_us.is_none() { asked.min(PARTS) } else { asked };
            match within(exchange.candles(&at.symbol, interval, since_us, asked)).await {
                Ok(found) if last || convert::in_step(&found, interval) => {
                    return Ok(convert::candles(at, timeframe, found, parts, limit, since_us.is_some()));
                }
                Err(error) if last || error.code != ErrorCode::NotSupported => return Err(error),
                _ => {}
            }
        }
        Err(ApiError::new(ErrorCode::NotSupported))
    }

    async fn futures_stats(&self, at: &Instrument) -> Answer<Option<FuturesStats>> {
        let exchange = self.exchange(&at.exchange, Market::Futures)?;
        stats::read(exchange.as_ref(), at).await
    }

    fn stream<'a>(&'a self, request: &'a StreamRequest) -> Option<BoxStream<'a, Answer<Update>>> {
        matches!(request.kind, StreamKind::Trades | StreamKind::Orderbook)
            .then(|| stream::once(self.live(request)).try_flatten().boxed())
    }
}

//! Trades and order books as the exchange sends them. The library connects
//! again by itself; a stream here ends only when the library gives up.

use std::cmp::Ordering;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::{Instant as Clock, sleep_until};
use tradersdk_providers::ExchangeError;
use tradersdk_providers::exchange::Exchange;
use tradersdk_providers::tradersdk_core::models::{
    BookUpdate, BookUpdateKind, MarketDataEvent, MarketDataSubscription, OrderbookLevel, PublicTrade, TakerSide,
};
use tradersdk_providers::tradersdk_core::traits::MarketDataStream;

use super::convert::{self, refused, time_or_now, trade_id};
use super::within;
use crate::contract::{ApiError, ErrorCode, Instrument, Level, OrderBook, Side, Trade, Trades, TsPrecision, TsUs};
use crate::market::{Answer, Update};
use crate::time::MS;

/// Events that may wait. The library stops reading when they are too many.
const WAITING: usize = 1024;
/// Trades asked for at the start and after a lost connection.
const SEED: u32 = 100;
/// Levels of a side that go on to the hub.
const SENT: usize = 100;
/// Levels of a side that are kept: those far from the price never come back
/// near it without an update of their own.
const KEPT: usize = 2000;
/// The shortest time between two books. A screen shows no more, and some
/// exchanges send a hundred changes a second.
const PACE: Duration = Duration::from_millis(50);

/// The events of one instrument. Its connection closes with it.
struct Feed {
    events: mpsc::Receiver<MarketDataEvent>,
    task: JoinHandle<()>,
}

impl Drop for Feed {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Feed {
    async fn open(stream: Box<dyn MarketDataStream>, wanted: MarketDataSubscription) -> Answer<Self> {
        let (events, task) =
            stream.subscribe(wanted, WAITING).await.map_err(|error| match error.downcast::<ExchangeError>() {
                Ok(error) => refused(error),
                Err(error) => {
                    tracing::warn!("{}: {error:#}", stream.exchange_name());
                    ApiError::new(ErrorCode::UpstreamUnavailable)
                }
            })?;
        Ok(Self { events, task })
    }

    /// Everything that has arrived; waits until there is something.
    async fn next(&mut self) -> Answer<Vec<MarketDataEvent>> {
        let mut events = Vec::new();
        if self.events.recv_many(&mut events, WAITING).await == 0 {
            return Err(ApiError::with(ErrorCode::UpstreamUnavailable, "the exchange ended the stream"));
        }
        Ok(events)
    }
}

/// Something that gives updates until its first error.
trait Updates: Send + 'static {
    fn next(&mut self) -> impl Future<Output = Answer<Update>> + Send;
}

fn updates<T: Updates>(from: T) -> BoxStream<'static, Answer<Update>> {
    stream::unfold(Some(from), |from| async move {
        let mut from = from?;
        let answer = from.next().await;
        let rest = answer.is_ok().then_some(from);
        Some((answer, rest))
    })
    .boxed()
}

pub async fn trades(
    exchange: Arc<dyn Exchange>,
    stream: Box<dyn MarketDataStream>,
    symbol: String,
    at: Instrument,
) -> Answer<BoxStream<'static, Answer<Update>>> {
    let wanted = MarketDataSubscription { symbols: vec![symbol.clone()], trades: true, book: false, book_depth: None };
    let feed = Feed::open(stream, wanted).await?;
    Ok(updates(Tape { exchange, symbol, at, feed, behind: true, since_us: 0 }))
}

struct Tape {
    exchange: Arc<dyn Exchange>,
    symbol: String,
    at: Instrument,
    feed: Feed,
    /// Trades may be missing: at the start and after a lost connection.
    behind: bool,
    /// Older trades have been sent, perhaps under another id.
    since_us: TsUs,
}

impl Tape {
    /// The last trades. The first answer comes even without any, so that a
    /// quiet market counts as subscribed.
    async fn catch_up(&mut self) -> Trades {
        let latest = within(self.exchange.public_trades(&self.symbol, SEED)).await.unwrap_or_default();
        let mut trades = convert::trades(&self.at, latest);
        trades.trades.retain(|trade| trade.ts_us >= self.since_us);
        if let Some(last) = trades.trades.last() {
            self.since_us = last.ts_us;
        }
        trades
    }
}

impl Updates for Tape {
    async fn next(&mut self) -> Answer<Update> {
        loop {
            if std::mem::take(&mut self.behind) {
                return Ok(Update::Trades(self.catch_up().await));
            }
            let mut trades = Vec::new();
            for event in self.feed.next().await? {
                match event {
                    MarketDataEvent::Trade(event) => trades.push(trade(event)),
                    MarketDataEvent::Reconnected { .. } | MarketDataEvent::Gap { .. } => self.behind = true,
                    MarketDataEvent::Book(_) => {}
                }
            }
            trades.retain(|trade| trade.ts_us >= self.since_us);
            if !trades.is_empty() {
                trades.sort_by_key(|trade| trade.ts_us);
                return Ok(Update::Trades(Trades {
                    instrument: self.at.clone(),
                    ts_precision: TsPrecision::Ms,
                    trades,
                }));
            }
        }
    }
}

fn trade(event: PublicTrade) -> Trade {
    let ts_us = time_or_now(Some(event.ts_exchange_ms * MS));
    let side = if event.taker_side == TakerSide::Sell { Side::Sell } else { Side::Buy };
    let (price, amount) = (event.price, event.quantity);
    let id = if event.trade_id.is_empty() { trade_id(ts_us, price, amount, side) } else { event.trade_id };
    Trade { id, ts_us, price, amount, side }
}

pub async fn books(
    stream: Box<dyn MarketDataStream>,
    symbol: String,
    depth: u32,
    at: Instrument,
) -> Answer<BoxStream<'static, Answer<Update>>> {
    let wanted = MarketDataSubscription { symbols: vec![symbol], trades: false, book: true, book_depth: Some(depth) };
    let feed = Feed::open(stream, wanted).await?;
    Ok(updates(Books { at, feed, book: Book::default(), sent: None }))
}

struct Books {
    at: Instrument,
    feed: Feed,
    book: Book,
    sent: Option<Clock>,
}

impl Updates for Books {
    async fn next(&mut self) -> Answer<Update> {
        if let Some(sent) = self.sent {
            sleep_until(sent + PACE).await;
        }
        loop {
            let mut changed = false;
            for event in self.feed.next().await? {
                changed |= self.book.apply(event);
            }
            if changed && self.book.whole {
                self.sent = Some(Clock::now());
                return Ok(Update::Book(self.book.shown(&self.at)));
            }
        }
    }
}

/// A side of the book, best price first.
#[derive(Default)]
struct Levels(Vec<Level>);

impl Levels {
    fn set(&mut self, level: &OrderbookLevel, order: fn(&f64, &f64) -> Ordering) {
        let at = self.0.binary_search_by(|[price, _]| order(price, &level.price));
        match (at, level.quantity > 0.0) {
            (Ok(index), true) => self.0[index][1] = level.quantity,
            (Ok(index), false) => drop(self.0.remove(index)),
            (Err(index), true) if index < KEPT => {
                self.0.insert(index, [level.price, level.quantity]);
                self.0.truncate(KEPT);
            }
            (Err(_), _) => {}
        }
    }
}

fn down(a: &f64, b: &f64) -> Ordering {
    b.total_cmp(a)
}

#[derive(Default)]
struct Book {
    bids: Levels,
    asks: Levels,
    /// False until a snapshot and after a lost update.
    whole: bool,
    ts_us: TsUs,
}

impl Book {
    /// Whether the book is another one now.
    fn apply(&mut self, event: MarketDataEvent) -> bool {
        match event {
            MarketDataEvent::Book(update) => self.update(&update),
            MarketDataEvent::Gap { .. } | MarketDataEvent::Reconnected { .. } => {
                self.whole = false;
                false
            }
            MarketDataEvent::Trade(_) => false,
        }
    }

    fn update(&mut self, update: &BookUpdate) -> bool {
        if update.kind == BookUpdateKind::Snapshot {
            *self = Self { whole: true, ..Self::default() };
        }
        if !self.whole {
            return false;
        }
        for level in &update.bids {
            self.bids.set(level, down);
        }
        for level in &update.asks {
            self.asks.set(level, f64::total_cmp);
        }
        self.ts_us = update.ts_exchange_ms * MS;
        true
    }

    fn shown(&self, at: &Instrument) -> OrderBook {
        let best = |side: &Levels| side.0.iter().take(SENT).copied().collect();
        OrderBook {
            instrument: at.clone(),
            ts_us: time_or_now(Some(self.ts_us)),
            ts_precision: TsPrecision::Ms,
            bids: best(&self.bids),
            asks: best(&self.asks),
        }
    }
}

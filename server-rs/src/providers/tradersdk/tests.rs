//! The provider against an exchange that answers what a test tells it.

mod accounts;
mod open_orders;
mod orders;

use std::sync::Mutex;

use futures_util::StreamExt;
use rust_decimal::Decimal;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tradersdk_providers::exchange::{self as sdk, Capabilities, Capability, InstrumentCache, OrderRules, OrderSide};
use tradersdk_providers::tradersdk_core::models::{
    BookUpdate, BookUpdateKind, MarketDataEvent, MarketDataSubscription, OrderbookLevel, PublicTrade, TakerSide,
};
use tradersdk_providers::tradersdk_core::traits::MarketDataStream;
use tradersdk_providers::{ErrorKind, ExchangeError};

use super::*;
use crate::contract::{Side, StatsSection, TsPrecision};
use crate::keys::ExchangeKeys;
use crate::market::carries_leverage;
use crate::time::{DAY, HOUR, MINUTE, SECOND, days_from_civil};

const T0: TsUs = 1_800_000_000 * SECOND;

fn dec(text: &str) -> Decimal {
    text.parse().unwrap()
}

/// What the exchange answers and what it was asked.
#[derive(Default)]
struct Script {
    ticker: Option<sdk::Ticker>,
    tape: Mutex<Vec<sdk::PublicTrade>>,
    /// The kind of error that every call for prices ends with.
    down: Option<ErrorKind>,
    /// Candles that the exchange does not have.
    lacks: Vec<sdk::Interval>,
    /// Candles asked for: the start and how many.
    asked: Mutex<Vec<(Option<i64>, u32)>>,
    /// The newest candle opens here; there are always as many as asked for.
    newest_us: i64,
    events: Mutex<Option<mpsc::Receiver<MarketDataEvent>>>,
    subscribed: Mutex<Vec<MarketDataSubscription>>,
    /// What the exchange holds for an account.
    account: accounts::Books,
    /// How the exchange treats orders.
    desk: orders::Desk,
    /// The API key of every adapter made, in order.
    connected: Mutex<Vec<Option<String>>>,
}

struct Fake {
    market: MarketType,
    cache: InstrumentCache,
    script: Arc<Script>,
}

impl Fake {
    fn answer<T>(&self, found: Option<T>, call: &str) -> ExchangeResult<T> {
        match self.script.down {
            Some(kind) => Err(ExchangeError::new(kind, "binance", "the words of the exchange")),
            None => found.ok_or_else(|| self.unsupported(call)),
        }
    }
}

#[async_trait]
impl Exchange for Fake {
    fn name(&self) -> &'static str {
        self.script.desk.name.unwrap_or("binance")
    }

    fn market_type(&self) -> MarketType {
        self.market
    }

    fn capabilities(&self) -> Capabilities {
        self.script.desk.capabilities()
    }

    fn order_rules(&self) -> OrderRules {
        self.script.desk.rules.unwrap_or(OrderRules::BASIC)
    }

    async fn connect_orders(&self) -> ExchangeResult<()> {
        self.script.desk.connect()
    }

    async fn account_events(&self, _buffer: usize) -> ExchangeResult<sdk::AccountStream> {
        self.script.desk.events()
    }

    async fn submit_order(&self, order: &sdk::PreparedOrder) -> ExchangeResult<sdk::OrderAck> {
        self.script.desk.submit(order).await
    }

    async fn cancel_order(&self, _symbol: &str, id: &sdk::OrderId) -> ExchangeResult<()> {
        self.script.desk.cancel(id)
    }

    async fn order(&self, symbol: &str, id: &sdk::OrderId) -> ExchangeResult<sdk::Order> {
        self.script.desk.look(symbol, id)
    }

    async fn set_leverage(&self, symbol: &str, leverage: u32) -> ExchangeResult<()> {
        self.script.desk.leverage(symbol, leverage)
    }

    fn instrument_cache(&self) -> &InstrumentCache {
        &self.cache
    }

    async fn load_instruments(&self) -> ExchangeResult<Vec<sdk::Instrument>> {
        let sized = |instrument: sdk::Instrument, tick, step| {
            instrument.with_tick(dec(tick)).with_sizes(dec(step), Some(dec(step)), None)
        };
        Ok(match self.market {
            MarketType::Spot => vec![sized(sdk::Instrument::spot("BTCUSDT", "BTC", "USDT"), "0.01", "0.00001")],
            _ => vec![
                sized(sdk::Instrument::perp("BTCUSD_PERP", "BTC", "USD", "BTC"), "0.1", "100"),
                sized(sdk::Instrument::perp("BTCUSDC", "BTC", "USDT", "USDC"), "0.1", "0.001"),
                sized(sdk::Instrument::perp("BTCUSDT", "BTC", "USDT", "USDT"), "0.1", "0.001"),
            ],
        })
    }

    async fn server_time_us(&self) -> ExchangeResult<i64> {
        Ok(T0)
    }

    async fn ticker(&self, _symbol: &str) -> ExchangeResult<sdk::Ticker> {
        self.answer(self.script.ticker.clone(), "ticker")
    }

    async fn candles(
        &self,
        _symbol: &str,
        interval: sdk::Interval,
        since_us: Option<i64>,
        limit: u32,
    ) -> ExchangeResult<Vec<sdk::Candle>> {
        if self.script.lacks.contains(&interval) {
            return Err(self.unsupported("candles"));
        }
        self.script.asked.lock().unwrap().push((since_us, limit));
        let length = i64::try_from(interval.to_seconds()).unwrap() * SECOND;
        let first = since_us.unwrap_or(self.script.newest_us - i64::from(limit - 1) * length);
        // Candle n: opens at n, 10 above and below it, closes at n + 1, volume 1.
        let candle = |n: u32| sdk::Candle {
            open_us: first + i64::from(n) * length,
            open: n.into(),
            high: (n + 10).into(),
            low: Decimal::from(n) - Decimal::TEN,
            close: (n + 1).into(),
            volume: Decimal::ONE,
            turnover: None,
        };
        self.answer(Some((0..limit).map(candle).collect()), "candles")
    }

    async fn public_trades(&self, _symbol: &str, _limit: u32) -> ExchangeResult<Vec<sdk::PublicTrade>> {
        self.answer(Some(self.script.tape.lock().unwrap().clone()), "public_trades")
    }

    async fn funding_rate(&self, symbol: &str) -> ExchangeResult<sdk::FundingRate> {
        let (rate, funding_us) = (dec("0.0001"), crate::time::now_us() + HOUR);
        let funding = sdk::FundingRate { symbol: symbol.into(), rate, funding_us, interval_us: Some(8 * HOUR) };
        self.answer(Some(funding), "funding_rate")
    }

    async fn open_interest(&self, symbol: &str) -> ExchangeResult<sdk::OpenInterest> {
        let quantity = dec("20");
        self.answer(Some(sdk::OpenInterest { symbol: symbol.into(), quantity, value: None, ts_us: None }), "interest")
    }

    async fn balances(&self) -> ExchangeResult<sdk::Balances> {
        self.answer(Some(self.script.account.balances(self.market)), "balances")
    }

    async fn positions(&self, symbol: Option<&str>) -> ExchangeResult<Vec<sdk::Position>> {
        self.answer(Some(self.script.account.positions(symbol)), "positions")
    }

    async fn open_orders(&self, symbol: Option<&str>) -> ExchangeResult<Vec<sdk::Order>> {
        self.script.account.ask("open", symbol)?;
        self.answer(Some(self.script.account.open.clone()), "open_orders")
    }

    async fn order_history(
        &self,
        symbol: Option<&str>,
        _since_us: Option<i64>,
        _limit: u32,
    ) -> ExchangeResult<Vec<sdk::Order>> {
        self.script.account.ask("history", symbol)?;
        self.answer(Some(self.script.account.finished.clone()), "order_history")
    }

    async fn fills(&self, symbol: Option<&str>, _since_us: Option<i64>, _limit: u32) -> ExchangeResult<Vec<sdk::Fill>> {
        self.script.account.ask("fills", symbol)?;
        self.answer(Some(self.script.account.fills.clone()), "fills")
    }
}

struct FakeStream(MarketType, Arc<Script>);

#[async_trait]
impl MarketDataStream for FakeStream {
    fn exchange_name(&self) -> &str {
        "binance"
    }

    fn market_type(&self) -> MarketType {
        self.0
    }

    async fn subscribe(
        &self,
        subscription: MarketDataSubscription,
        _buffer: usize,
    ) -> anyhow::Result<(mpsc::Receiver<MarketDataEvent>, JoinHandle<()>)> {
        self.1.subscribed.lock().unwrap().push(subscription);
        let events = self.1.events.lock().unwrap().take();
        let events = events.ok_or_else(|| ExchangeError::unsupported("binance", "a second stream"))?;
        Ok((events, tokio::spawn(std::future::pending())))
    }
}

struct Fakes(Arc<Script>);

impl Connector for Fakes {
    fn exchange(
        &self,
        _id: &'static str,
        market: MarketType,
        keys: Option<&ExchangeKeys>,
    ) -> ExchangeResult<Arc<dyn Exchange>> {
        self.0.connected.lock().unwrap().push(keys.map(|keys| keys.api_key.expose().to_owned()));
        Ok(Arc::new(Fake { market, cache: InstrumentCache::new(), script: Arc::clone(&self.0) }))
    }

    fn stream(&self, _id: &'static str, market: MarketType) -> ExchangeResult<Arc<dyn MarketDataStream>> {
        Ok(Arc::new(FakeStream(market, Arc::clone(&self.0))))
    }
}

fn provider(script: Script) -> (TradersdkProvider, Arc<Script>) {
    let script = Arc::new(script);
    (TradersdkProvider::with(Box::new(Fakes(Arc::clone(&script)))), script)
}

fn at(exchange: &str, market: Market, symbol: &str) -> Instrument {
    Instrument { exchange: exchange.into(), market, symbol: symbol.into() }
}

fn spot() -> Instrument {
    at("binance", Market::Spot, "BTC/USDT")
}

fn ticker() -> sdk::Ticker {
    sdk::Ticker {
        symbol: "BTC/USDT:USDT".into(),
        last: Some(dec("50100.1")),
        bid: Some(dec("50100")),
        ask: Some(dec("50100.2")),
        mark: Some(dec("50000")),
        index: None,
        high_24h: None,
        low_24h: None,
        open_24h: Some(dec("50000")),
        volume_24h: Some(dec("12.5")),
        turnover_24h: None,
        ts_us: Some(T0 + 1),
    }
}

#[tokio::test]
async fn an_alias_is_the_exchange_or_only_its_futures() {
    let (provider, _) = provider(Script::default());
    let code = async |exchange: &str, market, symbol: &str| {
        provider.info(&at(exchange, market, symbol)).await.map(|_| ()).map_err(|error| error.code)
    };
    assert_eq!(code("gateio", Market::Spot, "BTC/USDT").await, Ok(()));
    assert_eq!(code("krakenfutures", Market::Futures, "BTC/USDT:USDT").await, Ok(()));
    assert_eq!(code("krakenfutures", Market::Spot, "BTC/USDT").await, Err(ErrorCode::NotSupported));
    assert_eq!(code("nowhere", Market::Spot, "BTC/USDT").await, Err(ErrorCode::NotSupported));
}

/// The rule by which an order is checked holds without a connection, so it is a
/// list of its own. The library knows the same of each exchange.
#[test]
fn the_exchanges_whose_orders_carry_a_leverage_are_those_of_the_library() {
    let real = Real::new(KucoinPartners::default());
    let mut carriers = Vec::new();
    for id in VENUES {
        for (market, kind, symbol) in [
            (MarketType::Spot, sdk::InstrumentKind::Spot, "BTC/USDT"),
            (MarketType::Swap, sdk::InstrumentKind::Linear, "BTC/USDT:USDT"),
            (MarketType::Swap, sdk::InstrumentKind::Inverse, "BTC/USD:BTC"),
        ] {
            let Ok(exchange) = real.exchange(id, market, None) else { continue };
            let known = exchange.order_rules().leverage.contains(&kind);
            assert_eq!(carries_leverage(id, symbol), known, "{id} {symbol}");
            if known {
                carriers.push((id, kind));
            }
        }
    }
    assert_eq!(carriers.len(), 4, "{carriers:?}");
}

#[tokio::test]
async fn a_contract_is_one_unit_of_what_its_sizes_are_in() {
    let (provider, _) = provider(Script::default());
    let info = provider.info(&at("binance", Market::Futures, "BTC/USD:BTC")).await.unwrap().unwrap();
    assert_eq!((info.contract, info.linear, info.contract_size), (true, Some(false), Some(1.0)));
    assert_eq!((info.price_step, info.amount_step, info.settle.as_deref()), (Some(0.1), Some(100.0), Some("BTC")));
    let info = provider.info(&spot()).await.unwrap().unwrap();
    assert_eq!((info.contract, info.linear, info.contract_size), (false, None, None));
}

#[tokio::test]
async fn a_ticker_keeps_the_digits_and_the_time_of_the_exchange() {
    let (provider, _) = provider(Script { ticker: Some(ticker()), ..Script::default() });
    let ticker = provider.ticker(&spot()).await.unwrap();
    assert_eq!((ticker.last, ticker.bid, ticker.ask), (Some(50100.1), Some(50100.0), Some(50100.2)));
    assert_eq!((ticker.change_24h_pct, ticker.volume_24h_base), (Some(0.2002), Some(12.5)));
    assert_eq!((ticker.ts_us, ticker.ts_precision), (T0 + 1, TsPrecision::Us));
}

#[tokio::test]
async fn a_margin_market_has_the_prices_of_spot() {
    let (provider, script) = provider(Script { ticker: Some(ticker()), ..Script::default() });
    let margin = at("binance", Market::Margin, "BTC/USDT");
    let read = provider.ticker(&margin).await.unwrap();
    assert_eq!((read.last, read.instrument.market), (Some(50100.1), Market::Margin));
    // The instrument is the one that only the spot exchange lists, and no keys were used.
    assert!(!provider.info(&margin).await.unwrap().unwrap().contract);
    assert_eq!(*script.connected.lock().unwrap(), [None]);
}

#[tokio::test]
async fn an_error_of_the_exchange_has_a_code_and_not_its_words() {
    let cases = [
        (ErrorKind::Timeout, ErrorCode::Timeout),
        (ErrorKind::RateLimited, ErrorCode::RateLimited),
        (ErrorKind::SymbolNotFound, ErrorCode::BadSymbol),
        (ErrorKind::PermissionDenied, ErrorCode::ExchangeAccessDenied),
        (ErrorKind::Network, ErrorCode::UpstreamUnavailable),
    ];
    for (kind, code) in cases {
        let (provider, _) = provider(Script { down: Some(kind), ..Script::default() });
        let error = provider.ticker(&spot()).await.unwrap_err();
        assert_eq!(error.code, code);
        assert!(!error.message.contains("the words"), "{}", error.message);
    }
    let address =
        ExchangeError::new(ErrorKind::PermissionDenied, "bybit", "Unmatched IP, check your API key's bound IP");
    assert_eq!(refused(address).code, ErrorCode::ExchangeIpNotAllowed);
    let error = refused(ExchangeError::rate_limited("binance", Some(Duration::from_millis(1500))));
    assert_eq!(error.retry_after_ms, Some(1500));
}

#[tokio::test]
async fn three_minutes_are_put_together_from_one() {
    // The newest minute is the second of its three.
    let start = T0 - T0.rem_euclid(3 * MINUTE);
    let lacks = vec![sdk::Interval::M3];
    let (provider, script) = provider(Script { newest_us: start + MINUTE, lacks, ..Script::default() });
    let candles = provider.candles(&spot(), Timeframe::M3, None, Some(3)).await.unwrap().candles;
    assert_eq!(*script.asked.lock().unwrap(), [(None, 9)]);
    // Minutes 0..=8 are -7..=1 of the last start: the first one lacks its beginning.
    let times: Vec<_> = candles.iter().map(|candle| (candle.ts_us - start) / MINUTE).collect();
    assert_eq!(times, [-6, -3, 0]);
    let first = &candles[0];
    assert_eq!((first.open, first.close, first.high, first.low, first.volume), (1.0, 4.0, 13.0, -9.0, 3.0));
    assert_eq!((candles[2].open, candles[2].close, candles[2].volume), (7.0, 9.0, 2.0));
}

#[tokio::test]
async fn candles_since_a_moment_begin_with_the_one_it_is_in() {
    let start = T0 - T0.rem_euclid(6 * HOUR);
    for (lacks, asked) in [(vec![], 500), (vec![sdk::Interval::H6], 3000)] {
        let (provider, script) = provider(Script { lacks, ..Script::default() });
        let candles = provider.candles(&spot(), Timeframe::H6, Some(start + HOUR), Some(500)).await.unwrap().candles;
        assert_eq!(*script.asked.lock().unwrap(), [(Some(start), asked)]);
        assert_eq!((candles.len(), candles[0].ts_us, candles[1].ts_us), (500, start, start + 6 * HOUR));
    }
}

#[tokio::test]
async fn long_candles_that_start_at_another_hour_are_put_together_here() {
    let start = T0 - T0.rem_euclid(12 * HOUR);
    let (provider, script) = provider(Script { newest_us: start + 4 * HOUR, ..Script::default() });
    let candles = provider.candles(&spot(), Timeframe::H12, None, Some(2)).await.unwrap().candles;
    assert_eq!(*script.asked.lock().unwrap(), [(None, 2), (None, 6)]);
    let found: Vec<_> = candles.iter().map(|candle| (candle.ts_us, candle.volume)).collect();
    assert_eq!(found, [(start - 12 * HOUR, 3.0), (start, 2.0)]);
}

#[tokio::test]
async fn long_candles_come_from_hours_where_four_hours_are_out_of_step_too() {
    let start = T0 - T0.rem_euclid(12 * HOUR);
    let (provider, script) = provider(Script { newest_us: start + 5 * HOUR, ..Script::default() });
    let candles = provider.candles(&spot(), Timeframe::H12, None, Some(2)).await.unwrap().candles;
    assert_eq!(*script.asked.lock().unwrap(), [(None, 2), (None, 6), (None, 24)]);
    let found: Vec<_> = candles.iter().map(|candle| (candle.ts_us, candle.volume)).collect();
    assert_eq!(found, [(start - 12 * HOUR, 12.0), (start, 6.0)]);
}

#[tokio::test]
async fn the_newest_long_candles_are_as_many_as_come_soon() {
    let start = T0 - T0.rem_euclid(6 * HOUR);
    let lacks = vec![sdk::Interval::H6];
    let (provider, script) = provider(Script { newest_us: start, lacks, ..Script::default() });
    let candles = provider.candles(&spot(), Timeframe::H6, None, None).await.unwrap().candles;
    assert_eq!(*script.asked.lock().unwrap(), [(None, PARTS)]);
    assert_eq!((candles.len(), candles.last().unwrap().ts_us), (250, start));
}

#[tokio::test]
async fn a_month_begins_on_its_first_day() {
    let day = |year, month, day| days_from_civil(year, month, day) * DAY;
    let (provider, _) = provider(Script { newest_us: day(2028, 3, 2), ..Script::default() });
    let candles = provider.candles(&spot(), Timeframe::Month, None, Some(2)).await.unwrap().candles;
    let found: Vec<_> = candles.iter().map(|candle| (candle.ts_us, candle.volume)).collect();
    assert_eq!(found, [(day(2028, 2, 1), 29.0), (day(2028, 3, 1), 2.0)]);
}

#[tokio::test]
async fn seconds_are_not_offered() {
    let (provider, _) = provider(Script::default());
    let error = provider.candles(&spot(), Timeframe::S5, None, None).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::NotSupported);
}

#[tokio::test]
async fn futures_stats_of_a_spot_symbol_are_those_of_its_contract() {
    let (provider, _) = provider(Script { ticker: Some(ticker()), ..Script::default() });
    let asked = at("binance", Market::Futures, "BTC/USDT");
    let stats = provider.futures_stats(&asked).await.unwrap().unwrap();
    assert_eq!((stats.symbol.as_str(), stats.requested_symbol.as_str()), ("BTC/USDT:USDT", "BTC/USDT"));
    assert_eq!((stats.funding_rate, stats.funding_interval_hours), (Some(0.0001), Some(8.0)));
    assert!(stats.next_funding_ts_us.is_some());
    assert_eq!((stats.open_interest, stats.open_interest_value), (Some(20.0), Some(1_000_000.0)));
    assert!(stats.unsupported.is_empty() && stats.failed.is_empty());

    let unknown = at("binance", Market::Futures, "NOPE/USDT:USDT");
    assert!(provider.futures_stats(&unknown).await.unwrap().is_none());
}

#[tokio::test]
async fn futures_stats_name_the_part_that_is_missing() {
    let (provider, _) = provider(Script::default());
    let stats = provider.futures_stats(&at("binance", Market::Futures, "BTC/USD:BTC")).await.unwrap().unwrap();
    assert_eq!((stats.unsupported, stats.failed), (vec![StatsSection::Ticker], vec![]));
    // An inverse contract is counted in the quote currency already.
    assert_eq!((stats.last_price, stats.open_interest_value), (None, Some(20.0)));

    let down = Script { down: Some(ErrorKind::Network), ..Script::default() };
    let (provider, _) = self::provider(down);
    let error = provider.futures_stats(&at("binance", Market::Futures, "BTC/USD:BTC")).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::UpstreamUnavailable);
}

fn past(id: &str, ts_us: TsUs) -> sdk::PublicTrade {
    let (price, quantity) = (dec("50000"), dec("0.5"));
    sdk::PublicTrade { id: Some(id.into()), symbol: "BTC/USDT".into(), price, quantity, side: OrderSide::Sell, ts_us }
}

fn live(id: &str, ts_us: TsUs) -> MarketDataEvent {
    MarketDataEvent::Trade(PublicTrade {
        exchange: "binance".into(),
        symbol: "BTCUSDT".into(),
        trade_id: id.into(),
        price: 50001.0,
        quantity: 0.25,
        taker_side: TakerSide::Buy,
        ts_exchange_ms: ts_us / 1000,
        ts_local_ns: 0,
    })
}

fn book(kind: BookUpdateKind, bids: &[[f64; 2]], asks: &[[f64; 2]]) -> MarketDataEvent {
    let levels = |side: &[[f64; 2]]| {
        side.iter().map(|&[price, quantity]| OrderbookLevel { price, quantity }).collect::<Vec<_>>()
    };
    MarketDataEvent::Book(BookUpdate {
        exchange: "binance".into(),
        symbol: "BTCUSDT".into(),
        kind,
        bids: levels(bids),
        asks: levels(asks),
        first_seq: None,
        last_seq: None,
        prev_seq: None,
        ts_exchange_ms: T0 / 1000,
        ts_local_ns: 0,
    })
}

fn gap() -> MarketDataEvent {
    MarketDataEvent::Gap { exchange: "binance".into(), symbol: "BTCUSDT".into(), expected: None, got: None }
}

fn reconnected() -> MarketDataEvent {
    MarketDataEvent::Reconnected { exchange: "binance".into(), ts_local_ns: 0 }
}

/// A script whose stream sends what the sender gets.
fn streaming() -> (Script, mpsc::Sender<MarketDataEvent>) {
    let (events, received) = mpsc::channel(16);
    (Script { events: Mutex::new(Some(received)), ..Script::default() }, events)
}

fn ids(update: Option<Answer<Update>>) -> Vec<String> {
    match update {
        Some(Ok(Update::Trades(trades))) => trades.trades.into_iter().map(|trade| trade.id).collect(),
        _ => panic!("no trades came"),
    }
}

#[tokio::test(start_paused = true)]
async fn trades_begin_with_the_last_ones_and_are_read_again_after_a_cut() {
    let (script, events) = streaming();
    script.tape.lock().unwrap().extend([past("1", T0), past("2", T0 + SECOND)]);
    let (provider, script) = provider(script);
    let request = StreamRequest { at: spot(), kind: StreamKind::Trades };
    let mut updates = provider.stream(&request).unwrap();
    assert_eq!(ids(updates.next().await), ["1", "2"]);
    assert_eq!(script.subscribed.lock().unwrap()[0].symbols, ["BTCUSDT"]);

    // The stream may begin with trades that the first read has already given.
    events.send(live("old", T0)).await.unwrap();
    events.send(live("3", T0 + 2 * SECOND)).await.unwrap();
    assert_eq!(ids(updates.next().await), ["3"]);

    script.tape.lock().unwrap().extend([past("3", T0 + 2 * SECOND), past("4", T0 + 3 * SECOND)]);
    events.send(reconnected()).await.unwrap();
    // The hub knows the ids of 2 and 3 and passes only 4 on.
    assert_eq!(ids(updates.next().await), ["2", "3", "4"]);
    events.send(live("5", T0 + 4 * SECOND)).await.unwrap();
    assert_eq!(ids(updates.next().await), ["5"]);

    drop(events);
    let error = updates.next().await.unwrap().err().unwrap();
    assert_eq!(error.code, ErrorCode::UpstreamUnavailable);
    assert!(updates.next().await.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_book_is_whole_and_waits_for_a_snapshot_after_a_gap() {
    let (script, events) = streaming();
    let (provider, _) = provider(script);
    let request = StreamRequest { at: spot(), kind: StreamKind::Orderbook };
    let mut updates = provider.stream(&request).unwrap();
    let mut next = async || match updates.next().await {
        Some(Ok(Update::Book(book))) => (book.bids, book.asks),
        _ => panic!("no book came"),
    };

    // A change without a book to change says nothing.
    events.send(book(BookUpdateKind::Delta, &[[90.0, 1.0]], &[])).await.unwrap();
    let start = book(BookUpdateKind::Snapshot, &[[99.0, 1.0], [98.0, 2.0]], &[[101.0, 1.0], [102.0, 2.0]]);
    events.send(start).await.unwrap();
    assert_eq!(next().await, (vec![[99.0, 1.0], [98.0, 2.0]], vec![[101.0, 1.0], [102.0, 2.0]]));

    // One level is gone, one is changed, one is new.
    events.send(book(BookUpdateKind::Delta, &[[99.0, 0.0], [98.5, 3.0]], &[[101.0, 5.0]])).await.unwrap();
    assert_eq!(next().await, (vec![[98.5, 3.0], [98.0, 2.0]], vec![[101.0, 5.0], [102.0, 2.0]]));

    events.send(gap()).await.unwrap();
    events.send(book(BookUpdateKind::Delta, &[[98.5, 9.0]], &[])).await.unwrap();
    events.send(book(BookUpdateKind::Snapshot, &[[97.0, 1.0]], &[[103.0, 1.0]])).await.unwrap();
    assert_eq!(next().await, (vec![[97.0, 1.0]], vec![[103.0, 1.0]]));
}

#[tokio::test]
async fn a_stream_that_the_exchange_lacks_says_so_first() {
    let (provider, _) = provider(Script::default());
    let request = StreamRequest { at: spot(), kind: StreamKind::Trades };
    let error = provider.stream(&request).unwrap().next().await.unwrap().err().unwrap();
    assert_eq!(error.code, ErrorCode::NotSupported);
    assert!(provider.stream(&StreamRequest { at: spot(), kind: StreamKind::Ticker }).is_none());
}

#[test]
fn a_trade_without_an_id_gets_one_from_what_it_says() {
    assert_eq!(convert::trade_id(T0, 1.5, 2.0, Side::Sell), "1800000000000:1.5:2:sell");
}

use std::collections::BTreeMap;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use tokio::time::{Interval, MissedTickBehavior, interval};

use super::demo_accounts::DemoAccounts;
use crate::config::DemoSettings;
use crate::contract::{
    ApiError, Candles, ContractKind, DataSupport, DataType, ErrorCode, FuturesStats, Instrument, Market, MarketInfo,
    OrderBook, ProviderCapabilities, ServedExchanges, StreamKind, StreamMode, Ticker, Timeframe, Trades, TsPrecision,
    TsUs,
};
use crate::demo::{DemoMarket, Feed, MarketType, listed_symbols, market_for};
use crate::market::{AccountReader, Answer, MarketProvider, StreamRequest, Trader, Update, carries_leverage};

const DEFAULT_BOOK_DEPTH: usize = 50;
const DEFAULT_TRADES: usize = 100;
const DEFAULT_CANDLES: usize = 500;
/// Levels of each side in a book that is followed live.
const LIVE_BOOK_DEPTH: usize = 100;
/// Trades in one update after the first.
const MAX_NEW_TRADES: usize = 1000;

/// The exchanges it lists. It answers for any other id too.
const EXCHANGES: [&str; 18] = [
    "binance",
    "bingx",
    "bitfinex",
    "bitget",
    "bitmart",
    "bybit",
    "deribit",
    "gate",
    "htx",
    "hyperliquid",
    "kraken",
    "kucoin",
    "lbank",
    "mexc",
    "okx",
    "phemex",
    "weex",
    "xt",
];

/// Invented market data for any exchange and symbol, the same on every start.
pub struct DemoProvider {
    settings: DemoSettings,
    accounts: DemoAccounts,
    capabilities: ProviderCapabilities,
}

impl DemoProvider {
    pub fn new(settings: DemoSettings) -> Self {
        let live = DataSupport { fetch: true, stream: Some(StreamMode::Push) };
        let read = DataSupport { fetch: true, stream: None };
        let data = BTreeMap::from([
            (DataType::Ticker, live),
            (DataType::Orderbook, live),
            (DataType::Trades, live),
            (DataType::Candles, live),
            (DataType::FuturesStats, read),
            (DataType::Balances, read),
            (DataType::Orders, read),
            (DataType::Positions, read),
            (DataType::MyTrades, read),
            (DataType::Ledger, read),
            (DataType::Leverage, read),
            (DataType::Transfers, read),
        ]);
        let markets = vec![Market::Spot, Market::Futures];
        let capabilities = ProviderCapabilities { exchanges: ServedExchanges::All, markets, data, trading: false };
        Self { settings, accounts: DemoAccounts::new(settings), capabilities }
    }

    /// The market of a symbol and its data. The symbol alone says whether it is a contract.
    fn open(&self, exchange: &str, symbol: &str) -> Answer<(TsUs, DemoMarket, Feed)> {
        let now_us = self.settings.now_us();
        let exchange = exchange_id(exchange)?;
        let market = market_for(symbol, now_us)?;
        Ok((now_us, market.clone(), Feed::new(self.settings.seed, &exchange, market)))
    }
}

/// Lower case; only what can be an exchange id.
pub(super) fn exchange_id(raw: &str) -> Answer<String> {
    let id = raw.to_lowercase();
    let starts_well = id.starts_with(|c: char| c.is_ascii_alphanumeric());
    if starts_well && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)) {
        return Ok(id);
    }
    let reason = "exchange id must be 1 to 64 letters, digits, dots, dashes or underscores";
    Err(ApiError::because(ErrorCode::BadRequest, reason))
}

/// One subscription to invented data.
struct Live {
    settings: DemoSettings,
    request: StreamRequest,
    feed: Feed,
    ticks: Interval,
    last_trade_us: Option<TsUs>,
}

impl Live {
    fn open(provider: &DemoProvider, request: &StreamRequest) -> Answer<Self> {
        if request.kind == StreamKind::Candles(Timeframe::Month) {
            return Err(ApiError::because(ErrorCode::NotSupported, "demo venue does not support 1M candles"));
        }
        let (_, _, feed) = provider.open(&request.at.exchange, &request.at.symbol)?;
        let every = match request.kind {
            StreamKind::Orderbook => Duration::from_millis(250),
            StreamKind::Trades => Duration::from_millis(500),
            StreamKind::Ticker | StreamKind::Candles(_) => Duration::from_secs(1),
        };
        let mut ticks = interval(every);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        Ok(Self { settings: provider.settings, request: request.clone(), feed, ticks, last_trade_us: None })
    }

    async fn next(&mut self) -> Update {
        self.ticks.tick().await;
        let now_us = self.settings.now_us();
        let (at, feed) = (&self.request.at, &mut self.feed);
        match self.request.kind {
            StreamKind::Ticker => Update::Ticker(ticker(at, feed, now_us)),
            StreamKind::Orderbook => Update::Book(order_book(at, feed, now_us, LIVE_BOOK_DEPTH)),
            StreamKind::Trades => {
                let limit = if self.last_trade_us.is_some() { MAX_NEW_TRADES } else { DEFAULT_TRADES };
                let trades = feed.trades(now_us, self.last_trade_us, limit);
                self.last_trade_us = trades.last().map(|trade| trade.ts_us).or(self.last_trade_us);
                Update::Trades(Trades { instrument: at.clone(), ts_precision: TsPrecision::Us, trades })
            }
            StreamKind::Candles(timeframe) => {
                let candles = feed.candles(now_us, timeframe.us(), None, 1);
                Update::Candles(Candles { instrument: at.clone(), timeframe, ts_precision: TsPrecision::Us, candles })
            }
        }
    }
}

fn ticker(at: &Instrument, feed: &mut Feed, now_us: TsUs) -> Ticker {
    let ticker = feed.ticker(now_us);
    Ticker {
        instrument: at.clone(),
        ts_us: ticker.ts_us,
        ts_precision: TsPrecision::Us,
        bid: Some(ticker.bid),
        ask: Some(ticker.ask),
        last: Some(ticker.last),
        bid_size: Some(ticker.bid_size),
        ask_size: Some(ticker.ask_size),
        open_24h: Some(ticker.open),
        high_24h: Some(ticker.high),
        low_24h: Some(ticker.low),
        volume_24h_base: Some(ticker.base_volume),
        volume_24h_quote: Some(ticker.quote_volume),
        change_24h_pct: Some(ticker.change_pct),
    }
}

fn order_book(at: &Instrument, feed: &mut Feed, now_us: TsUs, depth: usize) -> OrderBook {
    let (ts_us, bids, asks) = feed.order_book(now_us, depth);
    OrderBook { instrument: at.clone(), ts_us, ts_precision: TsPrecision::Us, bids, asks }
}

#[async_trait]
impl MarketProvider for DemoProvider {
    fn id(&self) -> &str {
        "demo"
    }

    fn display_name(&self) -> &str {
        "Demo (invented data)"
    }

    fn priority(&self) -> u32 {
        100
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.capabilities
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(EXCHANGES.map(str::to_owned).to_vec())
    }

    async fn symbols(&self, exchange: &str, market: Market) -> Answer<Vec<String>> {
        exchange_id(exchange)?;
        let mut symbols = listed_symbols(market == Market::Futures, self.settings.now_us());
        symbols.sort_unstable();
        Ok(symbols)
    }

    async fn info(&self, at: &Instrument) -> Answer<Option<MarketInfo>> {
        exchange_id(&at.exchange)?;
        let market = match market_for(&at.symbol, self.settings.now_us()) {
            Ok(market) => market,
            Err(error) if error.code == ErrorCode::BadSymbol => return Ok(None),
            Err(error) => return Err(error),
        };
        let contract = market.contract();
        Ok(Some(MarketInfo {
            instrument: at.clone(),
            settle: contract.then(|| market.quote.clone()),
            active: market.active,
            contract,
            linear: contract.then_some(true),
            contract_size: contract.then_some(1.0),
            expiry_ts_us: market.expiry_us,
            price_step: Some(market.tick),
            amount_step: Some(market.step),
            min_amount: Some(market.step),
            max_amount: None,
            min_cost: Some(market.min_cost),
            min_price: Some(market.tick),
            max_price: None,
            trigger_orders: Some(true),
            attached_tp_sl: Some(true),
            order_leverage: carries_leverage(&at.exchange, &at.symbol),
            margin_modes: Vec::new(),
            margin_loans: Vec::new(),
            base: market.base,
            quote: market.quote,
        }))
    }

    async fn ticker(&self, at: &Instrument) -> Answer<Ticker> {
        let (now_us, _, mut feed) = self.open(&at.exchange, &at.symbol)?;
        Ok(ticker(at, &mut feed, now_us))
    }

    async fn order_book(&self, at: &Instrument, limit: Option<usize>) -> Answer<OrderBook> {
        let (now_us, _, mut feed) = self.open(&at.exchange, &at.symbol)?;
        Ok(order_book(at, &mut feed, now_us, limit.unwrap_or(DEFAULT_BOOK_DEPTH)))
    }

    async fn trades(&self, at: &Instrument, since_us: Option<TsUs>, limit: Option<usize>) -> Answer<Trades> {
        let (now_us, _, mut feed) = self.open(&at.exchange, &at.symbol)?;
        let trades = feed.trades(now_us, since_us, limit.unwrap_or(DEFAULT_TRADES));
        Ok(Trades { instrument: at.clone(), ts_precision: TsPrecision::Us, trades })
    }

    async fn candles(
        &self,
        at: &Instrument,
        timeframe: Timeframe,
        since_us: Option<TsUs>,
        limit: Option<usize>,
    ) -> Answer<Candles> {
        if timeframe == Timeframe::Month {
            let reason = "demo venue has no 1M candles; it has 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d, 1w";
            return Err(ApiError::because(ErrorCode::BadRequest, reason));
        }
        let (now_us, _, mut feed) = self.open(&at.exchange, &at.symbol)?;
        let candles = feed.candles(now_us, timeframe.us(), since_us, limit.unwrap_or(DEFAULT_CANDLES));
        Ok(Candles { instrument: at.clone(), timeframe, ts_precision: TsPrecision::Us, candles })
    }

    async fn futures_stats(&self, at: &Instrument) -> Answer<Option<FuturesStats>> {
        let now_us = self.settings.now_us();
        let Ok(asked) = market_for(&at.symbol, now_us) else { return Ok(None) };
        // A spot symbol and an expired contract stand for the perpetual contract of the pair.
        let symbol = if asked.contract() && asked.active {
            asked.symbol
        } else {
            format!("{}/{}:{}", asked.base, asked.quote, asked.quote)
        };
        let (_, market, mut feed) = self.open(&at.exchange, &symbol)?;
        let stats = feed.stats(now_us);
        Ok(Some(FuturesStats {
            exchange: at.exchange.clone(),
            market: at.market,
            symbol,
            requested_symbol: at.symbol.clone(),
            kind: if market.kind == MarketType::Future { ContractKind::Future } else { ContractKind::Swap },
            settle: Some(market.quote.clone()),
            base: Some(market.base),
            quote: Some(market.quote),
            linear: Some(true),
            contract_size: Some(1.0),
            expiry_ts_us: market.expiry_us,
            last_price: Some(stats.ticker.last),
            mark_price: Some(stats.ticker.last),
            index_price: Some(stats.index),
            change_24h_pct: Some(stats.ticker.change_pct),
            volume_24h_quote: Some(stats.ticker.quote_volume),
            funding_rate: stats.funding.map(|funding| funding.rate),
            predicted_funding_rate: stats.funding.map(|funding| funding.next_rate),
            funding_interval_hours: stats.funding.map(|funding| funding.interval_hours),
            next_funding_ts_us: stats.funding.map(|funding| funding.next_us),
            open_interest: Some(stats.open_interest),
            open_interest_value: Some(stats.open_interest_value),
            ts_us: now_us,
            ts_precision: TsPrecision::Us,
            unsupported: Vec::new(),
            failed: Vec::new(),
        }))
    }

    fn accounts(&self) -> Option<&dyn AccountReader> {
        Some(&self.accounts)
    }

    fn trader(&self) -> Option<&dyn Trader> {
        Some(&self.accounts)
    }

    fn stream<'a>(&'a self, request: &'a StreamRequest) -> Option<BoxStream<'a, Answer<Update>>> {
        let live = match Live::open(self, request) {
            Ok(live) => live,
            Err(error) => return Some(stream::iter([Err(error)]).boxed()),
        };
        Some(stream::unfold(live, async |mut live| Some((Ok(live.next().await), live))).boxed())
    }
}

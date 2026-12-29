//! From the types of the tradersdk library to those of the contract.

use std::sync::LazyLock;

use regex_lite::Regex;
use rust_decimal::Decimal;
use tradersdk_providers::exchange as sdk;
use tradersdk_providers::{ErrorKind, ExchangeError};

use crate::contract::{
    ApiError, Candle, Candles, ErrorCode, Instrument, Level, MarketInfo, OrderBook, Side, Ticker, Timeframe, Trade,
    Trades, TsPrecision, TsUs,
};
use crate::market::carries_leverage;
use crate::time::{DAY, MS, civil_from_days, days_from_civil, now_us};

/// The number that the exchange wrote: parsing its digits rounds once.
pub fn number(value: Decimal) -> f64 {
    value.to_string().parse().unwrap_or_default()
}

pub fn positive(value: Decimal) -> Option<f64> {
    (value > Decimal::ZERO).then(|| number(value))
}

/// Milliseconds, unless a time says more.
pub fn precision(times: impl IntoIterator<Item = TsUs>) -> TsPrecision {
    if times.into_iter().any(|ts_us| ts_us % MS != 0) { TsPrecision::Us } else { TsPrecision::Ms }
}

/// The time of the exchange, or now in milliseconds when it gave none.
pub fn time_or_now(ts_us: Option<TsUs>) -> TsUs {
    ts_us.filter(|ts_us| *ts_us > 0).unwrap_or_else(|| now_us() / MS * MS)
}

/// Whether the keys are good, but not from the address of this server.
fn is_about_the_address(error: &ExchangeError) -> bool {
    let text = error.to_string().to_lowercase();
    ["unmatched ip", "bound ip", "ip address"].iter().any(|words| text.contains(words))
}

/// Longer than any word: a key, a signature or an id.
static LONG_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9+/=_-]{24,}").expect("a valid pattern"));
const LONGEST_REASON: usize = 160;

/// What the exchange said, short and without anything that looks like a key.
fn reason(error: &ExchangeError) -> Option<String> {
    let text = LONG_WORD.replace_all(error.message(), "…");
    let words: Vec<&str> =
        text.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect();
    let text = words.join(" ");
    let text = text.trim_end_matches('.');
    if text.is_empty() || text.eq_ignore_ascii_case("ok") {
        None
    } else if text.chars().count() > LONGEST_REASON {
        Some(text.chars().take(LONGEST_REASON - 1).chain(['…']).collect())
    } else {
        Some(text.to_owned())
    }
}

/// An error that the person can do something about once they know the reason.
pub fn with_reason(code: ErrorCode, error: &ExchangeError) -> ApiError {
    reason(error).map_or_else(|| ApiError::new(code), |reason| ApiError::because(code, &reason))
}

pub fn refused(error: ExchangeError) -> ApiError {
    let code = match error.kind() {
        ErrorKind::InsufficientFunds => return with_reason(ErrorCode::InsufficientFunds, &error),
        ErrorKind::InvalidOrder | ErrorKind::OrderRejected => return with_reason(ErrorCode::InvalidOrder, &error),
        ErrorKind::OrderNotFound => ErrorCode::NotFound,
        ErrorKind::Timeout => ErrorCode::Timeout,
        ErrorKind::RateLimited => ErrorCode::RateLimited,
        ErrorKind::SymbolNotFound => ErrorCode::BadSymbol,
        ErrorKind::Unsupported => ErrorCode::NotSupported,
        ErrorKind::Authentication | ErrorKind::PermissionDenied if is_about_the_address(&error) => {
            ErrorCode::ExchangeIpNotAllowed
        }
        ErrorKind::Authentication | ErrorKind::PermissionDenied => ErrorCode::ExchangeAccessDenied,
        _ => ErrorCode::UpstreamUnavailable,
    };
    // The client gets a fixed text, so the reason must be somewhere.
    if code == ErrorCode::UpstreamUnavailable {
        tracing::warn!("{}: {error}", error.exchange());
    }
    let mut refused = ApiError::new(code);
    refused.retry_after_ms = error.retry_after().and_then(|wait| u64::try_from(wait.as_millis()).ok());
    refused
}

const TRIGGERED: [sdk::OrderType; 4] = [
    sdk::OrderType::StopMarket,
    sdk::OrderType::StopLimit,
    sdk::OrderType::TakeProfitMarket,
    sdk::OrderType::TakeProfitLimit,
];

/// Sizes are in base coins, on inverse contracts in the quote currency, so a
/// contract is one unit whatever the exchange calls a contract.
pub fn info(at: &Instrument, from: &sdk::Instrument, rules: &sdk::OrderRules) -> MarketInfo {
    let contract = from.market_type == sdk::MarketType::Swap;
    MarketInfo {
        instrument: at.clone(),
        base: from.base.clone(),
        quote: from.quote.clone(),
        settle: from.settle.clone(),
        active: from.active,
        contract,
        linear: contract.then_some(from.kind == sdk::InstrumentKind::Linear),
        contract_size: contract.then_some(1.0),
        expiry_ts_us: None,
        // The step of the other rules depends on the price.
        price_step: match &from.price_rule {
            sdk::PriceRule::Tick(tick) => positive(*tick),
            _ => None,
        },
        amount_step: positive(from.qty_step),
        min_amount: from.min_qty.and_then(positive),
        max_amount: from.max_qty.and_then(positive),
        min_cost: from.min_notional.and_then(positive),
        min_price: None,
        max_price: None,
        // Only where every kind is taken: the server keeps a trigger order that the exchange would refuse.
        trigger_orders: Some(TRIGGERED.into_iter().all(|kind| rules.accepts(kind))),
        attached_tp_sl: Some(rules.attached_exits),
        order_leverage: carries_leverage(&at.exchange, &at.symbol),
        margin_modes: Vec::new(),
        margin_loans: Vec::new(),
    }
}

pub fn change_pct(open: Option<Decimal>, last: Option<Decimal>) -> Option<f64> {
    let (open, last) = (open.filter(|open| *open > Decimal::ZERO)?, last?);
    Some(number(((last - open) / open * Decimal::ONE_HUNDRED).round_dp(6)))
}

pub fn ticker(at: &Instrument, from: &sdk::Ticker) -> Ticker {
    let ts_us = time_or_now(from.ts_us);
    Ticker {
        instrument: at.clone(),
        ts_us,
        ts_precision: precision([ts_us]),
        bid: from.bid.map(number),
        ask: from.ask.map(number),
        last: from.last.map(number),
        bid_size: None,
        ask_size: None,
        open_24h: from.open_24h.map(number),
        high_24h: from.high_24h.map(number),
        low_24h: from.low_24h.map(number),
        volume_24h_base: from.volume_24h.map(number),
        volume_24h_quote: from.turnover_24h.map(number),
        change_24h_pct: change_pct(from.open_24h, from.last),
    }
}

pub fn order_book(at: &Instrument, from: &sdk::OrderBook, depth: usize) -> OrderBook {
    let levels = |side: &[sdk::BookLevel]| -> Vec<Level> {
        let real = side.iter().filter(|level| level.quantity > Decimal::ZERO);
        real.take(depth).map(|level| [number(level.price), number(level.quantity)]).collect()
    };
    let ts_us = time_or_now(from.ts_us);
    OrderBook {
        instrument: at.clone(),
        ts_us,
        ts_precision: precision([ts_us]),
        bids: levels(&from.bids),
        asks: levels(&from.asks),
    }
}

/// The id of a trade that the exchange gave none.
pub fn trade_id(ts_us: TsUs, price: f64, amount: f64, side: Side) -> String {
    let side = if side == Side::Buy { "buy" } else { "sell" };
    format!("{}:{price}:{amount}:{side}", ts_us / MS)
}

pub fn trades(at: &Instrument, from: Vec<sdk::PublicTrade>) -> Trades {
    let mut trades: Vec<Trade> = from
        .into_iter()
        .map(|trade| {
            let (price, amount) = (number(trade.price), number(trade.quantity));
            let side = if trade.side == sdk::OrderSide::Sell { Side::Sell } else { Side::Buy };
            let ts_us = time_or_now(Some(trade.ts_us));
            let id = trade.id.filter(|id| !id.is_empty()).unwrap_or_else(|| trade_id(ts_us, price, amount, side));
            Trade { id, ts_us, price, amount, side }
        })
        .collect();
    trades.sort_by_key(|trade| trade.ts_us);
    Trades { instrument: at.clone(), ts_precision: precision(trades.iter().map(|trade| trade.ts_us)), trades }
}

/// The intervals of the library that give candles of a timeframe, best first,
/// and how many of them make one candle. An exchange may lack any but the last.
/// Empty: no exchange has candles this short.
pub fn intervals(timeframe: Timeframe) -> &'static [(sdk::Interval, u32)] {
    use sdk::Interval;
    match timeframe {
        Timeframe::S5 | Timeframe::S15 | Timeframe::S30 => &[],
        Timeframe::M1 => &[(Interval::M1, 1)],
        Timeframe::M3 => &[(Interval::M3, 1), (Interval::M1, 3)],
        Timeframe::M5 => &[(Interval::M5, 1)],
        Timeframe::M15 => &[(Interval::M15, 1)],
        Timeframe::M30 => &[(Interval::M30, 1)],
        Timeframe::H1 => &[(Interval::H1, 1)],
        Timeframe::H2 => &[(Interval::H2, 1), (Interval::H1, 2)],
        Timeframe::H4 => &[(Interval::H4, 1), (Interval::H1, 4)],
        Timeframe::H6 => &[(Interval::H6, 1), (Interval::H1, 6)],
        Timeframe::H12 => &[(Interval::H12, 1), (Interval::H4, 3), (Interval::H1, 12)],
        Timeframe::D1 => &[(Interval::D1, 1)],
        Timeframe::W1 => &[(Interval::W1, 1)],
        Timeframe::Month => &[(Interval::D1, 31)],
    }
}

/// Whether the candles are counted from midnight UTC. Some exchanges count
/// those of several hours from another hour.
pub fn in_step(candles: &[sdk::Candle], interval: sdk::Interval) -> bool {
    let length = TsUs::try_from(interval.to_seconds()).unwrap_or(TsUs::MAX).saturating_mul(1_000_000);
    candles.iter().all(|candle| candle.open_us.rem_euclid(length) == 0)
}

/// Start of the candle that a time belongs to. Only for the timeframes that
/// are put together here: a day or a week starts when the exchange says so.
pub fn candle_start(ts_us: TsUs, timeframe: Timeframe) -> TsUs {
    if timeframe == Timeframe::Month {
        let (year, month, _) = civil_from_days(ts_us.div_euclid(DAY));
        return days_from_civil(year, month, 1) * DAY;
    }
    ts_us - ts_us.rem_euclid(timeframe.us())
}

/// Puts candles of a longer timeframe together. A first one that lacks its
/// beginning is left out, unless there is nothing else.
fn merged(candles: Vec<Candle>, timeframe: Timeframe) -> Vec<Candle> {
    let cut = candles.first().is_some_and(|first| first.ts_us != candle_start(first.ts_us, timeframe));
    let mut merged: Vec<Candle> = Vec::new();
    for candle in candles {
        let ts_us = candle_start(candle.ts_us, timeframe);
        match merged.last_mut().filter(|last| last.ts_us == ts_us) {
            Some(last) => {
                last.high = last.high.max(candle.high);
                last.low = last.low.min(candle.low);
                last.close = candle.close;
                last.volume += candle.volume;
            }
            None => merged.push(Candle { ts_us, ..candle }),
        }
    }
    if cut && merged.len() > 1 {
        merged.remove(0);
    }
    merged
}

/// `parts`: how many of the candles make one.
/// `from_start`: the first `limit` candles are wanted, not the last.
pub fn candles(
    at: &Instrument,
    timeframe: Timeframe,
    from: Vec<sdk::Candle>,
    parts: u32,
    limit: usize,
    from_start: bool,
) -> Candles {
    let mut candles: Vec<Candle> = from
        .into_iter()
        .map(|candle| Candle {
            ts_us: candle.open_us,
            open: number(candle.open),
            high: number(candle.high),
            low: number(candle.low),
            close: number(candle.close),
            volume: number(candle.volume).max(0.0),
        })
        .collect();
    candles.sort_by_key(|candle| candle.ts_us);
    if parts > 1 {
        candles = merged(candles, timeframe);
    }
    if from_start {
        candles.truncate(limit);
    } else {
        candles.drain(..candles.len().saturating_sub(limit));
    }
    let ts_precision = precision(candles.iter().map(|candle| candle.ts_us));
    Candles { instrument: at.clone(), timeframe, ts_precision, candles }
}

use serde::{Deserialize, Serialize};

use super::{MarginLoan, MarginMode};
use crate::time::{DAY, HOUR, MINUTE, SECOND};

/// Every time in the contract is integer microseconds since the epoch.
pub type TsUs = i64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Market {
    #[default]
    Spot,
    Margin,
    Futures,
}

impl Market {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Spot => "spot",
            Self::Margin => "margin",
            Self::Futures => "futures",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Timeframe {
    #[serde(rename = "5s")]
    S5,
    #[serde(rename = "15s")]
    S15,
    #[serde(rename = "30s")]
    S30,
    #[default]
    #[serde(rename = "1m")]
    M1,
    #[serde(rename = "3m")]
    M3,
    #[serde(rename = "5m")]
    M5,
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "30m")]
    M30,
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "2h")]
    H2,
    #[serde(rename = "4h")]
    H4,
    #[serde(rename = "6h")]
    H6,
    #[serde(rename = "12h")]
    H12,
    #[serde(rename = "1d")]
    D1,
    #[serde(rename = "1w")]
    W1,
    #[serde(rename = "1M")]
    Month,
}

impl Timeframe {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::S5 => "5s",
            Self::S15 => "15s",
            Self::S30 => "30s",
            Self::M1 => "1m",
            Self::M3 => "3m",
            Self::M5 => "5m",
            Self::M15 => "15m",
            Self::M30 => "30m",
            Self::H1 => "1h",
            Self::H2 => "2h",
            Self::H4 => "4h",
            Self::H6 => "6h",
            Self::H12 => "12h",
            Self::D1 => "1d",
            Self::W1 => "1w",
            Self::Month => "1M",
        }
    }

    /// The length of a bar; a month counts as 30 days.
    pub fn us(self) -> i64 {
        match self {
            Self::S5 => 5 * SECOND,
            Self::S15 => 15 * SECOND,
            Self::S30 => 30 * SECOND,
            Self::M1 => MINUTE,
            Self::M3 => 3 * MINUTE,
            Self::M5 => 5 * MINUTE,
            Self::M15 => 15 * MINUTE,
            Self::M30 => 30 * MINUTE,
            Self::H1 => HOUR,
            Self::H2 => 2 * HOUR,
            Self::H4 => 4 * HOUR,
            Self::H6 => 6 * HOUR,
            Self::H12 => 12 * HOUR,
            Self::D1 => DAY,
            Self::W1 => 7 * DAY,
            Self::Month => 30 * DAY,
        }
    }
}

/// What the time of a value was measured in at its source.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TsPrecision {
    Ms,
    Us,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Buy,
    Sell,
}

/// One symbol of one market of one exchange.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Instrument {
    pub exchange: String,
    #[serde(default)]
    pub market: Market,
    pub symbol: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Exchanges {
    pub exchanges: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Symbols {
    pub exchange: String,
    pub market: Market,
    pub symbols: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarketInfo {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub base: String,
    pub quote: String,
    pub settle: Option<String>,
    pub active: bool,
    pub contract: bool,
    pub linear: Option<bool>,
    pub contract_size: Option<f64>,
    pub expiry_ts_us: Option<TsUs>,
    pub price_step: Option<f64>,
    pub amount_step: Option<f64>,
    pub min_amount: Option<f64>,
    pub max_amount: Option<f64>,
    pub min_cost: Option<f64>,
    pub min_price: Option<f64>,
    pub max_price: Option<f64>,
    /// Whether the exchange keeps trigger orders itself, as far as the provider knows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_orders: Option<bool>,
    /// Whether the exchange attaches a take profit and a stop loss to an entry, as far as the provider knows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached_tp_sl: Option<bool>,
    /// Whether each order of this market carries its own leverage.
    pub order_leverage: bool,
    /// Always empty, whatever a provider says: this server places no margin orders.
    #[serde(skip_deserializing)]
    pub margin_modes: Vec<MarginMode>,
    #[serde(skip_deserializing)]
    pub margin_loans: Vec<MarginLoan>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ticker {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    pub bid: Option<f64>,
    pub ask: Option<f64>,
    pub last: Option<f64>,
    pub bid_size: Option<f64>,
    pub ask_size: Option<f64>,
    pub open_24h: Option<f64>,
    pub high_24h: Option<f64>,
    pub low_24h: Option<f64>,
    pub volume_24h_base: Option<f64>,
    pub volume_24h_quote: Option<f64>,
    pub change_24h_pct: Option<f64>,
}

/// `[price, amount]`
pub type Level = [f64; 2];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OrderBook {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    /// Highest price first.
    pub bids: Vec<Level>,
    /// Lowest price first.
    pub asks: Vec<Level>,
}

/// The levels that changed since the last book of the topic; an amount of 0 removes the level.
#[derive(Clone, Debug, Serialize)]
pub struct OrderBookDelta {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    /// The number of the last book plus one; anything else is a gap.
    pub seq: u64,
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Trade {
    pub id: String,
    pub ts_us: TsUs,
    pub price: f64,
    pub amount: f64,
    /// The side of the taker.
    pub side: Side,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Trades {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub ts_precision: TsPrecision,
    /// Oldest first.
    pub trades: Vec<Trade>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Candle {
    /// The open of the bar.
    pub ts_us: TsUs,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Candles {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub timeframe: Timeframe,
    pub ts_precision: TsPrecision,
    /// Oldest first; the last one may still be open.
    pub candles: Vec<Candle>,
}

pub const FOOTPRINT_TIMEFRAMES: [Timeframe; 5] =
    [Timeframe::S5, Timeframe::S15, Timeframe::S30, Timeframe::M1, Timeframe::M5];

/// The most bars of one footprint.
pub const FOOTPRINT_MAX_BARS: usize = 60;

/// `[price, bid volume, ask volume]`: what sellers hit and what buyers took at the price.
pub type FootprintLevel = [f64; 3];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FootprintBar {
    /// The open of the bar.
    pub ts_us: TsUs,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub trades: u64,
    /// Lowest price first.
    pub levels: Vec<FootprintLevel>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Footprint {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub timeframe: Timeframe,
    pub ts_precision: TsPrecision,
    /// The height of a level; `None` before the first trade.
    pub price_step: Option<f64>,
    /// The first time every trade is counted from; an earlier bar may lack trades.
    pub since_us: Option<TsUs>,
    /// Oldest first; the last one may still be open.
    pub bars: Vec<FootprintBar>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContractKind {
    Swap,
    Future,
}

/// The parts of futures stats that a source may lack or fail to give.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StatsSection {
    Ticker,
    FundingRate,
    OpenInterest,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FuturesStats {
    pub exchange: String,
    pub market: Market,
    /// The contract the numbers are of.
    pub symbol: String,
    pub requested_symbol: String,
    pub kind: ContractKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linear: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expiry_ts_us: Option<TsUs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mark_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_24h_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_24h_quote: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub funding_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub predicted_funding_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub funding_interval_hours: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_funding_ts_us: Option<TsUs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_interest: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_interest_value: Option<f64>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    pub unsupported: Vec<StatsSection>,
    pub failed: Vec<StatsSection>,
}

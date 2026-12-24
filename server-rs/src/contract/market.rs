use serde::{Deserialize, Serialize};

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
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TsPrecision {
    Ms,
    Us,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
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

#[derive(Clone, Debug, Serialize)]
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
}

#[derive(Clone, Debug, Serialize)]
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

#[derive(Clone, Debug, Serialize)]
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

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Trade {
    pub id: String,
    pub ts_us: TsUs,
    pub price: f64,
    pub amount: f64,
    /// The side of the taker.
    pub side: Side,
}

#[derive(Clone, Debug, Serialize)]
pub struct Trades {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub ts_precision: TsPrecision,
    /// Oldest first.
    pub trades: Vec<Trade>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Candle {
    /// The open of the bar.
    pub ts_us: TsUs,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Candles {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub timeframe: Timeframe,
    pub ts_precision: TsPrecision,
    /// Oldest first; the last one may still be open.
    pub candles: Vec<Candle>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ContractKind {
    Swap,
    Future,
}

/// The parts of futures stats that a source may lack or fail to give.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StatsSection {
    Ticker,
    FundingRate,
    OpenInterest,
}

#[derive(Clone, Debug, Serialize)]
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

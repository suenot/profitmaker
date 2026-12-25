use std::collections::BTreeMap;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::{ErrorCode, Market, TsUs};

/// What a provider can be asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataType {
    Ticker,
    Orderbook,
    Trades,
    Candles,
    FuturesStats,
    Balances,
    Orders,
    Positions,
    MyTrades,
    Ledger,
    Leverage,
    Transfers,
}

impl DataType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ticker => "ticker",
            Self::Orderbook => "orderbook",
            Self::Trades => "trades",
            Self::Candles => "candles",
            Self::FuturesStats => "futures_stats",
            Self::Balances => "balances",
            Self::Orders => "orders",
            Self::Positions => "positions",
            Self::MyTrades => "my_trades",
            Self::Ledger => "ledger",
            Self::Leverage => "leverage",
            Self::Transfers => "transfers",
        }
    }

    /// Of a market, and not of an account.
    pub fn is_public(self) -> bool {
        matches!(self, Self::Ticker | Self::Orderbook | Self::Trades | Self::Candles | Self::FuturesStats)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamMode {
    Push,
    Pull,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DataSupport {
    /// Answers one request.
    pub fetch: bool,
    /// Sends updates by itself, or can be polled for them.
    pub stream: Option<StreamMode>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServedExchanges {
    /// Any exchange id.
    All,
    Listed(Vec<String>),
}

impl ServedExchanges {
    pub fn includes(&self, exchange: &str) -> bool {
        match self {
            Self::All => true,
            Self::Listed(ids) => ids.iter().any(|id| id == exchange),
        }
    }
}

impl Serialize for ServedExchanges {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::All => serializer.serialize_str("*"),
            Self::Listed(ids) => ids.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for ServedExchanges {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Written {
            Word(String),
            List(Vec<String>),
        }
        match Written::deserialize(deserializer)? {
            Written::Word(word) if word == "*" => Ok(Self::All),
            Written::Word(_) => Err(D::Error::custom("expected \"*\" or a list of exchange ids")),
            Written::List(ids) => Ok(Self::Listed(ids)),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProviderCapabilities {
    pub exchanges: ServedExchanges,
    pub markets: Vec<Market>,
    pub data: BTreeMap<DataType, DataSupport>,
    pub trading: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Builtin,
    /// It comes from an installed module.
    Module,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthStatus {
    #[default]
    Ok,
    Degraded,
    Down,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ProviderHealth {
    pub status: HealthStatus,
    pub consecutive_failures: u32,
    pub last_ok_ts_us: Option<TsUs>,
    pub last_error: Option<ErrorCode>,
    pub last_error_ts_us: Option<TsUs>,
    pub retry_at_ts_us: Option<TsUs>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProviderInfo {
    pub id: String,
    pub display_name: String,
    pub kind: ProviderKind,
    pub priority: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_id: Option<String>,
    pub capabilities: ProviderCapabilities,
    pub health: ProviderHealth,
}

#[derive(Clone, Debug, Serialize)]
pub struct Providers {
    pub providers: Vec<ProviderInfo>,
}

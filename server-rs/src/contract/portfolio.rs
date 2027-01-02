//! What an exchange account holds and did.

use serde::{Deserialize, Serialize};

use super::{Instrument, Market, Side, TsPrecision, TsUs};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Balance {
    pub currency: String,
    pub free: Option<f64>,
    pub used: Option<f64>,
    pub total: Option<f64>,
}

/// The currencies of a wallet by name, without the empty ones.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Balances {
    pub account_id: String,
    pub exchange: String,
    /// The wallet that was asked for, as the exchange names it.
    pub wallet: Option<String>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    pub balances: Vec<Balance>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fee {
    pub currency: String,
    pub cost: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrderStatus {
    Open,
    Closed,
    Canceled,
    Expired,
    Rejected,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Order {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub id: String,
    pub client_order_id: Option<String>,
    /// As the exchange names it: limit, market, stop_limit...
    #[serde(rename = "type")]
    pub kind: String,
    pub side: Side,
    pub status: OrderStatus,
    pub price: Option<f64>,
    pub trigger_price: Option<f64>,
    pub take_profit_price: Option<f64>,
    pub stop_loss_price: Option<f64>,
    /// The average price of what is filled.
    pub average: Option<f64>,
    pub amount: f64,
    pub filled: f64,
    pub remaining: Option<f64>,
    pub cost: Option<f64>,
    pub reduce_only: Option<bool>,
    pub post_only: Option<bool>,
    pub time_in_force: Option<String>,
    pub fee: Option<Fee>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
    pub updated_ts_us: Option<TsUs>,
}

/// Orders, oldest first.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Orders {
    pub account_id: String,
    pub orders: Vec<Order>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PositionSide {
    Long,
    Short,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MarginMode {
    Cross,
    Isolated,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Position {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub side: PositionSide,
    pub contracts: f64,
    pub contract_size: Option<f64>,
    pub entry_price: Option<f64>,
    pub mark_price: Option<f64>,
    pub liquidation_price: Option<f64>,
    pub notional: Option<f64>,
    pub unrealized_pnl: Option<f64>,
    pub leverage: Option<f64>,
    pub margin_mode: Option<MarginMode>,
    pub collateral: Option<f64>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Positions {
    pub account_id: String,
    pub positions: Vec<Position>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiquidityRole {
    Taker,
    Maker,
}

/// A trade of the account.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MyTrade {
    #[serde(flatten)]
    pub instrument: Instrument,
    pub id: String,
    pub order_id: Option<String>,
    pub side: Side,
    pub price: f64,
    pub amount: f64,
    pub cost: Option<f64>,
    pub fee: Option<Fee>,
    pub taker_or_maker: Option<LiquidityRole>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
}

/// Trades of the account, oldest first.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MyTrades {
    pub account_id: String,
    pub trades: Vec<MyTrade>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LedgerDirection {
    In,
    Out,
}

/// One movement of funds.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LedgerEntry {
    pub id: String,
    /// As the exchange names it: deposit, transfer, trade, fee...
    #[serde(rename = "type")]
    pub kind: String,
    pub direction: Option<LedgerDirection>,
    pub currency: String,
    pub amount: f64,
    pub balance_after: Option<f64>,
    pub fee: Option<Fee>,
    pub status: Option<String>,
    pub reference_id: Option<String>,
    pub wallet: Option<String>,
    pub ts_us: TsUs,
    pub ts_precision: TsPrecision,
}

/// Movements of funds, oldest first.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ledger {
    pub account_id: String,
    pub exchange: String,
    pub entries: Vec<LedgerEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeverageMarketType {
    Swap,
    Future,
}

/// The leverage a contract allows.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LeverageMarket {
    pub symbol: String,
    pub market_type: LeverageMarketType,
    pub min_leverage: Option<f64>,
    pub max_leverage: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LeverageMarkets {
    pub account_id: String,
    pub exchange: String,
    pub markets: Vec<LeverageMarket>,
}

/// Where a leverage was read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LeverageSource {
    #[serde(rename = "fetchLeverages")]
    Settings,
    #[serde(rename = "position")]
    Position,
}

/// The leverage of the account for a contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Leverage {
    pub symbol: String,
    pub leverage: Option<f64>,
    pub long_leverage: Option<f64>,
    pub short_leverage: Option<f64>,
    pub margin_mode: Option<MarginMode>,
    pub source: LeverageSource,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Leverages {
    pub account_id: String,
    pub exchange: String,
    pub leverages: Vec<Leverage>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalletInfo {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_symbol: Option<bool>,
}

/// The wallets funds can move between.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TransferWallets {
    pub account_id: String,
    pub exchange: String,
    pub supported: bool,
    pub wallets: Vec<WalletInfo>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FreeBalance {
    pub currency: String,
    pub free: f64,
}

/// What can leave a wallet, by currency.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TransferBalances {
    pub account_id: String,
    pub wallet: String,
    /// The pair of an isolated margin wallet (#497).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    pub balances: Vec<FreeBalance>,
}

impl Market {
    /// Where contracts live.
    pub fn is_derivative(self) -> bool {
        self == Self::Futures
    }
}

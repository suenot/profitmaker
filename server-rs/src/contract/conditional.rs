use serde::{Deserialize, Serialize};

use super::{Instrument, Reach, Side, TsUs};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionalKind {
    TakeProfit,
    StopLoss,
    /// Its level follows the best price since the order was set.
    TrailingStop,
    Trigger,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionalStatus {
    Active,
    /// The price was reached, and the order is on its way to the exchange.
    Triggered,
    Placed,
    Failed,
    Canceled,
}

/// What goes to the exchange when the price is reached.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FiredType {
    #[default]
    Market,
    Limit,
}

/// How far the level is from its start, from this time after the order was set.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct DistanceStep {
    pub after_us: TsUs,
    pub percent: f64,
}

/// An order that waits on the server until the price comes to its level.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ConditionalOrder {
    pub id: String,
    pub account_id: String,
    #[serde(flatten)]
    pub at: Instrument,
    pub side: Side,
    pub amount: f64,
    pub kind: ConditionalKind,
    /// From which side the price comes to the level.
    pub when: Reach,
    pub trigger_price: Option<f64>,
    pub trail_percent: Option<f64>,
    pub trail_amount: Option<f64>,
    /// The best price so far, for a trailing stop.
    pub peak_price: Option<f64>,
    pub order_type: FiredType,
    pub limit_price: Option<f64>,
    pub reduce_only: bool,
    /// Orders of one group: the first that is placed cancels the others.
    pub oco_group: Option<String>,
    pub status: ConditionalStatus,
    /// The order on the exchange.
    pub order_id: Option<String>,
    pub message: Option<String>,
    pub created_ts_us: TsUs,
    pub updated_ts_us: TsUs,
    pub fired_ts_us: Option<TsUs>,
    /// Until when the server can place it. `None`: for as long as it waits.
    pub sign_in_until_ts_us: Option<TsUs>,
    pub without_sign_in_until_ts_us: Option<TsUs>,
    pub steps: Option<Vec<DistanceStep>>,
    pub entry_price: Option<f64>,
    /// The leverage the order goes out with, where an order carries one.
    pub leverage: Option<u32>,
}

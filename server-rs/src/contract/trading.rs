//! What a person does with an exchange account, and what came of it.

use serde::{Deserialize, Serialize};

use super::{ApiError, ErrorCode, MarginMode, Market, Order, TsUs};

/// Which way the price has to go to fire a trigger order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reach {
    Above,
    Below,
}

/// How long the part of an order that is not filled at once is kept.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum TimeInForce {
    /// Until it is canceled.
    #[default]
    Gtc,
    /// Not at all.
    Ioc,
    /// Not at all, and a part is not enough either.
    Fok,
}

impl TimeInForce {
    pub fn id(self) -> &'static str {
        match self {
            Self::Gtc => "GTC",
            Self::Ioc => "IOC",
            Self::Fok => "FOK",
        }
    }
}

impl MarginMode {
    /// The JSON Schema of a command cannot say that `margin_mode` goes with `market: "margin"`, and only with it.
    pub fn check(mode: Option<Self>, market: Option<Market>) -> Result<(), ApiError> {
        let problem = match (market == Some(Market::Margin), mode) {
            (true, None) => "margin_mode is required with market: \"margin\"",
            (false, Some(_)) => "margin_mode is only allowed with market: \"margin\"",
            _ => return Ok(()),
        };
        Err(ApiError::with(ErrorCode::BadRequest, format!("margin_mode: {problem}")))
    }
}

/// Whether a margin order borrows what is missing or pays back debt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MarginLoan {
    None,
    Borrow,
    Repay,
}

#[derive(Clone, Debug, Serialize)]
pub struct CanceledOrder {
    pub account_id: String,
    pub order_id: String,
    /// The order as it is now, if the exchange tells.
    pub order: Option<Order>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FailedCancel {
    pub order_id: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CanceledOrders {
    pub account_id: String,
    pub canceled: Vec<String>,
    pub failed: Vec<FailedCancel>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LeverageResult {
    pub symbol: String,
    /// The leverage that was asked for; 0 if the highest was, and there is none.
    pub leverage: f64,
    pub success: bool,
    /// The symbol had this leverage already.
    pub unchanged: bool,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LeverageResults {
    pub account_id: String,
    pub results: Vec<LeverageResult>,
}

/// A move of funds between two wallets of an account.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Transfer {
    pub id: Option<String>,
    pub status: Option<String>,
    pub currency: String,
    pub amount: f64,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    pub ts_us: Option<TsUs>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TransferResult {
    pub account_id: String,
    pub transfer: Transfer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProposalStatus {
    Pending,
    Placed,
    Rejected,
    /// Nobody answered in time.
    Expired,
    /// Confirmed, and then the order was refused.
    Failed,
}

/// An order that somebody proposed and the owner of the account decides on.
#[derive(Clone, Debug, Serialize)]
pub struct OrderProposal {
    pub proposal_id: String,
    pub status: ProposalStatus,
    pub order: Option<Order>,
    pub message: Option<String>,
    pub expires_ts_us: TsUs,
}

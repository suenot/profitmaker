use async_trait::async_trait;

use super::account::OpenAccount;
use super::provider::Answer;
use crate::contract::{LeverageResult, Market, Order, Reach, Side, TimeInForce, Transfer};

/// An order to place. Without a price it is a market order.
#[derive(Clone, Debug)]
pub struct OrderRequest {
    pub market: Market,
    pub symbol: String,
    pub side: Side,
    /// In the base currency.
    pub amount: f64,
    pub price: Option<f64>,
    pub reduce_only: bool,
    pub post_only: bool,
    /// `None`: whatever is usual on the exchange.
    pub time_in_force: Option<TimeInForce>,
    pub client_order_id: Option<String>,
    /// The order waits outside the book until the price gets there.
    pub trigger: Option<(f64, Reach)>,
    pub take_profit: Option<f64>,
    pub stop_loss: Option<f64>,
}

/// A move of funds between two wallets, named by their ids.
#[derive(Clone, Debug)]
pub struct TransferRequest {
    pub currency: String,
    pub amount: f64,
    pub from: String,
    pub to: String,
}

/// Acts on exchange accounts.
#[async_trait]
pub trait Trader: Send + Sync {
    async fn place(&self, account: &OpenAccount, order: &OrderRequest) -> Answer<Order>;

    /// The order as it is now, if the exchange tells.
    async fn cancel(&self, account: &OpenAccount, market: Market, symbol: &str, id: &str) -> Answer<Option<Order>>;

    /// One result for each symbol: a refusal does not undo those before it. Without a leverage every symbol gets
    /// the highest it allows.
    async fn set_leverage(
        &self,
        account: &OpenAccount,
        symbols: &[String],
        leverage: Option<f64>,
    ) -> Answer<Vec<LeverageResult>>;

    async fn transfer(&self, account: &OpenAccount, asked: &TransferRequest) -> Answer<Transfer>;
}

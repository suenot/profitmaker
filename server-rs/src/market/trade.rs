use async_trait::async_trait;

use super::account::{AccountReader, HistoryQuery, OpenAccount, has_none};
use super::provider::Answer;
use crate::contract::{ApiError, ErrorCode, LeverageResult, Market, Order, Reach, Side, TimeInForce, Transfer, TsUs};

/// An order to place. Without a price it is a market order.
#[derive(Clone, Debug)]
pub struct OrderRequest {
    pub market: Market,
    pub symbol: String,
    pub side: Side,
    /// In the base currency; in contracts where the market has a contract size.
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
    /// Only where `carries_leverage` holds; without it the exchange takes its own default.
    pub leverage: Option<u32>,
}

/// A move of funds between two wallets, named by their ids.
#[derive(Clone, Debug)]
pub struct TransferRequest {
    pub currency: String,
    pub amount: f64,
    pub from: String,
    pub to: String,
    pub symbol: Option<String>,
}

/// Neither the library nor ccxt is told which margin mode to use, so a margin order would go to the spot account.
pub fn refuse_margin_orders(exchange: &str, market: Market) -> Answer<()> {
    if market != Market::Margin {
        return Ok(());
    }
    let reason = format!(
        "{exchange} does not support margin orders yet; cross or isolated margin and borrowing are not set. \
         The order was not sent."
    );
    Err(ApiError::with(ErrorCode::NotSupported, reason))
}

/// Acts on exchange accounts.
#[async_trait]
pub trait Trader: Send + Sync {
    /// `Err`: an order of this market can never be placed, so none is kept or offered for later.
    fn accepts(&self, _exchange: &str, _market: Market) -> Answer<()> {
        Ok(())
    }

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

    async fn transfer(&self, _account: &OpenAccount, _asked: &TransferRequest) -> Answer<Transfer> {
        has_none("transfers")
    }

    /// An order by the id that its sender gave it, open or not, among those since a time.
    async fn find(
        &self,
        account: &OpenAccount,
        market: Market,
        symbol: &str,
        client_order_id: &str,
        since_us: TsUs,
    ) -> Answer<Option<Order>>;

    /// An order for this account may come soon: whatever it needs is opened now, in the background.
    fn ready(&self, _account: &OpenAccount, _market: Market) {}

    /// Keeps what `ready` opened. `false`: there is nothing to keep, so `ready` has to be called.
    fn keep(&self, _account_id: &str, _exchange: &str, _market: Market) -> bool {
        true
    }
}

/// Looks for an order in the lists of an account by the id that its sender gave it: the open ones first.
pub async fn find_listed(
    reader: &dyn AccountReader,
    account: &OpenAccount,
    query: &HistoryQuery,
    is_it: impl Fn(&str) -> bool + Send + Sync,
) -> Answer<Option<Order>> {
    for open_only in [true, false] {
        let listed = reader.orders(account, query, open_only).await?.orders;
        let found = listed.into_iter().find(|order| order.client_order_id.as_deref().is_some_and(&is_it));
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

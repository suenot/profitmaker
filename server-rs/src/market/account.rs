use std::collections::HashMap;
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::watch;

use super::provider::Answer;
use crate::contract::{
    ApiError, Balances, ErrorCode, Ledger, LeverageMarketType, LeverageMarkets, Leverages, Market, MyTrades, Order,
    Orders, Positions, TransferBalances, TransferWallets, TsUs,
};
use crate::keys::ExchangeKeys;

/// An exchange account together with the keys that open it, for one request.
#[derive(Clone, Debug)]
pub struct OpenAccount {
    pub id: String,
    pub exchange: String,
    pub keys: ExchangeKeys,
}

/// Which orders, trades or movements are asked for.
#[derive(Clone, Debug)]
pub struct HistoryQuery {
    pub market: Market,
    pub symbol: Option<String>,
    pub since_us: Option<TsUs>,
    pub limit: Option<usize>,
}

/// How a live topic learns that the orders of an account may have changed.
pub struct OrderSignal {
    pub changed: watch::Receiver<()>,
    /// Look again after this time when nothing was heard.
    pub look_every: Duration,
}

/// Symbol and id: some exchanges count the orders of each symbol by themselves.
pub type OrderKey = (String, String);

/// The orders of an account for somebody who follows them.
#[derive(Debug, Default)]
pub struct OrdersNow {
    pub open: Vec<Order>,
    /// How the known orders ended that are no longer open, as far as that is known.
    pub ended: Vec<Order>,
}

fn follows_no_orders<T>() -> Answer<T> {
    Err(ApiError::with(ErrorCode::NotSupported, "the orders of this account cannot be followed live"))
}

/// Of a provider that does not name the data among its capabilities, so nobody asks it.
pub(super) fn has_none<T>(what: &str) -> Answer<T> {
    Err(ApiError::with(ErrorCode::NotSupported, format!("this provider has no {what}")))
}

/// Reads what an exchange account holds and did.
#[async_trait]
pub trait AccountReader: Send + Sync {
    /// `wallet` is a name the exchange uses; without it the wallet of the market is read.
    async fn balances(
        &self,
        account: &OpenAccount,
        market: Market,
        wallet: Option<&str>,
        symbol: Option<&str>,
    ) -> Answer<Balances>;
    async fn orders(&self, account: &OpenAccount, query: &HistoryQuery, open_only: bool) -> Answer<Orders>;

    /// `NOT_SUPPORTED`: only a request for the list tells what happened to the orders.
    fn order_signal(&self, _account: &OpenAccount, _market: Market) -> Answer<OrderSignal> {
        follows_no_orders()
    }

    /// The open orders, and what became of those that were open when the caller looked last.
    async fn orders_now(
        &self,
        _account: &OpenAccount,
        _query: &HistoryQuery,
        _known: &HashMap<OrderKey, Order>,
    ) -> Answer<OrdersNow> {
        follows_no_orders()
    }

    async fn positions(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Positions>;
    async fn my_trades(&self, account: &OpenAccount, query: &HistoryQuery) -> Answer<MyTrades>;

    /// The movements of a wallet. The symbol of the query is not used.
    async fn ledger(
        &self,
        _account: &OpenAccount,
        _query: &HistoryQuery,
        _wallet: Option<&str>,
        _currency: Option<&str>,
    ) -> Answer<Ledger> {
        has_none("ledger")
    }

    async fn leverage_markets(
        &self,
        account: &OpenAccount,
        market_type: Option<LeverageMarketType>,
    ) -> Answer<LeverageMarkets>;
    /// Without symbols: the contracts the account is known to use. `refresh`: from the exchange, whatever the
    /// provider remembers.
    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>, refresh: bool) -> Answer<Leverages>;

    async fn transfer_wallets(&self, _account: &OpenAccount) -> Answer<TransferWallets> {
        has_none("transfers")
    }

    async fn transfer_balances(
        &self,
        _account: &OpenAccount,
        _wallet: &str,
        _symbol: Option<&str>,
    ) -> Answer<TransferBalances> {
        has_none("transfers")
    }
}

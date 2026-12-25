use async_trait::async_trait;

use super::provider::Answer;
use crate::contract::{
    Balances, Ledger, LeverageMarketType, LeverageMarkets, Leverages, Market, MyTrades, Orders, Positions,
    TransferBalances, TransferWallets, TsUs,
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

/// Reads what an exchange account holds and did.
#[async_trait]
pub trait AccountReader: Send + Sync {
    /// `wallet` is a name the exchange uses; without it the wallet of the market is read.
    async fn balances(&self, account: &OpenAccount, market: Market, wallet: Option<&str>) -> Answer<Balances>;
    async fn orders(&self, account: &OpenAccount, query: &HistoryQuery, open_only: bool) -> Answer<Orders>;
    async fn positions(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Positions>;
    async fn my_trades(&self, account: &OpenAccount, query: &HistoryQuery) -> Answer<MyTrades>;
    /// The movements of a wallet. The symbol of the query is not used.
    async fn ledger(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        wallet: Option<&str>,
        currency: Option<&str>,
    ) -> Answer<Ledger>;
    async fn leverage_markets(
        &self,
        account: &OpenAccount,
        market_type: Option<LeverageMarketType>,
    ) -> Answer<LeverageMarkets>;
    /// Without symbols: the contracts the account is known to use.
    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>) -> Answer<Leverages>;
    async fn transfer_wallets(&self, account: &OpenAccount) -> Answer<TransferWallets>;
    async fn transfer_balances(&self, account: &OpenAccount, wallet: &str) -> Answer<TransferBalances>;
}

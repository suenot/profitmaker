//! What the library does not read about an account on its own exchanges, through ccxt: the movements of a
//! wallet, transfers between wallets, and the leverage of contracts without a position.

use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;

use super::super::hosted::Calls;
use super::{Abilities, Ability};
use crate::contract::{
    ApiError, Balances, Candles, DataSupport, DataType, ErrorCode, FuturesStats, Instrument, Ledger,
    LeverageMarketType, LeverageMarkets, LeverageResult, Leverages, Market, MarketInfo, MyTrades, Order, OrderBook,
    Orders, Positions, ProviderCapabilities, ServedExchanges, Ticker, Timeframe, Trades, Transfer, TransferBalances,
    TransferWallets, TsUs,
};
use crate::market::{
    AccountReader, Answer, HistoryQuery, MarketProvider, OpenAccount, OrderRequest, Trader, TransferRequest,
};

/// Everything else stays with the library, orders and positions above all: ccxt counts them in contracts.
/// What ccxt cannot do on an exchange is answered without starting it.
pub struct CcxtAccounts {
    capabilities: ProviderCapabilities,
    abilities: Abilities,
    calls: Arc<Calls>,
}

impl CcxtAccounts {
    pub(super) fn new(exchanges: Vec<String>, abilities: Abilities, calls: Arc<Calls>) -> Self {
        let asked = DataSupport { fetch: true, stream: None };
        let capabilities = ProviderCapabilities {
            exchanges: ServedExchanges::Listed(exchanges),
            markets: vec![Market::Spot, Market::Margin, Market::Futures],
            data: BTreeMap::from([
                (DataType::Ledger, asked),
                (DataType::Leverage, asked),
                (DataType::Transfers, asked),
            ]),
            trading: false,
        };
        Self { capabilities, abilities, calls }
    }

    /// The account under the name that ccxt has for its exchange, if ccxt can do this there.
    fn in_ccxt(&self, account: &OpenAccount, market: Market, ability: Ability) -> Option<OpenAccount> {
        let exchange = name_in_ccxt(&account.exchange, market);
        let can = self.abilities.get(exchange).is_some_and(|abilities| abilities.contains(&ability));
        can.then(|| OpenAccount { exchange: exchange.to_owned(), ..account.clone() })
    }
}

/// To ccxt the futures of Kraken are an exchange of their own.
fn name_in_ccxt(exchange: &str, market: Market) -> &str {
    match (exchange, market) {
        ("gateio", _) => "gate",
        ("huobi", _) => "htx",
        ("kraken", Market::Futures) => "krakenfutures",
        _ => exchange,
    }
}

fn not_there<T>(what: &str, account: &OpenAccount) -> Answer<T> {
    Err(ApiError::with(ErrorCode::NotSupported, format!("ccxt has no {what} of {}", account.exchange)))
}

fn not_from_here<T>() -> Answer<T> {
    Err(ApiError::with(ErrorCode::NotSupported, "provider ccxt-accounts has only ledgers, leverages and transfers"))
}

#[async_trait]
impl AccountReader for CcxtAccounts {
    async fn balances(&self, _: &OpenAccount, _: Market, _: Option<&str>, _: Option<&str>) -> Answer<Balances> {
        not_from_here()
    }

    async fn orders(&self, _: &OpenAccount, _: &HistoryQuery, _: bool) -> Answer<Orders> {
        not_from_here()
    }

    async fn positions(&self, _: &OpenAccount, _: Market, _: Option<&[String]>) -> Answer<Positions> {
        not_from_here()
    }

    async fn my_trades(&self, _: &OpenAccount, _: &HistoryQuery) -> Answer<MyTrades> {
        not_from_here()
    }

    async fn ledger(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        wallet: Option<&str>,
        currency: Option<&str>,
    ) -> Answer<Ledger> {
        let Some(there) = self.in_ccxt(account, query.market, Ability::Ledger) else {
            return not_there("ledger", account);
        };
        let ledger = self.calls.ledger(&there, query, wallet, currency).await?;
        Ok(Ledger { exchange: account.exchange.clone(), ..ledger })
    }

    async fn leverage_markets(&self, _: &OpenAccount, _: Option<LeverageMarketType>) -> Answer<LeverageMarkets> {
        not_from_here()
    }

    /// Where ccxt cannot, the library still knows the leverage of the positions.
    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>, refresh: bool) -> Answer<Leverages> {
        let Some(there) = self.in_ccxt(account, Market::Futures, Ability::Leverages) else {
            return not_there("leverages", account);
        };
        let leverages = self.calls.leverages(&there, symbols, refresh).await?;
        Ok(Leverages { exchange: account.exchange.clone(), ..leverages })
    }

    async fn transfer_wallets(&self, account: &OpenAccount) -> Answer<TransferWallets> {
        let (account_id, exchange) = (account.id.clone(), account.exchange.clone());
        match self.in_ccxt(account, Market::Spot, Ability::Transfers) {
            Some(there) => Ok(TransferWallets { exchange, ..self.calls.transfer_wallets(&there).await? }),
            None => Ok(TransferWallets { account_id, exchange, supported: false, wallets: Vec::new() }),
        }
    }

    async fn transfer_balances(
        &self,
        account: &OpenAccount,
        wallet: &str,
        symbol: Option<&str>,
    ) -> Answer<TransferBalances> {
        match self.in_ccxt(account, Market::Spot, Ability::Transfers) {
            Some(there) => self.calls.transfer_balances(&there, wallet, symbol).await,
            None => not_there("transfers between the wallets", account),
        }
    }
}

#[async_trait]
impl Trader for CcxtAccounts {
    async fn place(&self, _: &OpenAccount, _: &OrderRequest) -> Answer<Order> {
        not_from_here()
    }

    async fn cancel(&self, _: &OpenAccount, _: Market, _: &str, _: &str) -> Answer<Option<Order>> {
        not_from_here()
    }

    async fn set_leverage(&self, _: &OpenAccount, _: &[String], _: Option<f64>) -> Answer<Vec<LeverageResult>> {
        not_from_here()
    }

    async fn transfer(&self, account: &OpenAccount, asked: &TransferRequest) -> Answer<Transfer> {
        match self.in_ccxt(account, Market::Spot, Ability::Transfers) {
            Some(there) => self.calls.transfer(&there, asked).await,
            None => not_there("transfers between the wallets", account),
        }
    }

    async fn find(&self, _: &OpenAccount, _: Market, _: &str, _: &str, _: TsUs) -> Answer<Option<Order>> {
        not_from_here()
    }
}

#[async_trait]
impl MarketProvider for CcxtAccounts {
    fn id(&self) -> &str {
        "ccxt-accounts"
    }

    fn display_name(&self) -> &str {
        "CCXT account data (built-in)"
    }

    /// Before the library, which knows the leverage of positions only.
    fn priority(&self) -> u32 {
        40
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.capabilities
    }

    /// Those with market data: none.
    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(Vec::new())
    }

    async fn symbols(&self, _: &str, _: Market) -> Answer<Vec<String>> {
        not_from_here()
    }

    async fn info(&self, _: &Instrument) -> Answer<Option<MarketInfo>> {
        not_from_here()
    }

    async fn ticker(&self, _: &Instrument) -> Answer<Ticker> {
        not_from_here()
    }

    async fn order_book(&self, _: &Instrument, _: Option<usize>) -> Answer<OrderBook> {
        not_from_here()
    }

    async fn trades(&self, _: &Instrument, _: Option<TsUs>, _: Option<usize>) -> Answer<Trades> {
        not_from_here()
    }

    async fn candles(&self, _: &Instrument, _: Timeframe, _: Option<TsUs>, _: Option<usize>) -> Answer<Candles> {
        not_from_here()
    }

    async fn futures_stats(&self, _: &Instrument) -> Answer<Option<FuturesStats>> {
        not_from_here()
    }

    fn accounts(&self) -> Option<&dyn AccountReader> {
        Some(self)
    }

    fn trader(&self) -> Option<&dyn Trader> {
        Some(self)
    }
}

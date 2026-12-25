//! Exchange accounts of the demo venue: every account of a person is a paper account of its own.

use std::sync::{Arc, Mutex, PoisonError};

use async_trait::async_trait;

use super::demo::exchange_id;
use crate::config::DemoSettings;
use crate::contract::{
    ApiError, Balances, ErrorCode, Ledger, LeverageMarket, LeverageMarketType, LeverageMarkets, Leverages, Market,
    MyTrades, Orders, Positions, TransferBalances, TransferWallets, TsPrecision, WalletInfo,
};
use crate::demo::{Asked, MarketType, PaperAt, Venue, Wallet, Window, listed_symbols, market_for};
use crate::market::{AccountReader, Answer, HistoryQuery, OpenAccount};

pub struct DemoAccounts {
    settings: DemoSettings,
    venue: Arc<Mutex<Venue>>,
}

fn default_wallet(market: Market) -> Wallet {
    if market.is_derivative() { Wallet::Future } else { Wallet::Spot }
}

/// Exchanges name the wallets differently.
fn wallet_named(name: &str) -> Option<Wallet> {
    match name.to_lowercase().as_str() {
        "spot" => Some(Wallet::Spot),
        "funding" | "fund" => Some(Wallet::Funding),
        "future" | "futures" | "swap" | "linear" => Some(Wallet::Future),
        _ => None,
    }
}

fn wallet_of(market: Market, name: Option<&str>) -> Answer<Wallet> {
    let Some(name) = name else { return Ok(default_wallet(market)) };
    wallet_named(name)
        .ok_or_else(|| ApiError::with(ErrorCode::NotSupported, format!("the demo paper account has no {name} wallet")))
}

fn window(query: &HistoryQuery) -> Window {
    Window { since_us: query.since_us, limit: query.limit }
}

fn asked(query: &HistoryQuery) -> Asked<'_> {
    Asked { market: query.market, symbol: query.symbol.as_deref(), window: window(query) }
}

impl DemoAccounts {
    pub fn new(settings: DemoSettings) -> Self {
        Self { settings, venue: Arc::new(Mutex::new(Venue::new(settings))) }
    }

    /// Works on a paper account away from the async threads: catching up with a week of prices
    /// takes a good part of a second.
    async fn on<T: Send + 'static>(
        &self,
        account: &OpenAccount,
        read: impl FnOnce(&mut PaperAt<'_>) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let (exchange, id) = (exchange_id(&account.exchange)?, account.id.clone());
        let venue = Arc::clone(&self.venue);
        let work = tokio::task::spawn_blocking(move || {
            let mut venue = venue.lock().unwrap_or_else(PoisonError::into_inner);
            read(&mut venue.account(&exchange, &id))
        });
        work.await.unwrap_or_else(|failure| {
            tracing::error!(%failure, "a paper account failed");
            Err(ApiError::new(ErrorCode::Internal))
        })
    }
}

#[async_trait]
impl AccountReader for DemoAccounts {
    async fn balances(&self, account: &OpenAccount, market: Market, wallet: Option<&str>) -> Answer<Balances> {
        let held = wallet_of(market, wallet)?;
        let (ts_us, balances) = self.on(account, move |at| Ok((at.t_us, at.paper.balances(held)))).await?;
        Ok(Balances {
            account_id: account.id.clone(),
            exchange: account.exchange.clone(),
            wallet: wallet.map(str::to_owned),
            ts_us,
            ts_precision: TsPrecision::Us,
            balances,
        })
    }

    async fn orders(&self, account: &OpenAccount, query: &HistoryQuery, open_only: bool) -> Answer<Orders> {
        let query = query.clone();
        let read = move |at: &mut PaperAt<'_>| Ok(at.paper.orders(at.floor.exchange(), &asked(&query), open_only));
        Ok(Orders { account_id: account.id.clone(), orders: self.on(account, read).await? })
    }

    async fn positions(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Positions> {
        let mut positions = Vec::new();
        if market.is_derivative() {
            positions = self.on(account, move |at| Ok(at.paper.positions(at.floor, market, at.t_us))).await?;
        }
        if let Some(symbols) = symbols {
            positions.retain(|position| symbols.contains(&position.instrument.symbol));
        }
        Ok(Positions { account_id: account.id.clone(), positions })
    }

    async fn my_trades(&self, account: &OpenAccount, query: &HistoryQuery) -> Answer<MyTrades> {
        let query = query.clone();
        let read = move |at: &mut PaperAt<'_>| Ok(at.paper.trades(at.floor.exchange(), &asked(&query)));
        Ok(MyTrades { account_id: account.id.clone(), trades: self.on(account, read).await? })
    }

    async fn ledger(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        wallet: Option<&str>,
        currency: Option<&str>,
    ) -> Answer<Ledger> {
        let (wallet, window) = (wallet_of(query.market, wallet)?, window(query));
        let currency = currency.map(str::to_uppercase);
        let entries = self.on(account, move |at| Ok(at.paper.ledger(wallet, currency.as_deref(), window))).await?;
        Ok(Ledger { account_id: account.id.clone(), exchange: account.exchange.clone(), entries })
    }

    async fn leverage_markets(
        &self,
        account: &OpenAccount,
        market_type: Option<LeverageMarketType>,
    ) -> Answer<LeverageMarkets> {
        let now_us = self.settings.now_us();
        let mut markets = Vec::new();
        for symbol in listed_symbols(true, now_us) {
            let market = market_for(&symbol, now_us)?;
            let listed = match market.kind {
                MarketType::Swap => LeverageMarketType::Swap,
                MarketType::Future => LeverageMarketType::Future,
                MarketType::Spot => continue,
            };
            if market.active && market_type.is_none_or(|asked| asked == listed) {
                markets.push(LeverageMarket {
                    symbol,
                    market_type: listed,
                    min_leverage: Some(1.0),
                    max_leverage: market.max_leverage(),
                });
            }
        }
        markets.sort_by(|a, b| a.symbol.cmp(&b.symbol));
        Ok(LeverageMarkets { account_id: account.id.clone(), exchange: account.exchange.clone(), markets })
    }

    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>) -> Answer<Leverages> {
        let symbols = symbols.map(<[String]>::to_vec);
        let leverages = self.on(account, move |at| at.paper.leverages(symbols.as_deref(), at.t_us)).await?;
        Ok(Leverages { account_id: account.id.clone(), exchange: account.exchange.clone(), leverages })
    }

    async fn transfer_wallets(&self, account: &OpenAccount) -> Answer<TransferWallets> {
        let info = |wallet: Wallet| WalletInfo { id: wallet.id().to_owned(), label: wallet.label().to_owned() };
        Ok(TransferWallets {
            account_id: account.id.clone(),
            exchange: account.exchange.clone(),
            supported: true,
            wallets: Wallet::ALL.map(info).to_vec(),
        })
    }

    async fn transfer_balances(&self, account: &OpenAccount, wallet: &str) -> Answer<TransferBalances> {
        let Some(held) = Wallet::ALL.into_iter().find(|held| held.id() == wallet) else {
            return Err(ApiError::with(ErrorCode::BadRequest, format!("Unknown account: {wallet}")));
        };
        let balances = self.on(account, move |at| Ok(at.paper.transferable(at.floor, held, at.t_us))).await?;
        Ok(TransferBalances { account_id: account.id.clone(), wallet: wallet.to_owned(), balances })
    }
}

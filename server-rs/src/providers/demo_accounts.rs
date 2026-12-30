//! Exchange accounts of the demo venue: every account of a person is a paper account of its own.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::watch;

use super::demo::exchange_id;
use crate::config::DemoSettings;
use crate::contract::{
    ApiError, Balances, ErrorCode, Ledger, LeverageMarket, LeverageMarketType, LeverageMarkets, LeverageResult,
    Leverages, Market, MyTrades, Order, Orders, Positions, Transfer, TransferBalances, TransferWallets, TsPrecision,
    TsUs, WalletInfo,
};
use crate::demo::{Asked, MarketType, NewOrder, PaperAt, Venue, Wallet, Window, listed_symbols, market_for};
use crate::market::{
    AccountReader, Answer, HistoryQuery, OpenAccount, OrderKey, OrderRequest, OrderSignal, OrdersNow, Trader,
    TransferRequest, find_listed,
};

/// A paper account moves only when it is asked.
const LOOK_EVERY: Duration = Duration::from_secs(1);

pub struct DemoAccounts {
    settings: DemoSettings,
    venue: Arc<Mutex<Venue>>,
    /// Nobody calls: the accounts do not know that a price has moved.
    silent: watch::Sender<()>,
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

/// A wallet by the id that the list of wallets gives it.
fn wallet_by_id(id: &str) -> Answer<Wallet> {
    let found = Wallet::ALL.into_iter().find(|wallet| wallet.id() == id);
    found.ok_or_else(|| ApiError::with(ErrorCode::BadRequest, format!("Unknown account: {id}")))
}

/// The symbol decides where an order lives; the market only tells spot from margin.
fn market_of(symbol: &str, asked: Market, now_us: i64) -> Answer<Market> {
    Ok(match (market_for(symbol, now_us)?.contract(), asked) {
        (true, _) => Market::Futures,
        (false, Market::Futures) => Market::Spot,
        (false, asked) => asked,
    })
}

fn placed_order(at: &PaperAt<'_>, market: Market, id: u64) -> Answer<Order> {
    let order = at.paper.order(at.floor.exchange(), market, id);
    order.ok_or_else(|| ApiError::with(ErrorCode::NotFound, format!("no order {id}")))
}

/// Sets the leverage of one symbol. A symbol that refuses is told apart from a request that fails.
fn leverage_of(at: &mut PaperAt<'_>, symbol: String, asked: Option<f64>) -> LeverageResult {
    let highest = || market_for(&symbol, at.t_us).ok()?.max_leverage();
    let Some(leverage) = asked.or_else(highest) else {
        let message = "No max leverage published for this pair".to_owned();
        return LeverageResult { symbol, leverage: 0.0, success: false, unchanged: false, message };
    };
    let (success, unchanged, message) = match at.paper.set_leverage(at.floor, &symbol, leverage, at.t_us) {
        Ok(true) => (true, false, format!("leverage set to {leverage}x")),
        Ok(false) => (true, true, format!("leverage is already {leverage}x")),
        Err(error) => (false, false, error.message),
    };
    LeverageResult { symbol, leverage, success, unchanged, message }
}

impl DemoAccounts {
    pub fn new(settings: DemoSettings) -> Self {
        Self { settings, venue: Arc::new(Mutex::new(Venue::new(settings))), silent: watch::Sender::default() }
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
    async fn balances(
        &self,
        account: &OpenAccount,
        market: Market,
        wallet: Option<&str>,
        _symbol: Option<&str>,
    ) -> Answer<Balances> {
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

    fn order_signal(&self, _account: &OpenAccount, _market: Market) -> Answer<OrderSignal> {
        Ok(OrderSignal { changed: self.silent.subscribe(), look_every: LOOK_EVERY })
    }

    async fn orders_now(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        known: &HashMap<OrderKey, Order>,
    ) -> Answer<OrdersNow> {
        let (query, mut known) = (query.clone(), known.keys().map(|(_, id)| id.clone()).collect::<HashSet<_>>());
        let read = move |at: &mut PaperAt<'_>| {
            let open = at.paper.orders(at.floor.exchange(), &asked(&query), true);
            for order in &open {
                known.remove(&order.id);
            }
            let end = |id: String| at.paper.order(at.floor.exchange(), query.market, id.parse().ok()?);
            Ok(OrdersNow { open, ended: known.into_iter().filter_map(end).collect() })
        };
        self.on(account, read).await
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

    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>, _: bool) -> Answer<Leverages> {
        let symbols = symbols.map(<[String]>::to_vec);
        let leverages = self.on(account, move |at| at.paper.leverages(symbols.as_deref(), at.t_us)).await?;
        Ok(Leverages { account_id: account.id.clone(), exchange: account.exchange.clone(), leverages })
    }

    async fn transfer_wallets(&self, account: &OpenAccount) -> Answer<TransferWallets> {
        let info = |wallet: Wallet| WalletInfo {
            id: wallet.id().to_owned(),
            label: wallet.label().to_owned(),
            needs_symbol: None,
        };
        Ok(TransferWallets {
            account_id: account.id.clone(),
            exchange: account.exchange.clone(),
            supported: true,
            wallets: Wallet::ALL.map(info).to_vec(),
        })
    }

    async fn transfer_balances(
        &self,
        account: &OpenAccount,
        wallet: &str,
        _symbol: Option<&str>,
    ) -> Answer<TransferBalances> {
        let Some(held) = Wallet::ALL.into_iter().find(|held| held.id() == wallet) else {
            return Err(ApiError::with(ErrorCode::BadRequest, format!("Unknown account: {wallet}")));
        };
        let balances = self.on(account, move |at| Ok(at.paper.transferable(at.floor, held, at.t_us))).await?;
        Ok(TransferBalances { account_id: account.id.clone(), wallet: wallet.to_owned(), symbol: None, balances })
    }
}

#[async_trait]
impl Trader for DemoAccounts {
    async fn find(
        &self,
        account: &OpenAccount,
        market: Market,
        symbol: &str,
        client_order_id: &str,
        since_us: TsUs,
    ) -> Answer<Option<Order>> {
        let query = HistoryQuery { market, symbol: Some(symbol.to_owned()), since_us: Some(since_us), limit: None };
        find_listed(self, account, &query, |id| id == client_order_id).await
    }

    async fn place(&self, account: &OpenAccount, order: &OrderRequest) -> Answer<Order> {
        let order = order.clone();
        self.on(account, move |at| {
            let market = market_of(&order.symbol, order.market, at.t_us)?;
            let request = NewOrder {
                reduce_only: order.reduce_only,
                post_only: order.post_only,
                time_in_force: order.time_in_force.unwrap_or_default(),
                client_order_id: order.client_order_id.as_deref(),
                trigger: order.trigger,
                take_profit: order.take_profit,
                stop_loss: order.stop_loss,
                leverage: order.leverage,
                ..NewOrder::new(&order.symbol, order.side, order.amount, order.price)
            };
            let id = at.paper.place(at.floor, request, at.t_us)?;
            placed_order(at, market, id)
        })
        .await
    }

    async fn cancel(&self, account: &OpenAccount, market: Market, symbol: &str, id: &str) -> Answer<Option<Order>> {
        let (symbol, id) = (symbol.to_owned(), id.to_owned());
        self.on(account, move |at| {
            let market = market_of(&symbol, market, at.t_us)?;
            at.paper.cancel(at.floor, &id, &symbol, at.t_us)?;
            Ok(id.parse().ok().and_then(|id| placed_order(at, market, id).ok()))
        })
        .await
    }

    async fn set_leverage(
        &self,
        account: &OpenAccount,
        symbols: &[String],
        leverage: Option<f64>,
    ) -> Answer<Vec<LeverageResult>> {
        let symbols = symbols.to_vec();
        self.on(account, move |at| Ok(symbols.into_iter().map(|symbol| leverage_of(at, symbol, leverage)).collect()))
            .await
    }

    async fn transfer(&self, account: &OpenAccount, asked: &TransferRequest) -> Answer<Transfer> {
        let wallets = (wallet_by_id(&asked.from)?, wallet_by_id(&asked.to)?);
        let (currency, amount) = (asked.currency.clone(), asked.amount);
        let moved =
            self.on(account, move |at| at.paper.transfer(at.floor, wallets, &currency, amount, at.t_us)).await?;
        Ok(Transfer {
            id: Some(moved.id.to_string()),
            status: Some("ok".to_owned()),
            currency: asked.currency.clone(),
            amount: moved.amount,
            from: asked.from.clone(),
            to: asked.to.clone(),
            symbol: None,
            ts_us: Some(moved.ts_us),
        })
    }
}

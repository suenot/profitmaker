//! Exchange accounts, read with the keys of their owners.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use tokio::time::timeout;
use tradersdk_providers::ErrorKind;
use tradersdk_providers::exchange::{Capability, Exchange, ExchangeResult, MarketType, Position};

use super::open_orders::OpenOrders;
use super::{PATIENCE, TradersdkProvider, answered, count, in_time, records, within};
use crate::contract::{
    ApiError, Balances, ErrorCode, LeverageMarketType, LeverageMarkets, Leverages, Market, MyTrades, Order, Orders,
    Positions, TsPrecision, TsUs,
};
use crate::keys::ExchangeKeys;
use crate::market::{AccountReader, Answer, HistoryQuery, OpenAccount, OrderKey, OrderSignal, OrdersNow};
use crate::time::now_us;

/// Whoever follows the orders of an account looks at them this often when the stream is silent. That asks the
/// exchange only when the list in memory is no longer believed.
const LOOK_EVERY: Duration = Duration::from_secs(2);

/// Orders and trades of the past, when the caller does not say how many.
const RECORDS: usize = 100;

/// A page asks for the balances, orders and positions of an account every few
/// seconds. An adapter reads the list of instruments first, about 2 MB, so it
/// stays for the next question, but not for good.
/// Longer than the time between two sweeps, so what waiting orders keep open is never dropped.
const IDLE: Duration = Duration::from_secs(7 * 60);
const MAX_SIGNED: usize = 32;

struct Signed {
    account: String,
    id: &'static str,
    market: MarketType,
    keys: ExchangeKeys,
    adapter: Adapter,
    used: Instant,
}

#[derive(Clone)]
pub(super) struct Adapter {
    pub exchange: Arc<dyn Exchange>,
    socket: Arc<Socket>,
    pub orders: Arc<OpenOrders>,
}

impl Signed {
    fn is_for(&self, account: &str, id: &str, market: MarketType) -> bool {
        self.account == account && self.id == id && self.market == market
    }
}

/// The connection that the orders of an adapter go over.
#[derive(Default)]
struct Socket(Mutex<SocketState>);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SocketState {
    #[default]
    Closed,
    Opening,
    /// Open, or not there for these keys. An adapter opens it again by itself when it breaks.
    Settled,
}

impl Socket {
    fn state(&self) -> MutexGuard<'_, SocketState> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the caller is the one who opens it.
    fn claim(&self) -> bool {
        let mut state = self.state();
        let closed = *state == SocketState::Closed;
        if closed {
            *state = SocketState::Opening;
        }
        closed
    }
}

/// The adapters that sign with the keys of an account.
#[derive(Default)]
pub struct SignedAdapters(Mutex<Vec<Signed>>);

impl SignedAdapters {
    /// New keys of an account get a new adapter, and the one with the old keys goes.
    fn get(
        &self,
        account: &OpenAccount,
        id: &'static str,
        market: MarketType,
        make: impl FnOnce() -> Answer<Arc<dyn Exchange>>,
    ) -> Answer<Adapter> {
        let mut open = self.open();
        let now = Instant::now();
        let same = |one: &Signed| one.is_for(&account.id, id, market);
        if let Some(found) = open.iter_mut().find(|one| same(one) && one.keys == account.keys) {
            found.used = now;
            return Ok(found.adapter.clone());
        }
        let adapter = Adapter { exchange: make()?, socket: Arc::default(), orders: Arc::default() };
        open.retain(|one| !same(one) && one.used.elapsed() < IDLE);
        if open.len() >= MAX_SIGNED
            && let Some(oldest) = (0..open.len()).min_by_key(|index| open[*index].used)
        {
            open.swap_remove(oldest);
        }
        open.push(Signed {
            account: account.id.clone(),
            id,
            market,
            keys: account.keys.clone(),
            adapter: adapter.clone(),
            used: now,
        });
        Ok(adapter)
    }

    /// Keeps an adapter from being dropped. `false`: there is none, or nobody has opened its connection.
    pub fn keep(&self, account: &str, id: &str, market: MarketType) -> bool {
        let mut open = self.open();
        let Some(found) = open.iter_mut().find(|one| one.is_for(account, id, market)) else { return false };
        found.used = Instant::now();
        *found.adapter.socket.state() != SocketState::Closed
    }

    /// Drops those that nobody uses, and the keys in them.
    pub fn sweep(&self) {
        self.open().retain(|one| one.used.elapsed() < IDLE);
    }

    fn open(&self) -> MutexGuard<'_, Vec<Signed>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

async fn open_for_orders(exchange: &dyn Exchange) -> ExchangeResult<()> {
    // An order is checked against its instrument first, so the list has to be there too.
    exchange.instruments().await?;
    if exchange.capabilities().has(Capability::ConnectOrders) {
        exchange.connect_orders().await?;
    }
    Ok(())
}

/// The exchange would say the same to these keys again.
pub(super) fn is_final(kind: ErrorKind) -> bool {
    matches!(kind, ErrorKind::Authentication | ErrorKind::PermissionDenied | ErrorKind::Unsupported)
}

/// Some exchanges list orders and trades of one symbol at a time.
async fn listed<T>(
    exchange: &dyn Exchange,
    query: &HistoryQuery,
    (capability, what): (Capability, &str),
    call: impl Future<Output = ExchangeResult<T>>,
) -> Answer<T> {
    let answer = in_time(call).await?;
    let needs_symbol = query.symbol.is_none() && exchange.capabilities().has(capability);
    match answer {
        Err(error) if needs_symbol && matches!(error.kind(), ErrorKind::Unsupported | ErrorKind::InvalidOrder) => {
            let message = format!("{} lists {what} of one symbol at a time: name the symbol", exchange.name());
            Err(ApiError::with(ErrorCode::BadRequest, message))
        }
        answer => answered(answer),
    }
}

/// Rows with their times, the oldest first and as many as asked for: the first
/// ones since a time, or else the last ones.
fn window<T>(mut rows: Vec<T>, query: &HistoryQuery, time: impl Fn(&T) -> TsUs) -> Vec<T> {
    rows.retain(|row| query.since_us.is_none_or(|since_us| time(row) >= since_us));
    rows.sort_by_key(&time);
    let limit = query.limit.unwrap_or(usize::MAX);
    if query.since_us.is_some() {
        rows.truncate(limit);
    } else {
        rows.drain(..rows.len().saturating_sub(limit));
    }
    rows
}

const MARGIN_ORDERS: &str = "reading margin orders yet.";

/// The market of a wallet. Exchanges name the wallets differently.
fn market_of(market: Market, wallet: Option<&str>) -> Answer<Market> {
    let Some(name) = wallet else { return Ok(market) };
    match name.to_lowercase().as_str() {
        "spot" | "trading" => Ok(Market::Spot),
        "swap" | "future" | "futures" | "linear" => Ok(Market::Futures),
        _ => Err(ApiError::with(ErrorCode::NotSupported, format!("provider tradersdk reads no {name} wallet"))),
    }
}

/// The library knows no margin accounts: it would trade on the spot account and read that one. So this is refused
/// here, before anything is sent, in the words of the Bun server (`marginOrders.ts`).
pub(super) fn refuse_margin(account: &OpenAccount, market: Market, what: &str) -> Answer<()> {
    if market != Market::Margin {
        return Ok(());
    }
    Err(ApiError::with(ErrorCode::NotSupported, format!("{} does not support {what}", account.exchange)))
}

impl TradersdkProvider {
    pub(super) fn adapter(&self, account: &OpenAccount, market: Market) -> Answer<Adapter> {
        refuse_margin(account, market, "margin accounts yet.")?;
        let (id, market) = Self::venue(&account.exchange, market)?;
        let make = || answered(self.connector.exchange(id, market, Some(&account.keys)));
        self.signed.get(account, id, market, make)
    }

    pub(super) fn signed(&self, account: &OpenAccount, market: Market) -> Answer<Arc<dyn Exchange>> {
        Ok(self.adapter(account, market)?.exchange)
    }

    pub(super) fn keep(&self, account_id: &str, exchange: &str, market: Market) -> bool {
        // Nothing is ever opened for margin.
        if market == Market::Margin {
            return true;
        }
        Self::venue(exchange, market).is_ok_and(|(id, market)| self.signed.keep(account_id, id, market))
    }

    /// Opens the connection for orders and the private stream in the background, unless that is done already.
    pub(super) fn connect(&self, account: &OpenAccount, market: Market) {
        let Ok(Adapter { exchange, socket, orders }) = self.adapter(account, market) else { return };
        orders.watch(&exchange);
        if !socket.claim() {
            return;
        }
        tokio::spawn(async move {
            let opened = timeout(PATIENCE, open_for_orders(exchange.as_ref())).await;
            let state = match opened {
                Ok(Ok(())) => SocketState::Settled,
                Ok(Err(error)) if is_final(error.kind()) => {
                    tracing::info!("{}: orders go over HTTP: {error}", exchange.name());
                    SocketState::Settled
                }
                Ok(Err(error)) => {
                    tracing::warn!("{}: the connection for orders did not open: {error}", exchange.name());
                    SocketState::Closed
                }
                Err(_) => SocketState::Closed,
            };
            *socket.state() = state;
        });
    }

    async fn held(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Vec<Position>> {
        let exchange = self.signed(account, market)?;
        // One symbol is a smaller question.
        let only = symbols.and_then(|symbols| if let [symbol] = symbols { Some(symbol.as_str()) } else { None });
        let mut positions = within(exchange.positions(only)).await?;
        if let Some(symbols) = symbols {
            positions.retain(|position| symbols.contains(&position.symbol));
        }
        Ok(positions)
    }
}

#[async_trait]
impl AccountReader for TradersdkProvider {
    async fn balances(
        &self,
        account: &OpenAccount,
        market: Market,
        wallet: Option<&str>,
        _symbol: Option<&str>,
    ) -> Answer<Balances> {
        let market = market_of(market, wallet)?;
        refuse_margin(account, market, "reading margin balances yet.")?;
        let exchange = self.signed(account, market)?;
        let balances = records::balances(within(exchange.balances()).await?);
        Ok(Balances {
            account_id: account.id.clone(),
            exchange: account.exchange.clone(),
            wallet: wallet.map(str::to_owned),
            ts_us: now_us(),
            ts_precision: TsPrecision::Us,
            balances,
        })
    }

    async fn orders(&self, account: &OpenAccount, query: &HistoryQuery, open_only: bool) -> Answer<Orders> {
        refuse_margin(account, query.market, MARGIN_ORDERS)?;
        let Adapter { exchange, orders, .. } = self.adapter(account, query.market)?;
        let symbol = query.symbol.as_deref();
        let open = (Capability::OpenOrders, "open orders");
        let mut found = if open_only {
            listed(exchange.as_ref(), query, open, orders.list(exchange.as_ref(), symbol)).await?
        } else {
            listed(exchange.as_ref(), query, open, orders.read(exchange.as_ref(), symbol)).await?
        };
        if !open_only {
            // Asked second: an order that ends in between is in both lists, not in neither.
            let past = (Capability::OrderHistory, "past orders");
            let limit = count(query.limit.unwrap_or(RECORDS));
            let history = exchange.order_history(symbol, query.since_us, limit);
            let finished = listed(exchange.as_ref(), query, past, history).await?;
            let ended: HashSet<&str> = finished.iter().map(|order| order.order_id.as_str()).collect();
            found.retain(|order| !ended.contains(order.order_id.as_str()));
            found.extend(finished);
        }
        let orders = found.into_iter().map(|order| records::order(&account.exchange, query.market, order)).collect();
        Ok(Orders { account_id: account.id.clone(), orders: window(orders, query, |order| order.ts_us) })
    }

    fn order_signal(&self, account: &OpenAccount, market: Market) -> Answer<OrderSignal> {
        refuse_margin(account, market, MARGIN_ORDERS)?;
        let orders = self.adapter(account, market)?.orders;
        if orders.is_refused() {
            let message = format!("{} does not tell of the orders of this account by itself", account.exchange);
            return Err(ApiError::with(ErrorCode::NotSupported, message));
        }
        Ok(OrderSignal { changed: orders.changes(), look_every: LOOK_EVERY })
    }

    async fn orders_now(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        known: &HashMap<OrderKey, Order>,
    ) -> Answer<OrdersNow> {
        refuse_margin(account, query.market, MARGIN_ORDERS)?;
        let Adapter { exchange, orders, .. } = self.adapter(account, query.market)?;
        let open = orders.list(exchange.as_ref(), query.symbol.as_deref());
        let open = listed(exchange.as_ref(), query, (Capability::OpenOrders, "open orders"), open).await?;
        let still: HashSet<_> = open.iter().map(|order| (order.symbol.as_str(), order.order_id.as_str())).collect();
        let ended = orders.ended(known.keys().filter(|(symbol, id)| !still.contains(&(symbol.as_str(), id.as_str()))));
        let record = |order| records::order(&account.exchange, query.market, order);
        let open = window(open.into_iter().map(record).collect(), query, |order| order.ts_us);
        Ok(OrdersNow { open, ended: ended.into_iter().map(record).collect() })
    }

    async fn positions(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Positions> {
        let held = self.held(account, market, symbols).await?;
        let positions = held.into_iter().filter_map(|one| records::position(&account.exchange, market, one)).collect();
        Ok(Positions { account_id: account.id.clone(), positions })
    }

    async fn my_trades(&self, account: &OpenAccount, query: &HistoryQuery) -> Answer<MyTrades> {
        refuse_margin(account, query.market, "reading margin trades yet.")?;
        let exchange = self.signed(account, query.market)?;
        let limit = count(query.limit.unwrap_or(RECORDS));
        let fills = exchange.fills(query.symbol.as_deref(), query.since_us, limit);
        let fills = listed(exchange.as_ref(), query, (Capability::Fills, "trades"), fills).await?;
        let trades = fills.into_iter().map(|fill| records::my_trade(&account.exchange, query.market, fill)).collect();
        Ok(MyTrades { account_id: account.id.clone(), trades: window(trades, query, |trade| trade.ts_us) })
    }

    /// Public data: the same for every account.
    async fn leverage_markets(
        &self,
        account: &OpenAccount,
        market_type: Option<LeverageMarketType>,
    ) -> Answer<LeverageMarkets> {
        let mut markets = Vec::new();
        if market_type != Some(LeverageMarketType::Future) {
            let book = within(self.exchange(&account.exchange, Market::Futures)?.instruments()).await?;
            markets.extend(book.all().iter().filter(|one| one.active).map(|one| records::leverage_market(one)));
            markets.sort_unstable_by(|a, b| a.symbol.cmp(&b.symbol));
        }
        Ok(LeverageMarkets { account_id: account.id.clone(), exchange: account.exchange.clone(), markets })
    }

    /// Of the contracts with a position: the library does not read the setting itself.
    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>, _: bool) -> Answer<Leverages> {
        let leverages = records::leverages(self.held(account, Market::Futures, symbols).await?);
        Ok(Leverages { account_id: account.id.clone(), exchange: account.exchange.clone(), leverages })
    }
}

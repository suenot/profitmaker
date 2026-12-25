//! A paper account of the demo exchange: wallets, orders filled at the invented prices, positions
//! on margin and a ledger of every movement. Nothing runs between requests: a request first
//! catches up with what happened to the resting orders since the last one.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Arc;

use super::data::{Rounding, snap};
use super::floor::Floor;
use super::markets::{DemoMarket, MarketType};
use crate::contract::{
    ApiError, Balance, ErrorCode, Fee, FreeBalance, Instrument, LedgerDirection, LedgerEntry, Leverage, LeverageSource,
    LiquidityRole, MarginMode, Market, MyTrade, Order, OrderStatus, Position, PositionSide, Side, TsPrecision,
};
use crate::time::DAY;

#[cfg(test)]
mod tests;

/// Contracts settle only in these.
const MARGIN_CURRENCIES: [&str; 2] = ["USDT", "USDC"];
const DEFAULT_LEVERAGE: f64 = 10.0;
const MAINTENANCE_MARGIN_RATE: f64 = 0.004;
/// A resting order is not looked for further back than this.
const FILL_LOOKBACK: i64 = 7 * DAY;
const MAX_HISTORY: usize = 500;
const MAX_OPEN_ORDERS: usize = 200;
const TRANSFER_DECIMALS: usize = 8;
const ROUNDING_ERROR: f64 = 1e-9;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Wallet {
    Spot,
    Funding,
    Future,
}

impl Wallet {
    pub const ALL: [Self; 3] = [Self::Spot, Self::Funding, Self::Future];

    pub fn id(self) -> &'static str {
        match self {
            Self::Spot => "spot",
            Self::Funding => "funding",
            Self::Future => "future",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Spot => "Spot",
            Self::Funding => "Funding",
            Self::Future => "USDⓈ-M Futures",
        }
    }
}

/// What a list of orders, trades or movements is cut to.
#[derive(Clone, Copy, Debug, Default)]
pub struct Window {
    pub since_us: Option<i64>,
    pub limit: Option<usize>,
}

impl Window {
    /// The first items from a time on, or the last ones. The items are oldest first.
    fn cut<T>(self, items: Vec<T>, time: impl Fn(&T) -> i64) -> Vec<T> {
        let limit = self.limit.unwrap_or(usize::MAX);
        match self.since_us {
            Some(since) => items.into_iter().filter(|item| time(item) >= since).take(limit).collect(),
            None => {
                let skipped = items.len().saturating_sub(limit);
                items.into_iter().skip(skipped).collect()
            }
        }
    }
}

/// An order to place. Without a price it is a market order.
#[derive(Clone, Copy, Debug)]
pub struct NewOrder<'a> {
    pub symbol: &'a str,
    pub side: Side,
    pub amount: f64,
    pub price: Option<f64>,
    pub reduce_only: bool,
}

#[derive(Clone, Copy, Debug, Default)]
struct Holding {
    total: f64,
    used: f64,
}

/// Funds a resting order keeps for itself.
struct Lock {
    wallet: Wallet,
    currency: String,
    amount: f64,
}

struct PaperOrder {
    id: u64,
    market: Arc<DemoMarket>,
    side: Side,
    price: Option<f64>,
    amount: f64,
    filled: f64,
    remaining: f64,
    cost: f64,
    fee: f64,
    /// What the fee is paid in: the quote currency, or what the contract settles in.
    fee_currency: String,
    reduce_only: bool,
    status: OrderStatus,
    lock: Option<Lock>,
    ts_us: i64,
    updated_us: i64,
}

struct PaperTrade {
    id: u64,
    order_id: u64,
    market: Arc<DemoMarket>,
    side: Side,
    role: LiquidityRole,
    price: f64,
    amount: f64,
    cost: f64,
    fee: Fee,
    ts_us: i64,
}

struct Movement {
    id: u64,
    wallet: Wallet,
    kind: &'static str,
    currency: String,
    /// Positive: the wallet got it.
    change: f64,
    after: f64,
    reference_id: u64,
    ts_us: i64,
}

struct PaperPosition {
    market: Arc<DemoMarket>,
    /// Negative: short.
    size: f64,
    entry_price: f64,
}

/// Cuts the noise of float arithmetic: 14 significant digits.
fn tidy(value: f64) -> f64 {
    if value.abs() < 1e-12 { 0.0 } else { format!("{value:.13e}").parse().unwrap_or(value) }
}

fn signed(side: Side, amount: f64) -> f64 {
    match side {
        Side::Buy => amount,
        Side::Sell => -amount,
    }
}

fn cost_of(market: &DemoMarket, price: f64, amount: f64) -> f64 {
    snap(price * amount, (market.price_decimals + market.amount_decimals).min(12), Rounding::Nearest)
}

/// How much of an order closes a position of the other side.
fn closing(size: f64, side: Side, amount: f64) -> f64 {
    if size * signed(side, 1.0) < 0.0 { amount.min(size.abs()) } else { 0.0 }
}

/// The size, the entry price and the realized profit after a trade of `delta`.
fn next_position(size: f64, entry: f64, delta: f64, price: f64) -> (f64, f64, f64) {
    let next = tidy(size + delta);
    if size * delta >= 0.0 {
        let entry = if next == 0.0 { price } else { (size * entry + delta * price) / next };
        return (next, tidy(entry), 0.0);
    }
    let realized = tidy(delta.abs().min(size.abs()) * (price - entry) * size.signum());
    // The rest of a trade larger than the position opens one of the other side.
    let entry = if next * size < 0.0 { price } else { entry };
    (next, entry, realized)
}

fn drop_oldest<T>(items: &mut VecDeque<T>) {
    if items.len() > MAX_HISTORY {
        items.pop_front();
    }
}

fn settle_of(market: &DemoMarket) -> Result<Option<&str>, ApiError> {
    match market.settle() {
        Some(settle) if !MARGIN_CURRENCIES.contains(&settle) => Err(ApiError::with(
            ErrorCode::NotSupported,
            format!("paper trading settles contracts only in {}", MARGIN_CURRENCIES.join(" and ")),
        )),
        settle => Ok(settle),
    }
}

fn invalid(message: impl Into<String>) -> ApiError {
    ApiError::with(ErrorCode::InvalidOrder, message)
}

#[derive(Default)]
pub struct Paper {
    holdings: BTreeMap<(Wallet, String), Holding>,
    /// All of them, by id.
    orders: Vec<PaperOrder>,
    trades: VecDeque<PaperTrade>,
    movements: VecDeque<Movement>,
    positions: BTreeMap<String, PaperPosition>,
    leverage: HashMap<String, f64>,
    last_us: i64,
}

impl Paper {
    /// Fills the resting orders that the market reached by now. Time never goes back.
    pub fn catch_up(&mut self, floor: &mut Floor, now_us: i64) -> i64 {
        let (from, to) = (self.last_us, now_us.max(self.last_us));
        if to > from {
            self.last_us = to;
            self.advance(floor, from, to);
        }
        to
    }

    fn advance(&mut self, floor: &mut Floor, from_us: i64, to_us: i64) {
        // The expiry of a contract comes before a fill at the same time.
        let mut events: Vec<(i64, bool, u64)> = Vec::new();
        for order in self.orders.iter().filter(|order| order.status == OrderStatus::Open) {
            let expiry = order.market.expiry_us.unwrap_or(i64::MAX);
            if expiry <= to_us {
                events.push((expiry, false, order.id));
            }
            let start = from_us.max(order.ts_us).max(to_us - FILL_LOOKBACK);
            let end = to_us.min(expiry - 1);
            if let Some(price) = order.price
                && let Some(at) = floor.first_cross(&order.market, order.side, price, start, end)
            {
                events.push((at, true, order.id));
            }
        }
        events.sort_unstable();
        for (at, filled, id) in events {
            let Ok(index) = self.orders.binary_search_by_key(&id, |order| order.id) else { continue };
            if self.orders[index].status != OrderStatus::Open {
                continue;
            }
            if filled {
                self.fill_resting(floor, index, at);
            } else {
                self.close(index, OrderStatus::Canceled, at);
            }
        }
        self.prune();
    }

    fn fill_resting(&mut self, floor: &mut Floor, index: usize, t_us: i64) {
        let order = &self.orders[index];
        let (market, side) = (Arc::clone(&order.market), order.side);
        let (Some(price), mut amount) = (order.price, order.remaining) else { return };
        let size = self.size(&market.symbol);
        if order.reduce_only {
            amount = closing(size, side, amount);
            if amount <= 0.0 {
                return self.close(index, OrderStatus::Canceled, t_us);
            }
        }
        if let Some(settle) = market.settle()
            && tidy(amount - closing(size, side, amount)) > 0.0
        {
            self.release(index);
            let fee = tidy(cost_of(&market, price, amount) * market.maker());
            let effect = self.fill_effect(floor, &market, signed(side, amount), price, fee, t_us);
            if self.free(floor, Wallet::Future, settle, t_us) + effect < -ROUNDING_ERROR {
                return self.close(index, OrderStatus::Canceled, t_us);
            }
        }
        self.fill(floor, index, price, amount, t_us, LiquidityRole::Maker);
        if self.orders[index].status == OrderStatus::Open {
            self.close(index, OrderStatus::Canceled, t_us);
        }
    }

    fn fill(&mut self, floor: &mut Floor, index: usize, price: f64, amount: f64, t_us: i64, role: LiquidityRole) {
        self.release(index);
        let order = &self.orders[index];
        let (market, side, order_id) = (Arc::clone(&order.market), order.side, order.id);
        let fee_currency = order.fee_currency.clone();
        let rate = if role == LiquidityRole::Taker { market.taker() } else { market.maker() };
        let cost = cost_of(&market, price, amount);
        let fee = tidy(cost * rate);
        let id = floor.next_id();
        let wallet = if market.contract() {
            let (size, entry) = self.position(&market.symbol);
            let (size, entry_price, realized) = next_position(size, entry, signed(side, amount), price);
            if size == 0.0 {
                self.positions.remove(&market.symbol);
            } else {
                let position = PaperPosition { market: Arc::clone(&market), size, entry_price };
                self.positions.insert(market.symbol.clone(), position);
            }
            if realized != 0.0 {
                self.post(floor, Wallet::Future, "trade", &fee_currency, realized, id, t_us);
            }
            Wallet::Future
        } else {
            let mut legs = [(&market.quote, -signed(side, cost)), (&market.base, signed(side, amount))];
            if side == Side::Sell {
                legs.reverse();
            }
            for (currency, change) in legs {
                self.post(floor, Wallet::Spot, "trade", currency, change, id, t_us);
            }
            Wallet::Spot
        };
        if fee > 0.0 {
            self.post(floor, wallet, "fee", &fee_currency, -fee, id, t_us);
        }
        let order = &mut self.orders[index];
        order.filled = tidy(order.filled + amount);
        order.remaining = tidy(order.amount - order.filled).max(0.0);
        order.cost = tidy(order.cost + cost);
        order.fee = tidy(order.fee + fee);
        order.updated_us = t_us;
        if order.remaining == 0.0 {
            order.status = OrderStatus::Closed;
        }
        let fee = Fee { currency: fee_currency, cost: fee, rate: Some(rate) };
        self.trades.push_back(PaperTrade { id, order_id, market, side, role, price, amount, cost, fee, ts_us: t_us });
        drop_oldest(&mut self.trades);
    }

    /// Places an order: one that reaches the book is filled at once at its best price.
    pub fn place(&mut self, floor: &mut Floor, request: NewOrder<'_>, now_us: i64) -> Result<(), ApiError> {
        let t = self.catch_up(floor, now_us);
        let market = Arc::new(floor.market(request.symbol, t)?);
        if !market.active {
            return Err(ApiError::with(ErrorCode::BadRequest, format!("market {} has expired", market.symbol)));
        }
        let (side, reduce_only) = (request.side, request.reduce_only);
        let settle = settle_of(&market)?;
        let price = request.price.map(|price| snap(price, market.price_decimals, Rounding::Nearest));
        if price.is_some_and(|price| !(price > 0.0 && price.is_finite())) {
            return Err(invalid(format!("order price must be at least {}", market.tick)));
        }
        let mut amount = snap(request.amount, market.amount_decimals, Rounding::Down);
        if !(amount > 0.0 && amount.is_finite()) {
            return Err(invalid(format!("order amount must be at least {}", market.step)));
        }
        let (bid, ask) = floor.best(&market, t);
        let (touch, crosses) = match side {
            Side::Buy => (ask, price.is_none_or(|price| price >= ask)),
            Side::Sell => (bid, price.is_none_or(|price| price <= bid)),
        };
        let size = self.size(&market.symbol);
        if reduce_only {
            let reduces = closing(size, side, amount);
            if reduces <= 0.0 {
                let message = format!("a reduce-only order would not reduce the {} position", market.symbol);
                return Err(invalid(message));
            }
            if crosses {
                amount = reduces;
            }
        }
        let expected = if crosses { touch } else { price.unwrap_or(touch) };
        let cost = cost_of(&market, expected, amount);
        if !reduce_only && cost < market.min_cost {
            return Err(invalid(format!("order value {cost} is below the minimum {}", market.min_cost)));
        }
        let open = self.orders.iter().filter(|order| order.status == OrderStatus::Open).count();
        if !crosses && open >= MAX_OPEN_ORDERS {
            return Err(invalid(format!("an account can hold at most {MAX_OPEN_ORDERS} open orders")));
        }

        let rate = if crosses { market.taker() } else { market.maker() };
        let mut lock = None;
        if let Some(settle) = settle {
            let opening = tidy(amount - closing(size, side, amount));
            let fee = tidy(cost * rate);
            if opening > 0.0 && crosses {
                let free = self.free(floor, Wallet::Future, settle, t);
                let after = tidy(free + self.fill_effect(floor, &market, signed(side, amount), touch, fee, t));
                if after < -ROUNDING_ERROR {
                    let message =
                        format!("not enough {settle} in the future wallet: {free} free, {after} after this order");
                    return Err(ApiError::with(ErrorCode::InsufficientFunds, message));
                }
            } else if opening > 0.0 {
                let need = tidy(opening * expected / self.leverage_of(&market.symbol) + fee);
                self.require(floor, Wallet::Future, settle, need, t)?;
                lock = Some(Lock { wallet: Wallet::Future, currency: settle.to_owned(), amount: need });
            }
        } else {
            let (currency, need) = match side {
                Side::Buy => (&market.quote, tidy(cost * (1.0 + rate))),
                Side::Sell => (&market.base, amount),
            };
            self.require(floor, Wallet::Spot, currency, need, t)?;
            if !crosses {
                lock = Some(Lock { wallet: Wallet::Spot, currency: currency.clone(), amount: need });
            }
        }
        if let Some(Lock { wallet, currency, amount }) = &lock {
            let holding = self.holding(*wallet, currency);
            holding.used = tidy(holding.used + amount);
        }
        self.orders.push(PaperOrder {
            id: floor.next_id(),
            fee_currency: settle.unwrap_or(&market.quote).to_owned(),
            market,
            side,
            price,
            amount,
            filled: 0.0,
            remaining: amount,
            cost: 0.0,
            fee: 0.0,
            reduce_only,
            status: OrderStatus::Open,
            lock,
            ts_us: t,
            updated_us: t,
        });
        if crosses {
            self.fill(floor, self.orders.len() - 1, touch, amount, t, LiquidityRole::Taker);
        }
        self.prune();
        Ok(())
    }

    /// Money from nowhere.
    pub fn deposit(&mut self, floor: &mut Floor, wallet: Wallet, currency: &str, amount: f64, now_us: i64) {
        let t = self.catch_up(floor, now_us);
        let reference = floor.next_id();
        self.post(floor, wallet, "transaction", currency, amount, reference, t);
    }

    pub fn transfer(
        &mut self,
        floor: &mut Floor,
        (from, to): (Wallet, Wallet),
        currency: &str,
        amount: f64,
        now_us: i64,
    ) -> Result<(), ApiError> {
        let t = self.catch_up(floor, now_us);
        if from == to {
            return Err(ApiError::because(ErrorCode::BadRequest, "a transfer needs two different wallets"));
        }
        if [from, to].contains(&Wallet::Future) && !MARGIN_CURRENCIES.contains(&currency) {
            let message = format!("the future wallet holds only {}", MARGIN_CURRENCIES.join(" and "));
            return Err(ApiError::with(ErrorCode::BadRequest, message));
        }
        let amount = snap(amount, TRANSFER_DECIMALS, Rounding::Down);
        if !(amount > 0.0 && amount.is_finite()) {
            return Err(ApiError::because(ErrorCode::BadRequest, "transfer amount must be a positive number"));
        }
        self.require(floor, from, currency, amount, t)?;
        let reference = floor.next_id();
        self.post(floor, from, "transfer", currency, -amount, reference, t);
        self.post(floor, to, "transfer", currency, amount, reference, t);
        Ok(())
    }

    /// Chooses the leverage of a contract the account has no position and no order in.
    pub fn choose_leverage(&mut self, symbol: &str, leverage: f64) {
        self.leverage.insert(symbol.to_owned(), leverage);
    }

    fn leverage_of(&self, symbol: &str) -> f64 {
        self.leverage.get(symbol).copied().unwrap_or(DEFAULT_LEVERAGE)
    }

    fn position(&self, symbol: &str) -> (f64, f64) {
        self.positions.get(symbol).map_or((0.0, 0.0), |position| (position.size, position.entry_price))
    }

    /// The size of the position in a contract, negative when it is short.
    pub fn size(&self, symbol: &str) -> f64 {
        self.position(symbol).0
    }

    /// How a trade changes the free margin.
    fn fill_effect(&self, floor: &mut Floor, market: &DemoMarket, delta: f64, price: f64, fee: f64, t_us: i64) -> f64 {
        let (size, entry) = self.position(&market.symbol);
        let (next_size, next_entry, realized) = next_position(size, entry, delta, price);
        let mark = floor.price(market, t_us);
        let loss = (next_size * (mark - next_entry)).min(0.0) - (size * (mark - entry)).min(0.0);
        let margin = (next_size.abs() * next_entry - size.abs() * entry) / self.leverage_of(&market.symbol);
        tidy(realized - fee + loss - margin)
    }

    #[allow(clippy::too_many_arguments)]
    fn post(
        &mut self,
        floor: &mut Floor,
        wallet: Wallet,
        kind: &'static str,
        currency: &str,
        change: f64,
        reference_id: u64,
        ts_us: i64,
    ) {
        let holding = self.holding(wallet, currency);
        holding.total = tidy(holding.total + change);
        let after = holding.total;
        let (id, currency) = (floor.next_id(), currency.to_owned());
        self.movements.push_back(Movement { id, wallet, kind, currency, change, after, reference_id, ts_us });
        drop_oldest(&mut self.movements);
    }

    fn holding(&mut self, wallet: Wallet, currency: &str) -> &mut Holding {
        self.holdings.entry((wallet, currency.to_owned())).or_default()
    }

    fn release(&mut self, index: usize) {
        if let Some(Lock { wallet, currency, amount }) = self.orders[index].lock.take() {
            let holding = self.holding(wallet, &currency);
            holding.used = tidy(holding.used - amount).max(0.0);
        }
    }

    fn close(&mut self, index: usize, status: OrderStatus, t_us: i64) {
        self.release(index);
        let order = &mut self.orders[index];
        (order.status, order.updated_us) = (status, t_us);
    }

    /// Forgets the oldest finished orders.
    fn prune(&mut self) {
        let finished = self.orders.iter().filter(|order| order.status != OrderStatus::Open).count();
        let mut extra = finished.saturating_sub(MAX_HISTORY);
        self.orders.retain(|order| {
            let forget = extra > 0 && order.status != OrderStatus::Open;
            extra -= usize::from(forget);
            !forget
        });
    }

    fn require(&self, floor: &mut Floor, wallet: Wallet, currency: &str, need: f64, t_us: i64) -> Result<(), ApiError> {
        let free = self.free(floor, wallet, currency, t_us);
        if free + ROUNDING_ERROR >= need {
            return Ok(());
        }
        let message = format!("not enough {currency} in the {} wallet: needs {need}, has {free}", wallet.id());
        Err(ApiError::with(ErrorCode::InsufficientFunds, message))
    }

    /// What an order or a transfer can use: a loss of open positions counts, a profit does not.
    pub fn free(&self, floor: &mut Floor, wallet: Wallet, currency: &str, t_us: i64) -> f64 {
        let holding = self.holdings.get(&(wallet, currency.to_owned())).copied().unwrap_or_default();
        let mut free = holding.total - holding.used;
        if wallet == Wallet::Future {
            for position in self.positions.values().filter(|held| held.market.settle() == Some(currency)) {
                let mark = floor.price(&position.market, t_us);
                free += (position.size * (mark - position.entry_price)).min(0.0);
            }
            free -= self.position_margin(currency);
        }
        tidy(free)
    }

    fn position_margin(&self, currency: &str) -> f64 {
        let held = self.positions.values().filter(|position| position.market.settle() == Some(currency));
        held.map(|held| held.size.abs() * held.entry_price / self.leverage_of(&held.market.symbol)).sum()
    }

    /// The currencies of a wallet by name, without the empty ones.
    pub fn balances(&self, wallet: Wallet) -> Vec<Balance> {
        let mut out = Vec::new();
        for ((_, currency), holding) in self.holdings.iter().filter(|((of, _), _)| *of == wallet) {
            let margin = if wallet == Wallet::Future { self.position_margin(currency) } else { 0.0 };
            let used = tidy(holding.used + margin);
            let free = tidy(holding.total - used);
            if holding.total != 0.0 || used != 0.0 || free != 0.0 {
                let currency = currency.clone();
                out.push(Balance { currency, free: Some(free), used: Some(used), total: Some(holding.total) });
            }
        }
        out
    }

    /// What can leave a wallet.
    pub fn transferable(&self, floor: &mut Floor, wallet: Wallet, t_us: i64) -> Vec<FreeBalance> {
        let held = self.holdings.keys().filter(|(of, _)| *of == wallet);
        held.map(|(_, currency)| FreeBalance {
            currency: currency.clone(),
            free: self.free(floor, wallet, currency, t_us),
        })
        .filter(|balance| balance.free > 0.0)
        .collect()
    }

    /// The orders of a market, oldest first.
    pub fn orders(&self, exchange: &str, asked: &Asked<'_>, open_only: bool) -> Vec<Order> {
        let asked_for =
            |order: &&PaperOrder| asked.includes(&order.market) && (!open_only || order.status == OrderStatus::Open);
        let orders = self.orders.iter().filter(asked_for).map(|order| describe_order(order, exchange, asked.market));
        asked.window.cut(orders.collect(), |order| order.ts_us)
    }

    /// The trades of a market, oldest first.
    pub fn trades(&self, exchange: &str, asked: &Asked<'_>) -> Vec<MyTrade> {
        let trades = self.trades.iter().filter(|trade| asked.includes(&trade.market)).map(|trade| MyTrade {
            instrument: instrument(exchange, asked.market, &trade.market.symbol),
            id: trade.id.to_string(),
            order_id: Some(trade.order_id.to_string()),
            side: trade.side,
            price: trade.price,
            amount: trade.amount,
            cost: Some(trade.cost),
            fee: Some(trade.fee.clone()),
            taker_or_maker: Some(trade.role),
            ts_us: trade.ts_us,
            ts_precision: TsPrecision::Us,
        });
        asked.window.cut(trades.collect(), |trade| trade.ts_us)
    }

    /// The movements of a wallet, oldest first.
    pub fn ledger(&self, wallet: Wallet, currency: Option<&str>, window: Window) -> Vec<LedgerEntry> {
        let of_wallet =
            |entry: &&Movement| entry.wallet == wallet && currency.is_none_or(|currency| currency == entry.currency);
        let entries = self.movements.iter().filter(of_wallet).map(|entry| LedgerEntry {
            id: entry.id.to_string(),
            kind: entry.kind.to_owned(),
            direction: Some(if entry.change >= 0.0 { LedgerDirection::In } else { LedgerDirection::Out }),
            currency: entry.currency.clone(),
            amount: tidy(entry.change.abs()),
            balance_after: Some(entry.after),
            fee: None,
            status: Some("ok".to_owned()),
            reference_id: Some(entry.reference_id.to_string()),
            wallet: Some(entry.wallet.id().to_owned()),
            ts_us: entry.ts_us,
            ts_precision: TsPrecision::Us,
        });
        window.cut(entries.collect(), |entry| entry.ts_us)
    }

    /// The open positions by symbol.
    pub fn positions(&self, floor: &mut Floor, market: Market, t_us: i64) -> Vec<Position> {
        let mut out = Vec::with_capacity(self.positions.len());
        for (symbol, held) in &self.positions {
            let (leverage, entry) = (self.leverage_of(symbol), held.entry_price);
            let mark = floor.price(&held.market, t_us);
            let contracts = tidy(held.size.abs());
            // The loss that leaves only the maintenance margin.
            let distance = 1.0 / leverage - MAINTENANCE_MARGIN_RATE;
            let (side, liquidation) = if held.size > 0.0 {
                (PositionSide::Long, entry * (1.0 - distance))
            } else {
                (PositionSide::Short, entry * (1.0 + distance))
            };
            let price = |price: f64| Some(snap(price, held.market.price_decimals, Rounding::Nearest));
            out.push(Position {
                instrument: instrument(floor.exchange(), market, symbol),
                side,
                contracts,
                contract_size: Some(1.0),
                entry_price: price(entry),
                mark_price: Some(mark),
                liquidation_price: price(liquidation.max(0.0)),
                notional: Some(tidy(contracts * mark)),
                unrealized_pnl: Some(tidy(held.size * (mark - entry))),
                leverage: Some(leverage),
                margin_mode: Some(MarginMode::Cross),
                collateral: None,
                ts_us: t_us,
                ts_precision: TsPrecision::Us,
            });
        }
        out
    }

    /// The leverage of the asked contracts, or of those the account used or chose one for.
    pub fn leverages(&self, symbols: Option<&[String]>, now_us: i64) -> Result<Vec<Leverage>, ApiError> {
        let symbols: Vec<String> = match symbols {
            Some(symbols) => symbols.to_vec(),
            None => {
                let traded = self.orders.iter().filter(|order| order.market.contract());
                let mut known: Vec<_> = traded.map(|order| order.market.symbol.clone()).collect();
                known.extend(self.leverage.keys().cloned());
                known.sort_unstable();
                known.dedup();
                known
            }
        };
        let one = |symbol: String| {
            if super::market_for(&symbol, now_us)?.kind == MarketType::Spot {
                let message = format!("{symbol} is not a contract market");
                return Err(ApiError::with(ErrorCode::BadRequest, message));
            }
            let leverage = Some(self.leverage_of(&symbol));
            Ok(Leverage {
                symbol,
                leverage,
                long_leverage: leverage,
                short_leverage: leverage,
                margin_mode: Some(MarginMode::Cross),
                source: LeverageSource::Settings,
            })
        };
        symbols.into_iter().map(one).collect()
    }
}

/// Which orders or trades are asked for.
#[derive(Clone, Copy, Debug)]
pub struct Asked<'a> {
    pub market: Market,
    pub symbol: Option<&'a str>,
    pub window: Window,
}

impl Asked<'_> {
    fn includes(&self, market: &DemoMarket) -> bool {
        self.symbol.is_none_or(|symbol| symbol == market.symbol) && market.contract() == self.market.is_derivative()
    }
}

fn instrument(exchange: &str, market: Market, symbol: &str) -> Instrument {
    Instrument { exchange: exchange.to_owned(), market, symbol: symbol.to_owned() }
}

fn describe_order(order: &PaperOrder, exchange: &str, market: Market) -> Order {
    let average = (order.filled > 0.0).then(|| tidy(order.cost / order.filled));
    let (kind, time_in_force) = if order.price.is_some() { ("limit", "GTC") } else { ("market", "GTC") };
    Order {
        instrument: instrument(exchange, market, &order.market.symbol),
        id: order.id.to_string(),
        client_order_id: None,
        kind: kind.to_owned(),
        side: order.side,
        status: order.status,
        // A market order has no price of its own; what it was filled at says more than nothing.
        price: order.price.or(average),
        trigger_price: None,
        take_profit_price: None,
        stop_loss_price: None,
        average,
        amount: order.amount,
        filled: order.filled,
        remaining: Some(order.remaining),
        cost: Some(order.cost),
        reduce_only: Some(order.reduce_only),
        post_only: Some(false),
        time_in_force: Some(time_in_force.to_owned()),
        fee: Some(Fee { currency: order.fee_currency.clone(), cost: order.fee, rate: None }),
        ts_us: order.ts_us,
        ts_precision: TsPrecision::Us,
        updated_ts_us: Some(order.updated_us),
    }
}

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
    LiquidityRole, MarginMode, Market, MyTrade, Order, OrderStatus, Position, PositionSide, Reach, Side, TimeInForce,
    TsPrecision,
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
    pub post_only: bool,
    pub time_in_force: TimeInForce,
    pub client_order_id: Option<&'a str>,
    /// The order waits outside the book until the market reaches this price.
    pub trigger: Option<(f64, Reach)>,
    /// Where the position is closed once the order is filled.
    pub take_profit: Option<f64>,
    pub stop_loss: Option<f64>,
    /// The order carries its leverage, as on KuCoin. The account keeps one for each
    /// contract, so it becomes that of the contract, unless the order only reduces.
    pub leverage: Option<u32>,
}

impl<'a> NewOrder<'a> {
    pub fn new(symbol: &'a str, side: Side, amount: f64, price: Option<f64>) -> Self {
        Self {
            symbol,
            side,
            amount,
            price,
            reduce_only: false,
            post_only: false,
            time_in_force: TimeInForce::Gtc,
            client_order_id: None,
            trigger: None,
            take_profit: None,
            stop_loss: None,
            leverage: None,
        }
    }
}

/// Funds that moved between two wallets.
#[derive(Clone, Copy, Debug)]
pub struct Moved {
    pub id: u64,
    pub amount: f64,
    pub ts_us: i64,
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
    /// The value and the fee of a contract order: another leverage locks another amount.
    margin: Option<(f64, f64)>,
}

struct Trigger {
    price: f64,
    when: Reach,
    /// Not fired yet.
    waits: bool,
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
    post_only: bool,
    time_in_force: TimeInForce,
    client_order_id: Option<String>,
    trigger: Option<Trigger>,
    take_profit: Option<f64>,
    stop_loss: Option<f64>,
    /// The other of two orders that close the same position: when one fires, the other is canceled.
    sibling: Option<u64>,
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

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::with(ErrorCode::BadRequest, message)
}

/// The market, the price and the amount of an order, the way the market writes them.
fn checked(
    floor: &mut Floor,
    order: &NewOrder<'_>,
    t_us: i64,
) -> Result<(Arc<DemoMarket>, Option<f64>, f64), ApiError> {
    let market = floor.market(order.symbol, t_us)?;
    if !market.active {
        return Err(bad(format!("market {} has expired", market.symbol)));
    }
    if order.price.is_none() && order.post_only {
        return Err(invalid("a market order cannot be post-only"));
    }
    if order.reduce_only && !market.contract() {
        return Err(bad("reduce-only orders are for contracts only"));
    }
    settle_of(&market)?;
    let price = order.price.map(|price| snap(price, market.price_decimals, Rounding::Nearest));
    if price.is_some_and(|price| !(price > 0.0 && price.is_finite())) {
        return Err(invalid(format!("order price must be at least {}", market.tick)));
    }
    let amount = snap(order.amount, market.amount_decimals, Rounding::Down);
    if !(amount > 0.0 && amount.is_finite()) {
        return Err(invalid(format!("order amount must be at least {}", market.step)));
    }
    Ok((Arc::new(market), price, amount))
}

/// A price that closes the position of an order: above the entry or below it.
fn exit_level(
    market: &DemoMarket,
    (name, level): (&str, Option<f64>),
    side: Side,
    above: bool,
    entry: f64,
) -> Result<Option<f64>, ApiError> {
    let Some(level) = level else { return Ok(None) };
    let level = snap(level, market.price_decimals, Rounding::Nearest);
    if level > 0.0 && level.is_finite() && if above { level > entry } else { level < entry } {
        return Ok(Some(level));
    }
    let (side, place) = (if side == Side::Buy { "buy" } else { "sell" }, if above { "above" } else { "below" });
    Err(invalid(format!("the {name} of a {side} must be {place} the entry price {entry}")))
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
        let mut from = from_us;
        while let Some(again) = self.replay(floor, from, to_us) {
            from = again;
        }
        self.prune();
    }

    /// Goes through what happened to the open orders. Stops where a new order appeared, or an order
    /// changed what it waits for: the rest has to be looked at again from the returned time on.
    fn replay(&mut self, floor: &mut Floor, from_us: i64, to_us: i64) -> Option<i64> {
        // The expiry of a contract comes before a fill at the same time.
        let mut events: Vec<(i64, bool, u64)> = Vec::new();
        for order in self.orders.iter().filter(|order| order.status == OrderStatus::Open) {
            let expiry = order.market.expiry_us.unwrap_or(i64::MAX);
            if expiry <= to_us {
                events.push((expiry, false, order.id));
            }
            let start = from_us.max(order.ts_us).max(to_us - FILL_LOOKBACK);
            let end = to_us.min(expiry - 1);
            let level = match &order.trigger {
                // The price that a seller gets rises to a level, the one that a buyer pays falls to it.
                Some(Trigger { price, when: Reach::Above, waits: true }) => Some((Side::Sell, *price)),
                Some(Trigger { price, when: Reach::Below, waits: true }) => Some((Side::Buy, *price)),
                _ => order.price.map(|price| (order.side, price)),
            };
            if let Some((side, price)) = level
                && let Some(at) = floor.first_cross(&order.market, side, price, start, end)
            {
                events.push((at, true, order.id));
            }
        }
        events.sort_unstable();
        for (at, reached, id) in events {
            let Some(index) = self.open_order(id) else { continue };
            if !reached {
                self.close(index, OrderStatus::Canceled, at);
            } else if self.orders[index].trigger.as_ref().is_some_and(|trigger| trigger.waits) {
                self.fire(floor, index, at);
                return Some(at - 1);
            } else {
                let orders = self.orders.len();
                self.fill_resting(floor, index, at);
                if self.orders.len() > orders {
                    return Some(at - 1);
                }
            }
        }
        None
    }

    fn open_order(&self, id: u64) -> Option<usize> {
        let index = self.orders.binary_search_by_key(&id, |order| order.id).ok()?;
        (self.orders[index].status == OrderStatus::Open).then_some(index)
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

    /// Keeps an order outside the book until the market reaches its trigger price. It locks no funds.
    fn hold(
        &mut self,
        floor: &mut Floor,
        request: &NewOrder<'_>,
        (level, when): (f64, Reach),
        t_us: i64,
        may_fire_now: bool,
    ) -> Result<usize, ApiError> {
        if request.post_only {
            return Err(invalid("a trigger order cannot be post-only"));
        }
        if request.take_profit.is_some() || request.stop_loss.is_some() {
            return Err(ApiError::because(
                ErrorCode::NotSupported,
                "the demo venue attaches a take profit and a stop loss to plain orders only",
            ));
        }
        let (market, price, amount) = checked(floor, request, t_us)?;
        let level = snap(level, market.price_decimals, Rounding::Nearest);
        if !(level > 0.0 && level.is_finite()) {
            return Err(invalid(format!("trigger price must be at least {}", market.tick)));
        }
        let (bid, ask) = floor.best(&market, t_us);
        let reached = match when {
            Reach::Above => bid >= level,
            Reach::Below => ask <= level,
        };
        if reached && !may_fire_now {
            let message = format!("the market already reached the trigger price {level}: the order would fire at once");
            return Err(invalid(message));
        }
        self.room_for_one_more()?;
        let index = self.remember(floor, request, market, price, amount, t_us);
        self.orders[index].trigger = Some(Trigger { price: level, when, waits: true });
        if reached {
            self.fire(floor, index, t_us);
        }
        Ok(index)
    }

    /// Sends an order that waited for its price to the book. One that cannot be placed now is canceled.
    fn fire(&mut self, floor: &mut Floor, index: usize, t_us: i64) {
        let order = &mut self.orders[index];
        if let Some(trigger) = &mut order.trigger {
            trigger.waits = false;
        }
        if let Some(sibling) = order.sibling.take().and_then(|id| self.open_order(id)) {
            self.close(sibling, OrderStatus::Canceled, t_us);
        }
        let order = &self.orders[index];
        let market = Arc::clone(&order.market);
        let request = NewOrder {
            reduce_only: order.reduce_only,
            time_in_force: order.time_in_force,
            ..NewOrder::new(&market.symbol, order.side, order.amount, order.price)
        };
        if self.submit(floor, &request, t_us, Some(index)).is_err() {
            self.close(index, OrderStatus::Canceled, t_us);
        }
    }

    /// Places the take profit and the stop loss of an order that was filled.
    fn place_exits(&mut self, floor: &mut Floor, index: usize, t_us: i64) {
        let order = &self.orders[index];
        let (market, filled) = (Arc::clone(&order.market), order.filled);
        let (side, profit, loss) = match order.side {
            Side::Buy => (Side::Sell, Reach::Above, Reach::Below),
            Side::Sell => (Side::Buy, Reach::Below, Reach::Above),
        };
        let exits = [(order.take_profit, profit), (order.stop_loss, loss)];
        let request = NewOrder { reduce_only: market.contract(), ..NewOrder::new(&market.symbol, side, filled, None) };
        let mut first: Option<usize> = None;
        for (level, when) in exits {
            let Some(level) = level else { continue };
            // An account with too many open orders gets no exit.
            let Ok(exit) = self.hold(floor, &request, (level, when), t_us, true) else { continue };
            let fired = self.orders[exit].trigger.as_ref().is_some_and(|trigger| !trigger.waits);
            if let Some(first) = first {
                if fired {
                    self.close(first, OrderStatus::Canceled, t_us);
                } else {
                    self.orders[first].sibling = Some(self.orders[exit].id);
                    self.orders[exit].sibling = Some(self.orders[first].id);
                }
            }
            if fired {
                return;
            }
            first = Some(exit);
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
        let exits = order.take_profit.is_some() || order.stop_loss.is_some();
        let fee = Fee { currency: fee_currency, cost: fee, rate: Some(rate) };
        self.trades.push_back(PaperTrade { id, order_id, market, side, role, price, amount, cost, fee, ts_us: t_us });
        drop_oldest(&mut self.trades);
        // An order is filled in one trade: nothing more comes to it.
        if exits {
            self.place_exits(floor, index, t_us);
        }
    }

    /// Places an order and returns its id: one that reaches the book is filled at once at its best price.
    pub fn place(&mut self, floor: &mut Floor, request: NewOrder<'_>, now_us: i64) -> Result<u64, ApiError> {
        let t = self.catch_up(floor, now_us);
        let before = self.leverage_of(request.symbol);
        let changed = match request.leverage.filter(|_| !request.reduce_only) {
            Some(leverage) => self.set_leverage(floor, request.symbol, leverage.into(), now_us)?,
            None => false,
        };
        let placed = match request.trigger {
            Some(trigger) => self.hold(floor, &request, trigger, t, false),
            None => self.submit(floor, &request, t, None),
        };
        if placed.is_err() && changed {
            self.set_leverage(floor, request.symbol, before, now_us)?;
        }
        let index = placed?;
        let id = self.orders[index].id;
        self.prune();
        Ok(id)
    }

    fn room_for_one_more(&self) -> Result<(), ApiError> {
        let open = self.orders.iter().filter(|order| order.status == OrderStatus::Open).count();
        if open >= MAX_OPEN_ORDERS {
            return Err(invalid(format!("an account can hold at most {MAX_OPEN_ORDERS} open orders")));
        }
        Ok(())
    }

    /// Adds an open order of which nothing is filled yet.
    fn remember(
        &mut self,
        floor: &mut Floor,
        request: &NewOrder<'_>,
        market: Arc<DemoMarket>,
        price: Option<f64>,
        amount: f64,
        t_us: i64,
    ) -> usize {
        self.orders.push(PaperOrder {
            id: floor.next_id(),
            fee_currency: market.settle().unwrap_or(&market.quote).to_owned(),
            market,
            side: request.side,
            price,
            amount,
            filled: 0.0,
            remaining: amount,
            cost: 0.0,
            fee: 0.0,
            reduce_only: request.reduce_only,
            post_only: request.post_only,
            time_in_force: request.time_in_force,
            client_order_id: request.client_order_id.map(str::to_owned),
            trigger: None,
            take_profit: None,
            stop_loss: None,
            sibling: None,
            status: OrderStatus::Open,
            lock: None,
            ts_us: t_us,
            updated_us: t_us,
        });
        self.orders.len() - 1
    }

    /// Sends an order to the book: a new one, or one that was held until its trigger fired.
    fn submit(
        &mut self,
        floor: &mut Floor,
        request: &NewOrder<'_>,
        t: i64,
        held: Option<usize>,
    ) -> Result<usize, ApiError> {
        let (market, price, mut amount) = checked(floor, request, t)?;
        let (side, reduce_only, settle) = (request.side, request.reduce_only, market.settle());
        let (bid, ask) = floor.best(&market, t);
        let (touch, crosses) = match side {
            Side::Buy => (ask, price.is_none_or(|price| price >= ask)),
            Side::Sell => (bid, price.is_none_or(|price| price <= bid)),
        };
        if crosses && request.post_only {
            return Err(invalid("a post-only order would take liquidity"));
        }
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
        let buy = side == Side::Buy;
        let take_profit = exit_level(&market, ("take profit", request.take_profit), side, buy, expected)?;
        let stop_loss = exit_level(&market, ("stop loss", request.stop_loss), side, !buy, expected)?;
        let cost = cost_of(&market, expected, amount);
        if !reduce_only && cost < market.min_cost {
            return Err(invalid(format!("order value {cost} is below the minimum {}", market.min_cost)));
        }
        let rests = !crosses && request.time_in_force == TimeInForce::Gtc;
        if rests && held.is_none() {
            self.room_for_one_more()?;
        }
        if !crosses && !rests {
            let index = held.unwrap_or_else(|| self.remember(floor, request, market, price, amount, t));
            self.close(index, OrderStatus::Canceled, t);
            return Ok(index);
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
                let value = opening * expected;
                let need = tidy(value / self.leverage_of(&market.symbol) + fee);
                self.require(floor, Wallet::Future, settle, need, t)?;
                let (currency, margin) = (settle.to_owned(), Some((value, fee)));
                lock = Some(Lock { wallet: Wallet::Future, currency, amount: need, margin });
            }
        } else {
            let (currency, need) = match side {
                Side::Buy => (&market.quote, tidy(cost * (1.0 + rate))),
                Side::Sell => (&market.base, amount),
            };
            self.require(floor, Wallet::Spot, currency, need, t)?;
            if !crosses {
                lock = Some(Lock { wallet: Wallet::Spot, currency: currency.clone(), amount: need, margin: None });
            }
        }
        if let Some(Lock { wallet, currency, amount, .. }) = &lock {
            let holding = self.holding(*wallet, currency);
            holding.used = tidy(holding.used + amount);
        }
        let index = held.unwrap_or_else(|| self.remember(floor, request, market, price, amount, t));
        let order = &mut self.orders[index];
        (order.amount, order.remaining, order.updated_us) = (amount, amount, t);
        (order.take_profit, order.stop_loss, order.lock) = (take_profit, stop_loss, lock);
        if crosses {
            self.fill(floor, index, touch, amount, t, LiquidityRole::Taker);
        }
        Ok(index)
    }

    /// Cancels an open order.
    pub fn cancel(&mut self, floor: &mut Floor, id: &str, symbol: &str, now_us: i64) -> Result<(), ApiError> {
        let t = self.catch_up(floor, now_us);
        let open = id.parse().ok().and_then(|id| self.open_order(id));
        let Some(index) = open.filter(|index| self.orders[*index].market.symbol == symbol) else {
            return Err(ApiError::with(ErrorCode::NotFound, format!("order {id} is not open")));
        };
        self.close(index, OrderStatus::Canceled, t);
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
    ) -> Result<Moved, ApiError> {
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
        Ok(Moved { id: reference, amount, ts_us: t })
    }

    /// Chooses the leverage of a contract. Says whether it was another one before.
    pub fn set_leverage(
        &mut self,
        floor: &mut Floor,
        symbol: &str,
        leverage: f64,
        now_us: i64,
    ) -> Result<bool, ApiError> {
        let t = self.catch_up(floor, now_us);
        let market = floor.market(symbol, t)?;
        let Some(max) = market.max_leverage() else {
            return Err(bad(format!("{symbol} is not a contract market")));
        };
        let settle = settle_of(&market)?.unwrap_or_default();
        if leverage.fract() != 0.0 || !(1.0..=max).contains(&leverage) {
            return Err(bad(format!("leverage must be a whole number from 1 to {max}")));
        }
        let before = self.leverage_of(symbol);
        if leverage == before {
            return Ok(false);
        }
        // The position and the resting orders need another margin now.
        let (size, entry) = self.position(symbol);
        let mut extra = size.abs() * entry * (1.0 / leverage - 1.0 / before);
        let mut locks = Vec::new();
        for (index, order) in self.orders.iter().enumerate().filter(|(_, order)| order.market.symbol == symbol) {
            if let Some(Lock { amount, margin: Some((value, fee)), .. }) = &order.lock {
                let need = tidy(value / leverage + fee);
                extra += need - amount;
                locks.push((index, need));
            }
        }
        if tidy(extra) > 0.0 {
            self.require(floor, Wallet::Future, settle, tidy(extra), t)?;
        }
        for (index, need) in locks {
            if let Some(lock) = &mut self.orders[index].lock {
                let change = need - std::mem::replace(&mut lock.amount, need);
                let holding = self.holding(Wallet::Future, settle);
                holding.used = tidy(holding.used + change).max(0.0);
            }
        }
        self.leverage.insert(symbol.to_owned(), leverage);
        Ok(true)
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
        if let Some(Lock { wallet, currency, amount, .. }) = self.orders[index].lock.take() {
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

    pub fn order(&self, exchange: &str, market: Market, id: u64) -> Option<Order> {
        let index = self.orders.binary_search_by_key(&id, |order| order.id).ok()?;
        Some(describe_order(&self.orders[index], exchange, market))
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
    let kind = if order.price.is_some() { "limit" } else { "market" };
    Order {
        instrument: instrument(exchange, market, &order.market.symbol),
        id: order.id.to_string(),
        client_order_id: order.client_order_id.clone(),
        kind: kind.to_owned(),
        side: order.side,
        status: order.status,
        // A market order has no price of its own; what it was filled at says more than nothing.
        price: order.price.or(average),
        trigger_price: order.trigger.as_ref().map(|trigger| trigger.price),
        take_profit_price: order.take_profit,
        stop_loss_price: order.stop_loss,
        average,
        amount: order.amount,
        filled: order.filled,
        remaining: Some(order.remaining),
        cost: Some(order.cost),
        reduce_only: Some(order.reduce_only),
        post_only: Some(order.post_only),
        time_in_force: Some(order.time_in_force.id().to_owned()),
        fee: Some(Fee { currency: order.fee_currency.clone(), cost: order.fee, rate: None }),
        ts_us: order.ts_us,
        ts_precision: TsPrecision::Us,
        updated_ts_us: Some(order.updated_us),
    }
}

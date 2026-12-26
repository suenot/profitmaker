//! The open orders of an account, kept from one question to the next.
//!
//! A page asks for them every two seconds. The private stream of the account
//! tells of the changes, so the exchange is asked for the list only from time
//! to time, and after something that the stream has not told yet.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::AbortHandle;
use tokio::time::{Instant, timeout};
use tradersdk_providers::ExchangeError;
use tradersdk_providers::exchange::{AccountEvent, Capability, Exchange, ExchangeResult, Order, OrderStatus};

use super::PATIENCE;
use super::accounts::is_final;
use super::order_id::is_same;
use crate::market::OrderKey;

/// How long a list of the exchange is believed. Some exchanges send no events
/// of trigger orders, and the library says that a connection was lost only
/// when it is back.
const BELIEVED: Duration = Duration::from_secs(10);
/// A list may be this much behind the changes.
const BEHIND: Duration = Duration::from_secs(2);
/// After a stream that did not open or has ended.
const BETWEEN_TRIES: Duration = Duration::from_secs(30);
/// Events that wait for their turn. The library waits when there are more.
const EVENTS: usize = 256;
/// Orders remembered after their end.
const ENDED: usize = 256;

#[derive(Default)]
pub struct OpenOrders {
    book: Mutex<Book>,
    /// Says that the answer of `list` or `ended` may differ from now on.
    changed: watch::Sender<()>,
}

#[derive(Default)]
struct Book {
    stream: Stream,
    task: Option<AbortHandle>,
    /// By symbol and id: some exchanges count the orders of each symbol by themselves.
    open: HashMap<(String, String), Kept>,
    /// The last ones to end. A list that is behind may still have them.
    ended: VecDeque<Kept>,
    /// What the exchange was asked for and when: one symbol or all.
    lists: Vec<(Option<String>, Instant)>,
    /// Grows when events may be missing.
    gaps: u64,
    own: Vec<OwnChange>,
}

#[derive(Default)]
enum Stream {
    #[default]
    Unopened,
    Opening,
    Live,
    Down(Instant),
    /// The exchange has none, or not for these keys.
    Refused,
}

struct Kept {
    order: Order,
    /// The last event about it.
    told: Option<Instant>,
}

/// A change made here. The stream may not have told of it yet.
struct OwnChange {
    id: String,
    ends: bool,
    at: Instant,
}

impl Drop for OpenOrders {
    /// Closes the stream.
    fn drop(&mut self) {
        if let Some(task) = self.book().task.take() {
            task.abort();
        }
    }
}

impl OpenOrders {
    fn book(&self) -> MutexGuard<'_, Book> {
        self.book.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the stream in the background, unless that is done already.
    pub fn watch(self: &Arc<Self>, exchange: &Arc<dyn Exchange>) {
        let mut book = self.book();
        match book.stream {
            Stream::Unopened => {}
            Stream::Down(since) if since.elapsed() >= BETWEEN_TRIES => {}
            _ => return,
        }
        if !exchange.capabilities().has(Capability::AccountEvents) {
            book.stream = Stream::Refused;
            return;
        }
        book.stream = Stream::Opening;
        book.task = Some(tokio::spawn(follow(Arc::downgrade(self), Arc::clone(exchange))).abort_handle());
    }

    /// Those of one symbol or all: from memory while it can be believed, or else from the exchange.
    pub async fn list(&self, exchange: &dyn Exchange, symbol: Option<&str>) -> ExchangeResult<Vec<Order>> {
        let symbol = unified(exchange, symbol).await?;
        let kept = self.book().current(symbol.as_deref());
        match kept {
            Some(kept) => Ok(kept),
            None => self.asked(exchange, symbol.as_deref()).await,
        }
    }

    /// The same, but always from the exchange.
    pub async fn read(&self, exchange: &dyn Exchange, symbol: Option<&str>) -> ExchangeResult<Vec<Order>> {
        let symbol = unified(exchange, symbol).await?;
        self.asked(exchange, symbol.as_deref()).await
    }

    async fn asked(&self, exchange: &dyn Exchange, symbol: Option<&str>) -> ExchangeResult<Vec<Order>> {
        let (gaps, at) = (self.book().gaps, Instant::now());
        let listed = exchange.open_orders(symbol).await?;
        Ok(self.book().settled(symbol, listed, gaps, at))
    }

    /// An order was placed here. The list is asked for again unless the stream has told of it.
    pub fn placed(&self, id: &str) {
        self.book().changes(id, false);
        self.changed.send_replace(());
    }

    /// An order was cancelled here.
    pub fn cancelled(&self, id: &str) {
        self.book().changes(id, true);
        self.changed.send_replace(());
    }

    /// How these orders ended, as far as the stream has told.
    pub fn ended<'a>(&self, gone: impl Iterator<Item = &'a OrderKey>) -> Vec<Order> {
        let book = self.book();
        let told = |(symbol, id): &OrderKey| {
            let is_it = |kept: &&Kept| kept.order.order_id == *id && kept.order.symbol == *symbol;
            book.ended.iter().find(is_it).map(|kept| kept.order.clone())
        };
        gone.filter_map(told).collect()
    }

    /// Hears of everything that happens to the orders from now on.
    pub fn changes(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    /// The exchange tells nothing of the orders by itself.
    pub fn is_refused(&self) -> bool {
        matches!(self.book().stream, Stream::Refused)
    }

    pub fn is_live(&self) -> bool {
        matches!(self.book().stream, Stream::Live)
    }

    /// Waits until the stream has told of an order with this id of its sender.
    pub async fn told(&self, client_id: &str, since: Instant) -> Order {
        let mut changes = self.changes();
        loop {
            let found = self.book().of_client(client_id, since);
            if let Some(order) = found {
                return order;
            }
            // The sender lives as long as this.
            let _ = changes.changed().await;
        }
    }

    fn start(&self) {
        self.book().start();
        self.changed.send_replace(());
    }

    fn stop(&self, name: &str, error: Option<&ExchangeError>) {
        self.book().stop(name, error);
        self.changed.send_replace(());
    }

    fn hears(&self, name: &str, event: AccountEvent) {
        {
            let mut book = self.book();
            match event {
                AccountEvent::Order(order) => book.hears(order),
                AccountEvent::Reconnected => book.forget(),
                AccountEvent::Unreadable(error) => {
                    tracing::warn!("{name}: an event of an account cannot be read: {error}");
                    book.forget();
                }
                AccountEvent::Closed(error) => book.stop(name, Some(&error)),
                _ => return,
            }
        }
        self.changed.send_replace(());
    }
}

async fn follow(orders: Weak<OpenOrders>, exchange: Arc<dyn Exchange>) {
    let name = exchange.name();
    let opened = timeout(PATIENCE, exchange.account_events(EVENTS)).await;
    let Some(kept) = orders.upgrade() else { return };
    let mut events = match opened {
        Ok(Ok(events)) => events,
        Ok(Err(error)) => return kept.stop(name, Some(&error)),
        Err(_) => return kept.stop(name, None),
    };
    kept.start();
    drop(kept);
    while let Some(event) = events.recv().await {
        let Some(kept) = orders.upgrade() else { return };
        kept.hears(name, event);
    }
    if let Some(kept) = orders.upgrade()
        && kept.is_live()
    {
        kept.stop(name, None);
    }
}

/// The caller may name a symbol as the exchange does.
async fn unified(exchange: &dyn Exchange, symbol: Option<&str>) -> ExchangeResult<Option<String>> {
    match symbol {
        Some(symbol) => Ok(Some(exchange.instrument(symbol).await?.symbol.clone())),
        None => Ok(None),
    }
}

impl Book {
    fn hears(&mut self, order: Order) {
        if order.status == OrderStatus::Unknown {
            // It may be open or not: only the exchange can say.
            return self.forget();
        }
        if self.has_ended(&order) {
            return;
        }
        let key = (order.symbol.clone(), order.order_id.clone());
        let order = match self.open.remove(&key) {
            Some(kept) => merged(kept.order, order),
            None => order,
        };
        let ended = order.status.is_final();
        let kept = Kept { order, told: Some(Instant::now()) };
        if !ended {
            self.open.insert(key, kept);
            return;
        }
        self.ended.push_back(kept);
        if self.ended.len() > ENDED {
            self.ended.pop_front();
        }
        // A trigger order may have fired or gone with it, and not every exchange tells of those.
        if self.open.values().any(|kept| kept.order.trigger_price.is_some()) {
            self.forget();
        }
    }

    fn has_ended(&self, order: &Order) -> bool {
        let is_it = |one: &Order| one.order_id == order.order_id && one.symbol == order.symbol;
        self.ended.iter().any(|kept| is_it(&kept.order))
    }

    /// Events may be missing: no list is believed until the exchange gives a new one.
    fn forget(&mut self) {
        self.gaps += 1;
        self.lists.clear();
    }

    /// A list that was asked for before this may lack what changed since.
    fn start(&mut self) {
        self.stream = Stream::Live;
        self.forget();
    }

    fn stop(&mut self, name: &str, error: Option<&ExchangeError>) {
        let refused = error.is_some_and(|error| is_final(error.kind()));
        match error {
            Some(error) if refused => tracing::info!("{name}: open orders are asked for over HTTP: {error}"),
            Some(error) => tracing::warn!("{name}: the private stream ended: {error}"),
            None => tracing::warn!("{name}: the private stream did not open or ended"),
        }
        self.stream = if refused { Stream::Refused } else { Stream::Down(Instant::now()) };
        self.forget();
        self.open.clear();
    }

    fn current(&self, symbol: Option<&str>) -> Option<Vec<Order>> {
        let covers = |of: &Option<String>| of.is_none() || of.as_deref() == symbol;
        let asked = self.lists.iter().filter(|(of, _)| covers(of)).map(|(_, asked)| *asked).max()?;
        let shown = |own: &OwnChange| own.at + BEHIND <= asked || self.is_told(own);
        let believed = asked.elapsed() < BELIEVED && self.own.iter().all(shown);
        believed.then(|| self.of(symbol))
    }

    fn of(&self, symbol: Option<&str>) -> Vec<Order> {
        let orders = self.open.values().map(|kept| &kept.order);
        orders.filter(|order| symbol.is_none_or(|symbol| order.symbol == symbol)).cloned().collect()
    }

    /// A list of the exchange, with what the stream has told since it was asked for.
    fn settled(&mut self, symbol: Option<&str>, listed: Vec<Order>, gaps: u64, at: Instant) -> Vec<Order> {
        if !matches!(self.stream, Stream::Live) || self.gaps != gaps {
            return listed;
        }
        let asked_for = |(of, _): &(String, String), _: &mut Kept| symbol.is_none_or(|symbol| of == symbol);
        let mut before: HashMap<_, _> = self.open.extract_if(asked_for).collect();
        for order in listed {
            if self.has_ended(&order) {
                continue;
            }
            let key = (order.symbol.clone(), order.order_id.clone());
            let kept = match before.remove(&key) {
                Some(kept) => Kept { order: merged(kept.order, order), told: kept.told },
                None => Kept { order, told: None },
            };
            self.open.insert(key, kept);
        }
        before.retain(|_, kept| kept.told.is_some_and(|told| told + BEHIND > at));
        self.open.extend(before);
        self.lists.retain(|(of, asked)| of.as_deref() != symbol && asked.elapsed() < BELIEVED);
        self.lists.push((symbol.map(str::to_owned), at));
        self.of(symbol)
    }

    fn changes(&mut self, id: &str, ends: bool) {
        // Every list that is still believed shows the older ones.
        self.own.retain(|own| own.at.elapsed() < BELIEVED + BEHIND);
        self.own.push(OwnChange { id: id.to_owned(), ends, at: Instant::now() });
    }

    fn is_told(&self, own: &OwnChange) -> bool {
        let is_open = self.open.keys().any(|(_, id)| *id == own.id);
        if own.ends { !is_open } else { is_open || self.ended.iter().any(|kept| kept.order.order_id == own.id) }
    }

    fn of_client(&self, client_id: &str, since: Instant) -> Option<Order> {
        let is_it = |kept: &&Kept| {
            let named = kept.order.client_order_id.as_deref().is_some_and(|id| is_same(id, client_id));
            named && kept.told.is_some_and(|told| told >= since)
        };
        self.open.values().chain(&self.ended).find(is_it).map(|kept| kept.order.clone())
    }
}

/// What two reports say about one order. An event may leave out what has not
/// changed, and the one that came last is not always the newer one.
fn merged(known: Order, told: Order) -> Order {
    let earlier = matches!((told.updated_us, known.updated_us), (Some(told), Some(known)) if told < known);
    let behind = told.filled < known.filled || (told.filled == known.filled && earlier);
    let (old, new) = if behind && !told.status.is_final() { (told, known) } else { (known, told) };
    Order {
        client_order_id: new.client_order_id.filter(|id| !id.is_empty()).or(old.client_order_id),
        order_type: new.order_type.or(old.order_type),
        price: new.price.or(old.price),
        trigger_price: new.trigger_price.or(old.trigger_price),
        quantity: new.quantity.or(old.quantity),
        quote_quantity: new.quote_quantity.or(old.quote_quantity),
        filled: new.filled.max(old.filled),
        avg_price: new.avg_price.or(old.avg_price),
        fee: new.fee.or(old.fee),
        time_in_force: new.time_in_force.or(old.time_in_force),
        reduce_only: new.reduce_only || old.reduce_only,
        created_us: new.created_us.or(old.created_us),
        updated_us: new.updated_us.or(old.updated_us),
        ..new
    }
}

#[cfg(test)]
mod tests {
    use rust_decimal::Decimal;
    use tradersdk_providers::exchange::OrderSide;

    use super::*;

    fn order(id: &str, status: OrderStatus, filled: i64) -> Order {
        let mut order = Order::new(id, "BTC/USDT", OrderSide::Buy, status, "as the exchange says");
        order.filled = Decimal::from(filled);
        order
    }

    fn live() -> Book {
        Book { stream: Stream::Live, ..Book::default() }
    }

    fn read(book: &mut Book, listed: Vec<Order>) -> Vec<Order> {
        book.settled(None, listed, book.gaps, Instant::now())
    }

    fn ids(orders: Vec<Order>) -> Vec<String> {
        let mut ids: Vec<_> = orders.into_iter().map(|order| order.order_id).collect();
        ids.sort_unstable();
        ids
    }

    #[test]
    fn an_event_changes_only_what_it_names() {
        let mut known = order("1", OrderStatus::New, 0);
        known.price = Some(Decimal::from(50_000));
        known.quantity = Some(Decimal::from(3));
        known.client_order_id = Some("mine".to_owned());
        (known.reduce_only, known.created_us, known.updated_us) = (true, Some(1), Some(5));
        let told = order("1", OrderStatus::PartiallyFilled, 2);
        let both = merged(known.clone(), told);
        assert_eq!((both.status, both.filled), (OrderStatus::PartiallyFilled, Decimal::from(2)));
        assert_eq!((both.price, both.quantity, both.created_us), (known.price, known.quantity, Some(1)));
        assert_eq!((both.client_order_id.as_deref(), both.reduce_only), (Some("mine"), true));

        // One that is late does not take a fill back.
        let mut late = order("1", OrderStatus::New, 0);
        late.updated_us = Some(4);
        assert_eq!(merged(both.clone(), late.clone()).filled, Decimal::from(2));
        assert_eq!(merged(both.clone(), late.clone()).status, OrderStatus::PartiallyFilled);
        late.price = Some(Decimal::from(1));
        assert_eq!(merged(known.clone(), late).price, known.price);
        // The end counts whatever else it says.
        let ended = merged(both, order("1", OrderStatus::Cancelled, 0));
        assert_eq!((ended.status, ended.filled), (OrderStatus::Cancelled, Decimal::from(2)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_list_does_not_undo_what_the_stream_has_told() {
        let mut book = live();
        let at = Instant::now();
        book.hears(order("gone", OrderStatus::Cancelled, 0));
        book.hears(order("filling", OrderStatus::PartiallyFilled, 2));
        book.hears(order("new", OrderStatus::New, 0));
        let listed = || {
            vec![
                order("gone", OrderStatus::New, 0),
                order("filling", OrderStatus::New, 0),
                order("old", OrderStatus::New, 0),
            ]
        };
        let orders = book.settled(None, listed(), 0, at);
        let filled = orders.iter().find(|one| one.order_id == "filling").unwrap().filled;
        assert_eq!((ids(orders), filled), (["filling", "new", "old"].map(str::to_owned).to_vec(), Decimal::from(2)));
        // An event from before the end changes nothing either.
        book.hears(order("gone", OrderStatus::New, 0));
        // Later a list that lacks an order is right: its end was missed.
        tokio::time::advance(BEHIND).await;
        assert_eq!(ids(book.settled(None, vec![order("old", OrderStatus::New, 0)], 0, Instant::now())), ["old"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_list_is_believed_for_a_while_and_for_its_symbol() {
        let mut book = live();
        let eth = || {
            let mut one = order("2", OrderStatus::New, 0);
            one.symbol = "ETH/USDT".to_owned();
            one
        };
        assert!(book.current(None).is_none());
        book.settled(Some("ETH/USDT"), vec![eth()], 0, Instant::now());
        assert!(book.current(None).is_none() && book.current(Some("BTC/USDT")).is_none());
        assert_eq!(ids(book.current(Some("ETH/USDT")).unwrap()), ["2"]);
        // The same id is another order at another symbol.
        book.settled(None, vec![eth(), order("2", OrderStatus::New, 0)], 0, Instant::now());
        assert_eq!(book.current(Some("BTC/USDT")).unwrap().len(), 1);
        assert_eq!(book.current(None).unwrap().len(), 2);
        tokio::time::advance(BELIEVED).await;
        assert!(book.current(None).is_none() && book.current(Some("ETH/USDT")).is_none());
        // A list that was asked for before the stream opened is an answer, but it is not kept.
        book.start();
        assert_eq!(book.settled(None, vec![eth()], 0, Instant::now()).len(), 1);
        assert!(book.current(None).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn an_unknown_status_and_an_own_change_ask_the_exchange_again() {
        let mut book = live();
        read(&mut book, vec![order("1", OrderStatus::New, 0)]);
        book.hears(order("1", OrderStatus::Unknown, 0));
        assert!(book.current(None).is_none());

        read(&mut book, vec![order("1", OrderStatus::New, 0)]);
        book.changes("1", false);
        assert_eq!(book.current(None).unwrap().len(), 1);
        book.changes("1", true);
        assert!(book.current(None).is_none());
        book.hears(order("1", OrderStatus::Cancelled, 0));
        assert!(book.current(None).unwrap().is_empty());

        // Without an event a list settles it, but not one that may be behind.
        book.changes("silent", false);
        read(&mut book, Vec::new());
        assert!(book.current(None).is_none());
        tokio::time::advance(BEHIND).await;
        read(&mut book, Vec::new());
        assert!(book.current(None).unwrap().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_end_of_an_order_may_change_the_trigger_orders() {
        let mut book = live();
        let mut trigger = order("stop", OrderStatus::New, 0);
        trigger.trigger_price = Some(Decimal::from(40_000));
        read(&mut book, vec![order("1", OrderStatus::New, 0), order("2", OrderStatus::New, 0), trigger]);
        book.hears(order("1", OrderStatus::PartiallyFilled, 1));
        assert_eq!(book.current(None).unwrap().len(), 3);
        book.hears(order("1", OrderStatus::Filled, 2));
        assert!(book.current(None).is_none());
        assert_eq!(ids(read(&mut book, vec![order("2", OrderStatus::New, 0)])), ["2"]);
        book.hears(order("2", OrderStatus::Filled, 2));
        assert!(book.current(None).unwrap().is_empty());
    }
}

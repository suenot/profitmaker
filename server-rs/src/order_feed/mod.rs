//! The orders of an account, live, for one connection.
//!
//! The provider says when to look and what became of the orders that are gone;
//! this sends the client what is new since the last time. Each follower reads
//! for itself: the orders belong to one person, and the provider remembers
//! them for all who ask.

use std::collections::HashMap;
use std::future::pending;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures_util::FutureExt;
use tokio::sync::watch;
use tokio::time::{Instant, sleep, timeout};

use crate::app::App;
use crate::commands::open_account;
use crate::contract::{
    ApiError, DataType, ErrorCode, Order, Orders, OrdersChannel, ServerMessage, Status, StreamMode, StreamState,
};
use crate::market::{Answer, HistoryQuery, OpenAccount, OrderKey, OrderSignal, OrdersNow, Pick};
use crate::stream::{Outbox, Task};

/// A session ends, and the keys of an account are replaced or taken away.
const ACCESS_EVERY: Duration = Duration::from_secs(30);
const RETRY_BASE_MS: u64 = 2_000;
const RETRY_MAX_MS: u64 = 30_000;

/// One topic of one connection. It stops when it is dropped.
pub struct OrderFeed {
    ended: Arc<AtomicBool>,
    _task: Task,
}

impl OrderFeed {
    /// `request` is the id of the message that asked for it; `token` always holds the newest one of the person.
    pub fn start(
        app: Arc<App>,
        out: Outbox,
        token: watch::Receiver<String>,
        request: String,
        channel: OrdersChannel,
    ) -> Self {
        let ended = Arc::new(AtomicBool::new(false));
        let over = Arc::clone(&ended);
        let mut follower = Follower {
            app,
            out,
            token,
            topic: channel.topic(),
            channel,
            request: Some(request),
            access: None,
            sent: Sent::default(),
            provider: None,
            failures: 0,
        };
        let task = tokio::spawn(async move {
            let error = follower.run().await;
            // First this: the client may ask again as soon as it has read the message.
            over.store(true, Ordering::Release);
            let (id, topic) = (follower.request.as_deref(), Some(follower.topic.as_str()));
            follower.out.send(&ServerMessage::Error { id, topic, error: &error, fatal: true });
        });
        Self { ended, _task: Task(task) }
    }

    /// It has told the client why.
    pub fn has_ended(&self) -> bool {
        self.ended.load(Ordering::Acquire)
    }
}

struct Follower {
    app: Arc<App>,
    out: Outbox,
    token: watch::Receiver<String>,
    channel: OrdersChannel,
    topic: String,
    /// `None`: the client knows that it follows the topic.
    request: Option<String>,
    /// The open account and when the right to read it was checked.
    access: Option<(Arc<OpenAccount>, Instant)>,
    sent: Sent,
    provider: Option<String>,
    /// In a row.
    failures: u32,
}

impl Follower {
    /// Follows the orders until that is no longer possible; gives the reason.
    async fn run(&mut self) -> ApiError {
        loop {
            match self.look().await {
                Ok(mut signal) => {
                    let heard = async {
                        if signal.changed.changed().await.is_err() {
                            // Whoever told of the changes is gone: only the clock counts.
                            pending::<()>().await;
                        }
                    };
                    let _ = timeout(signal.look_every, heard).await;
                }
                Err(error) if is_temporary(&error) => {
                    let wait_ms = self.put_off(error);
                    sleep(Duration::from_millis(wait_ms)).await;
                }
                Err(error) => return error,
            }
        }
    }

    /// Reads the orders and tells the client what is new.
    async fn look(&mut self) -> Answer<OrderSignal> {
        let account = &*self.account().await?;
        let (market, known) = (self.channel.market, &self.sent.orders);
        let registry = self.app.registry.now();
        if let Some(trader) = registry.trader(&account.exchange, market) {
            trader.ready(account, market);
        }
        let query = &HistoryQuery { market, symbol: self.channel.symbol.clone(), since_us: None, limit: None };
        let exchange = &account.exchange;
        let pick = Pick { exchange, market, data: Some(DataType::Orders), pinned: None, live: false };
        let asking = registry.call(pick, |provider| {
            async move {
                let Some(reader) = provider.accounts() else {
                    return Err(ApiError::with(ErrorCode::NotSupported, "the provider reads no exchange accounts"));
                };
                // Taken first: what changes while the orders are read is looked at next.
                let signal = reader.order_signal(account, market)?;
                Ok((signal, reader.orders_now(account, query, known).await?))
            }
            .boxed()
        });
        let answered = asking.await;
        if answered.as_ref().is_err_and(|error| error.code == ErrorCode::ExchangeAccessDenied) {
            self.app.keys.forget(&account.id);
        }
        let ((signal, orders), by) = answered?;
        let (by, account_id) = (by.to_owned(), account.id.clone());
        self.tell(by, account_id, orders);
        Ok(signal)
    }

    /// Opens the account, or uses it as it was opened a moment ago.
    async fn account(&mut self) -> Answer<Arc<OpenAccount>> {
        if let Some((account, checked)) = &self.access
            && checked.elapsed() < ACCESS_EVERY
        {
            return Ok(Arc::clone(account));
        }
        self.access = None;
        let token = self.token.borrow().clone();
        let caller = self.app.authenticate(&token).await;
        let caller = caller.ok_or_else(|| ApiError::with(ErrorCode::Unauthorized, "invalid token"))?;
        let OrdersChannel { account_id, exchange, .. } = &self.channel;
        let account = Arc::new(open_account(&self.app, &caller, account_id, exchange).await?);
        self.access = Some((Arc::clone(&account), Instant::now()));
        Ok(account)
    }

    fn tell(&mut self, provider: String, account_id: String, now: OrdersNow) {
        let topic = self.topic.as_str();
        if let Some(id) = &self.request.take() {
            let (provider, transport) = (provider.as_str(), StreamMode::Push);
            self.out.send(&ServerMessage::Subscribed { id, topic, provider, transport, interval_ms: None });
        } else if self.failures > 0 || self.provider.as_ref() != Some(&provider) {
            let provider = Some(provider.clone());
            let status = &Status { state: StreamState::Live, provider, retry_in_ms: None, error: None };
            self.out.send(&ServerMessage::Status { topic, status });
        }
        (self.failures, self.provider) = (0, Some(provider));
        if let Some((snapshot, orders)) = self.sent.news(now) {
            self.out.send(&ServerMessage::Orders { topic, snapshot, data: &Orders { account_id, orders } });
        }
    }

    /// Says that the orders may be behind; gives the time until the next try.
    fn put_off(&mut self, error: ApiError) -> u64 {
        let usual = RETRY_BASE_MS.saturating_mul(1 << self.failures.min(16)).min(RETRY_MAX_MS);
        let wait_ms = error.retry_after_ms.unwrap_or(usual);
        self.failures += 1;
        // The next try is with the keys as they are then.
        self.access = None;
        let status =
            &Status { state: StreamState::Retrying, provider: None, retry_in_ms: Some(wait_ms), error: Some(error) };
        self.out.send(&ServerMessage::Status { topic: &self.topic, status });
        wait_ms
    }
}

/// The same question may be answered later.
fn is_temporary(error: &ApiError) -> bool {
    error.code.retryable() && error.code != ErrorCode::NoProvider
}

/// The open orders as the client knows them.
#[derive(Default)]
struct Sent {
    orders: HashMap<OrderKey, Order>,
    /// The client has had the whole list.
    whole: bool,
}

impl Sent {
    /// `true` with every open order, `false` with those that changed or ended; `None`: nothing is new.
    fn news(&mut self, now: OrdersNow) -> Option<(bool, Vec<Order>)> {
        let mut gone = std::mem::take(&mut self.orders);
        let (mut open, mut changed) = (Vec::new(), Vec::new());
        for order in now.open {
            let key = key_of(&order);
            let known = gone.remove(&key);
            let order = match &known {
                Some(known) => dated_as(known, order),
                None => order,
            };
            if known.as_ref() != Some(&order) {
                changed.push(order.clone());
            }
            self.orders.insert(key, order.clone());
            open.push(order);
        }
        for order in now.ended {
            if let Some(known) = gone.remove(&key_of(&order)) {
                changed.push(dated_as(&known, order));
            }
        }
        // Nobody knows how those ended that are left: the client sees only that they are not there.
        if !std::mem::replace(&mut self.whole, true) || !gone.is_empty() {
            return Some((true, open));
        }
        (!changed.is_empty()).then_some((false, changed))
    }
}

fn key_of(order: &Order) -> OrderKey {
    (order.instrument.symbol.clone(), order.id.clone())
}

/// When an exchange does not say when an order was made, it has the time of each reading.
fn dated_as(known: &Order, order: Order) -> Order {
    Order { ts_us: known.ts_us, ts_precision: known.ts_precision, ..order }
}

#[cfg(test)]
mod tests;

//! Orders that wait on the server until the price comes to their level.
//!
//! One task follows the price of each instrument that somebody waits for. The table is the truth: an order is claimed
//! there before it is sent, so it is sent at most once.

mod rules;
mod settle;

use std::collections::{HashMap, HashSet};
use std::future::pending;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::Transaction;
use serde_json::json;
use serde_json::value::to_raw_value;
use tokio::sync::{Notify, watch};
use tokio::time::{Instant, sleep, sleep_until};

use self::rules::{Verdict, apply_step, judge, next_step};
pub use self::rules::{closes_when, level_at_distance};
use crate::app::App;
use crate::commands::place;
use crate::contract::{
    AccessLevel, Action, ApiError, Channel, ChannelKind, ConditionalOrder, ConditionalStatus, Domain, ErrorCode,
    Instrument, StreamKind, TsUs,
};
use crate::db::Done;
use crate::db::conditional::{self as table, Stored};
use crate::keys::{Hold, Owner, Proof, SsoSignIn};
use crate::market::OpenAccount;
use crate::stream::{Change, Event, Watch};
use crate::time::now_us;

/// Nothing is placed by an older price.
const PRICE_LASTS: Duration = Duration::from_secs(60);
/// The best price of a trailing stop is saved at most this often.
const SAVE_EVERY: Duration = Duration::from_secs(5);
/// The database failed: again after this.
const SAVE_AGAIN: Duration = Duration::from_secs(5);
/// Nobody gives the price: again after this.
const ASK_AGAIN: Duration = Duration::from_secs(30);
const LONGEST_MESSAGE: usize = 300;

const NO_SIGN_IN: &str = "When the price was reached, the server had no valid sign-in of yours, so no order was sent. \
                          Set it again if you still want it.";

/// The orders that wait, by what they wait for.
#[derive(Default)]
pub struct Conditional {
    topics: Mutex<HashMap<Instrument, Topic>>,
    /// Has a receiver for every order that is on its way to its exchange.
    placing: watch::Sender<()>,
}

struct Topic {
    rows: HashMap<String, Row>,
    last: Option<(f64, Instant)>,
    /// The task of the topic looks again.
    changed: Arc<Notify>,
}

struct Row {
    stored: Stored,
    /// Keeps the sign-in of its person.
    _hold: Option<Hold>,
    saved_at: Instant,
    save_at: Option<Instant>,
}

/// What there is to do for a topic now.
#[derive(Default)]
struct Look {
    due: Vec<Row>,
    save: Vec<ConditionalOrder>,
    wake_at: Option<Instant>,
    /// Nobody waits any more. The topic is gone, and its task with it.
    over: bool,
}

impl Topic {
    fn look(&mut self, now: Instant, now_us: TsUs) -> Look {
        let price = self.last.filter(|(_, at)| now.duration_since(*at) <= PRICE_LASTS).map(|(price, _)| price);
        let mut look = Look::default();
        let due = self.rows.extract_if(|_, row| {
            let order = &mut row.stored.order;
            if apply_step(order, now_us) {
                row.save_at = Some(now);
            }
            match price.map_or(Verdict::Waits, |price| judge(order, price)) {
                Verdict::Due => return true,
                Verdict::Best(best) => {
                    order.peak_price = Some(best);
                    row.save_at.get_or_insert(now.max(row.saved_at + SAVE_EVERY));
                }
                Verdict::Waits => {}
            }
            if row.save_at.is_some_and(|at| at <= now) {
                (row.save_at, row.saved_at) = (None, now);
                look.save.push(order.clone());
            }
            let step_at = next_step(order, now_us).map(|at| now + Duration::from_micros((at - now_us).unsigned_abs()));
            look.wake_at = [look.wake_at, row.save_at, step_at].into_iter().flatten().min();
            false
        });
        look.due = due.map(|(_, row)| row).collect();
        look.over = self.rows.is_empty();
        look
    }
}

impl Conditional {
    fn topics(&self) -> MutexGuard<'_, HashMap<Instrument, Topic>> {
        self.topics.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn look(&self, at: &Instrument) -> Look {
        let mut topics = self.topics();
        let Some(topic) = topics.get_mut(at) else { return Look { over: true, ..Look::default() } };
        let look = topic.look(Instant::now(), now_us());
        if look.over {
            topics.remove(at);
        }
        look
    }

    fn price(&self, at: &Instrument, price: f64) {
        if let Some(topic) = self.topics().get_mut(at) {
            topic.last = Some((price, Instant::now()));
        }
    }

    /// The order does not wait any more.
    pub fn remove(&self, order: &ConditionalOrder) {
        if let Some(topic) = self.topics().get_mut(&order.at)
            && topic.rows.remove(&order.id).is_some()
        {
            topic.changed.notify_one();
        }
    }

    fn save_later(&self, order: &ConditionalOrder) {
        if let Some(topic) = self.topics().get_mut(&order.at)
            && let Some(row) = topic.rows.get_mut(&order.id)
        {
            row.save_at = Some(Instant::now() + SAVE_AGAIN);
            topic.changed.notify_one();
        }
    }

    /// Resolves when no order is on its way to an exchange.
    pub async fn all_placed(&self) {
        self.placing.closed().await;
    }
}

/// Goes on with the orders that waited when the server stopped.
pub async fn start(app: &Arc<App>) -> Result<(), String> {
    let read = |status| app.db.run(move |db| table::in_state(db, status));
    let unread = |_| "the conditional orders cannot be read".to_owned();
    let waiting = read(ConditionalStatus::Active).await.map_err(unread)?;
    let unfinished = read(ConditionalStatus::Triggered).await.map_err(unread)?;
    tracing::info!("conditional orders: {} wait, {} were on their way", waiting.len(), unfinished.len());
    for stored in unfinished {
        tokio::spawn(settle::settle(Arc::clone(app), stored));
    }
    for stored in waiting {
        add(app, stored);
    }
    Ok(())
}

/// Watches the price for an order of the table.
pub fn add(app: &Arc<App>, stored: Stored) {
    let (id, at) = (stored.order.id.clone(), stored.order.at.clone());
    let row = Row { _hold: hold(app, &stored), stored, saved_at: Instant::now(), save_at: None };
    let mut topics = app.conditional.topics();
    if let Some(topic) = topics.get_mut(&at) {
        topic.rows.insert(id, row);
        topic.changed.notify_one();
        return;
    }
    let changed = Arc::new(Notify::new());
    let topic = Topic { rows: HashMap::from([(id, row)]), last: None, changed: Arc::clone(&changed) };
    topics.insert(at.clone(), topic);
    tokio::spawn(follow(Arc::clone(app), at, changed));
}

fn hold(app: &App, stored: &Stored) -> Option<Hold> {
    Owner::sso_id(&stored.owner).map(|user_id| app.keys.held.hold(user_id))
}

/// Follows the price of an instrument for as long as orders wait for it.
async fn follow(app: Arc<App>, at: Instrument, changed: Arc<Notify>) {
    let mut stopping = app.stopping();
    let mut prices: Option<Watch> = None;
    let mut ask_at = Instant::now();
    while !*stopping.borrow() {
        if prices.is_none() && ask_at <= Instant::now() {
            let kind = ChannelKind::Stream(StreamKind::Ticker);
            match app.hub.watch(Channel { at: at.clone(), kind, provider: None }) {
                Ok(watch) => prices = Some(watch),
                Err(error) => {
                    no_prices(&at, &error);
                    ask_at = Instant::now() + ASK_AGAIN;
                }
            }
        }
        let look = app.conditional.look(&at);
        for row in look.due {
            tokio::spawn(fire(Arc::clone(&app), row, app.conditional.placing.subscribe()));
        }
        for order in look.save {
            save(&app, order).await;
        }
        if look.over {
            return;
        }
        let wake_at = [look.wake_at, prices.is_none().then_some(ask_at)].into_iter().flatten().min();
        tokio::select! {
            biased;
            _ = stopping.wait_for(|stop| *stop) => return,
            event = next(&mut prices) => match event {
                Some(Event::Price(price)) => app.conditional.price(&at, price),
                Some(Event::Failed(error)) => {
                    no_prices(&at, &error);
                    (prices, ask_at) = (None, Instant::now() + ASK_AGAIN);
                }
                Some(_) => {}
                None => (prices, ask_at) = (None, Instant::now() + ASK_AGAIN),
            },
            () = changed.notified() => {}
            () = sleep_until(wake_at.unwrap_or_else(Instant::now)), if wake_at.is_some() => {}
        }
    }
}

async fn next(prices: &mut Option<Watch>) -> Option<Event> {
    match prices {
        Some(watch) => watch.events.recv().await,
        None => pending().await,
    }
}

fn no_prices(at: &Instrument, error: &ApiError) {
    let Instrument { exchange, market, symbol } = at;
    tracing::warn!("conditional orders: no prices for {exchange} {market:?} {symbol}: {}", error.message);
}

async fn save(app: &Arc<App>, order: ConditionalOrder) {
    let level = order.clone();
    match change(app, None, Action::Updated, move |db| Ok(table::save_level(db, &level)?)).await {
        Ok(saved) if saved.is_empty() => app.conditional.remove(&order),
        Ok(_) => {}
        Err(_) => app.conditional.save_later(&order),
    }
}

/// Sends an order whose price was reached. `placing` keeps the server from stopping meanwhile.
async fn fire(app: Arc<App>, row: Row, placing: watch::Receiver<()>) {
    let id = row.stored.order.id.clone();
    let claimed = change(&app, None, Action::Updated, move |db| Ok(table::claim(db, &id)?)).await;
    if let Some(stored) = claimed.ok().and_then(|mut claimed| claimed.pop()) {
        let sent = send(&app, &stored).await;
        return finish(&app, &stored.order.id, sent.map_err(|error| error.message)).await;
    }
    // Nothing was sent. The order may still wait: the database failed, or another of its group is on its way.
    drop(placing);
    sleep(SAVE_AGAIN).await;
    let (user, id) = (row.stored.user.clone(), row.stored.order.id.clone());
    let found = app.db.run(move |db| table::find(db, &user, &id)).await;
    let waits = |found: Option<Stored>| found.is_some_and(|stored| stored.order.status == ConditionalStatus::Active);
    if found.map_or(true, waits) {
        add(&app, row.stored);
    }
}

async fn send(app: &App, stored: &Stored) -> Result<String, ApiError> {
    let order = &stored.order;
    for owner in owners(app, stored) {
        let input = json!({
            "account_id": order.account_id,
            "exchange": order.at.exchange,
            "market": order.at.market,
            "symbol": order.at.symbol,
            "side": order.side,
            "type": order.order_type,
            "amount": order.amount,
            "price": order.limit_price,
            "reduce_only": order.reduce_only,
            "leverage": order.leverage,
            "client_order_id": client_order_id(&order.id),
        });
        let input = serde_json::from_value(input).map_err(|error| {
            tracing::error!("conditional order {}: {error}", order.id);
            ApiError::new(ErrorCode::Internal)
        })?;
        match place(app, &owner, input).await {
            // The keys were not opened, so nothing was sent: the next proof may do.
            Err(error) if error.code == ErrorCode::Unauthorized => {}
            sent => return sent.map(|(order, _)| order.id),
        }
    }
    Err(ApiError::with(ErrorCode::Unauthorized, NO_SIGN_IN))
}

/// The person of an order, with each proof of who they are that the server has now.
fn owners(app: &App, stored: &Stored) -> Vec<Owner> {
    let id = &stored.user;
    let Some(user_id) = Owner::sso_id(&stored.owner) else { return vec![Owner { id: id.clone(), sso: None }] };
    let proofs = if app.keys.needs_sign_in(&stored.order.account_id) {
        let token = app.keys.held.token(user_id).map(Proof::Token);
        let permit = stored.permit.as_ref().filter(|permit| permit.until_us > now_us());
        [token, permit.map(|permit| Proof::Permit(permit.id.clone()))].into_iter().flatten().map(Some).collect()
    } else {
        vec![None]
    };
    let sign_in = |proof| SsoSignIn { user_id: user_id.to_owned(), proof, manages_modules: false };
    proofs.into_iter().map(|proof| Owner { id: id.clone(), sso: Some(sign_in(proof)) }).collect()
}

/// The exchange knows the order by this name, so it can be found there when an answer is lost.
fn client_order_id(id: &str) -> String {
    let mut name = format!("pm{}", id.replace('-', ""));
    name.truncate(30);
    name
}

/// Saves what became of an order that was sent: its id on the exchange, or why there is none.
async fn finish(app: &Arc<App>, id: &str, sent: Result<String, String>) {
    let sent = sent.map_err(|message| message.chars().take(LONGEST_MESSAGE).collect::<String>());
    match &sent {
        Ok(order_id) => tracing::info!("conditional order {id} was placed as {order_id}"),
        Err(message) => tracing::warn!("conditional order {id} was not placed: {message}"),
    }
    for pause in [1, 2, 4, 8] {
        let (id, sent) = (id.to_owned(), sent.clone());
        let work = move |db: &Transaction<'_>| match sent {
            Ok(order_id) => Ok(table::placed(db, &id, &order_id)?),
            Err(message) => Ok(table::failed(db, &id, &message)?),
        };
        if let Ok(changed) = change(app, None, Action::Updated, work).await {
            for stored in &changed {
                app.conditional.remove(&stored.order);
                end_permit(app, stored).await;
            }
            return;
        }
        sleep(Duration::from_secs(pause)).await;
    }
    tracing::error!("conditional order {id}: its result is not saved; the next start looks for it on the exchange");
}

/// Changes orders of the table and tells the pages of their people.
pub async fn change(
    app: &Arc<App>,
    origin: Option<String>,
    action: Action,
    work: impl FnOnce(&Transaction<'_>) -> Done<Vec<Stored>> + Send + 'static,
) -> Result<Vec<Stored>, ApiError> {
    let teller = Arc::clone(app);
    let tell = move |changed: &Vec<Stored>| {
        for stored in changed {
            match to_raw_value(&shown(&teller, stored)) {
                Ok(data) => {
                    let id = stored.order.id.clone();
                    let change = Change { domain: Domain::ConditionalOrder, action, id, data };
                    teller.pages.publish(&stored.user, origin.as_deref(), &[change]);
                }
                Err(error) => tracing::error!("cannot write a conditional order: {error}"),
            }
        }
    };
    app.db.write_then(work, tell).await
}

/// An order as its person sees it: with the time until which the server can place it.
pub fn shown(app: &App, stored: &Stored) -> ConditionalOrder {
    let mut order = stored.order.clone();
    if order.status == ConditionalStatus::Active
        && let Some(user_id) = Owner::sso_id(&stored.owner)
        && app.keys.needs_sign_in(&order.account_id)
    {
        let permitted = stored.permit.as_ref().map(|permit| permit.until_us);
        order.sign_in_until_ts_us = Some(app.keys.held.until(user_id).max(permitted).unwrap_or(0));
        order.without_sign_in_until_ts_us = permitted;
    }
    order
}

/// The order is over, so its permission is of no use any more. If this fails, the next sweep tries again.
pub async fn end_permit(app: &App, stored: &Stored) {
    let Some(permit) = &stored.permit else { return };
    let id = stored.order.id.clone();
    match app.keys.end_permit(&stored.order.account_id, &permit.id).await {
        // The database logs its own failures.
        Ok(()) => drop(app.db.run(move |db| table::forget_permit(db, &id)).await),
        Err(error) => tracing::warn!("the permission of conditional order {id} is not ended yet: {}", error.message),
    }
}

pub async fn sweep(app: &App) {
    for stored in app.db.run(|db| table::spent_permits(db, now_us())).await.unwrap_or_default() {
        end_permit(app, &stored).await;
    }
    keep_ready(app).await;
}

/// Orders that wait go over connections that are open before their time comes.
async fn keep_ready(app: &App) {
    let mut seen = HashSet::new();
    let mut waiting: Vec<Stored> = Vec::new();
    for row in app.conditional.topics().values().flat_map(|topic| topic.rows.values()) {
        let order = &row.stored.order;
        if seen.insert((order.account_id.clone(), order.at.exchange.clone(), order.at.market)) {
            waiting.push(row.stored.clone());
        }
    }
    let registry = app.registry.now();
    for stored in waiting {
        let Instrument { exchange, market, .. } = &stored.order.at;
        let Some(trader) = registry.trader(exchange, *market) else { continue };
        if trader.keep(&stored.order.account_id, exchange, *market) {
            continue;
        }
        // Without a sign-in the next sweep tries again.
        if let Ok(account) = open_account(app, &stored).await {
            trader.ready(&account, *market);
        }
    }
}

/// The account of an order, opened with the first proof that its person has left here.
async fn open_account(app: &App, stored: &Stored) -> Result<OpenAccount, ApiError> {
    let order = &stored.order;
    let mut refused = ApiError::new(ErrorCode::Unauthorized);
    for owner in owners(app, stored) {
        match app.keys.resolve(&owner, &order.account_id, AccessLevel::Trade, &order.at.exchange).await {
            Ok((id, keys)) => return Ok(OpenAccount { id, exchange: order.at.exchange.clone(), keys }),
            Err(error) if error.code == ErrorCode::Unauthorized => refused = error,
            Err(error) => return Err(error),
        }
    }
    Err(refused)
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use crate::contract::{ConditionalKind, FiredType, Market, Side};
    use crate::time::{MS, SECOND};

    /// An order of the person `ann` that was set a minute ago and has no level yet.
    pub fn waiting(kind: ConditionalKind, side: Side) -> Stored {
        let set = (now_us() - 60 * SECOND) / MS * MS;
        let at = Instrument { exchange: "binance".to_owned(), market: Market::Spot, symbol: "BTC/USDT".to_owned() };
        Stored {
            user: "ann".to_owned(),
            owner: "local:ann".to_owned(),
            permit: None,
            order: ConditionalOrder {
                id: uuid::Uuid::new_v4().to_string(),
                account_id: "demo".to_owned(),
                at,
                side,
                amount: 0.01,
                kind,
                when: closes_when(kind, side),
                trigger_price: None,
                trail_percent: None,
                trail_amount: None,
                peak_price: None,
                order_type: FiredType::Market,
                limit_price: None,
                reduce_only: false,
                oco_group: None,
                status: ConditionalStatus::Active,
                order_id: None,
                message: None,
                created_ts_us: set,
                updated_ts_us: set,
                fired_ts_us: None,
                sign_in_until_ts_us: None,
                without_sign_in_until_ts_us: None,
                steps: None,
                entry_price: None,
                leverage: None,
            },
        }
    }
}

#[cfg(test)]
mod tests;

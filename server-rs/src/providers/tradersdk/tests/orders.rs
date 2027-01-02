//! Orders on an exchange that treats them as a test tells it. No order leaves the process.

use std::collections::VecDeque;
use std::time::Duration;

use tokio::time::{Instant, sleep};

use super::accounts::account_with;
use super::*;
use crate::contract::{Order, OrderStatus, Outcome, Reach, TimeInForce};
use crate::market::{OpenAccount, OrderRequest, Trader};

const SWAP: &str = "BTC/USDT:USDT";

pub const WITH_TRIGGERS: OrderRules = OrderRules {
    order_types: &[
        sdk::OrderType::StopMarket,
        sdk::OrderType::StopLimit,
        sdk::OrderType::TakeProfitMarket,
        sdk::OrderType::TakeProfitLimit,
    ],
    trigger_by: &[sdk::TriggerBy::Last],
    ..OrderRules::BASIC
};

/// How the exchange treats orders. By itself it takes them at once.
#[derive(Default)]
pub struct Desk {
    /// Binance without one.
    pub name: Option<&'static str>,
    pub rules: Option<OrderRules>,
    pub lacks: Vec<Capability>,
    /// How long it is silent about an order that was sent.
    pub silent: Duration,
    pub refuses: Option<ExchangeError>,
    /// The look that finds the order, counted from one.
    pub listed_at: Option<usize>,
    /// What happens to the connection for orders, one entry a call. It opens when nothing is left.
    pub breaks: Mutex<Vec<ErrorKind>>,
    /// The private streams of the account, one a call. There are none when nothing is left.
    pub streams: Mutex<VecDeque<ExchangeResult<sdk::AccountStream>>>,
    /// The calls, in order.
    pub seen: Mutex<Vec<String>>,
    /// Client ids of the orders that were sent.
    pub ids: Mutex<Vec<Option<String>>>,
}

impl Desk {
    fn saw(&self, what: String) {
        self.seen.lock().unwrap().push(what);
    }

    pub fn count(&self, what: &str) -> usize {
        self.seen.lock().unwrap().iter().filter(|seen| seen.starts_with(what)).count()
    }

    pub fn capabilities(&self) -> Capabilities {
        let all = [
            Capability::OpenOrders,
            Capability::OrderHistory,
            Capability::Fills,
            Capability::ConnectOrders,
            Capability::AccountEvents,
            Capability::PlaceOrder,
            Capability::CancelOrder,
            Capability::GetOrder,
            Capability::SetLeverage,
        ];
        let has: Vec<_> = all.into_iter().filter(|one| !self.lacks.contains(one)).collect();
        Capabilities::of(&has)
    }

    pub fn connect(&self) -> ExchangeResult<()> {
        self.saw("connect".to_owned());
        self.breaks.lock().unwrap().pop().map_or(Ok(()), |kind| Err(ExchangeError::new(kind, "binance", "no")))
    }

    pub fn events(&self) -> ExchangeResult<sdk::AccountStream> {
        self.saw("events".to_owned());
        let next = self.streams.lock().unwrap().pop_front();
        next.unwrap_or_else(|| Err(ExchangeError::unsupported("binance", "a private stream")))
    }

    pub async fn submit(&self, order: &sdk::PreparedOrder) -> ExchangeResult<sdk::OrderAck> {
        let text = |number: Option<Decimal>| number.map_or("-".to_owned(), |number| number.normalize().to_string());
        self.saw(format!(
            "send {:?} {:?} {} at {} when {} {:?}{}{}",
            order.side,
            order.order_type,
            text(order.quantity()),
            text(order.price),
            text(order.trigger_price),
            order.time_in_force,
            if order.reduce_only { " reduce-only" } else { "" },
            order.leverage.map(|leverage| format!(" {leverage}x")).unwrap_or_default(),
        ));
        self.ids.lock().unwrap().push(order.client_order_id.clone());
        sleep(self.silent).await;
        match &self.refuses {
            Some(error) => Err(error.clone()),
            None => Ok(sdk::OrderAck::new(order, "77")),
        }
    }

    pub fn look(&self, symbol: &str, id: &sdk::OrderId) -> ExchangeResult<sdk::Order> {
        self.saw(format!("look {symbol}"));
        if self.listed_at.is_none_or(|at| self.count("look") < at) {
            return Err(ExchangeError::new(ErrorKind::OrderNotFound, "binance", "no such order"));
        }
        let mut found = sdk::Order::new("88", symbol, OrderSide::Buy, sdk::OrderStatus::Filled, "FILLED");
        if let sdk::OrderId::Client(id) = id {
            found.client_order_id = Some(id.clone());
        }
        Ok(found)
    }

    pub fn cancel(&self, id: &sdk::OrderId) -> ExchangeResult<()> {
        self.saw(format!("cancel {id:?}"));
        self.refuses.clone().map_or(Ok(()), Err)
    }

    pub fn leverage(&self, symbol: &str, leverage: u32) -> ExchangeResult<()> {
        self.saw(format!("leverage {symbol} {leverage}"));
        self.refuses.clone().map_or(Ok(()), Err)
    }
}

fn with(desk: Desk) -> (TradersdkProvider, Arc<Script>) {
    provider(Script { desk, ..Script::default() })
}

pub fn account() -> OpenAccount {
    account_with("a1", "k1")
}

fn error(kind: ErrorKind, text: &str) -> Option<ExchangeError> {
    Some(ExchangeError::new(kind, "binance", text))
}

pub fn buy() -> OrderRequest {
    OrderRequest {
        market: Market::Spot,
        symbol: "BTC/USDT".to_owned(),
        side: Side::Buy,
        amount: 0.1,
        price: None,
        trigger: None,
        take_profit: None,
        stop_loss: None,
        time_in_force: None,
        post_only: false,
        reduce_only: false,
        client_order_id: None,
        leverage: None,
    }
}

async fn place(provider: &TradersdkProvider, order: &OrderRequest) -> Answer<Order> {
    provider.place(&account(), order).await
}

#[tokio::test]
async fn an_order_is_sent_as_it_was_asked() {
    let (provider, script) = with(Desk::default());
    let limit = OrderRequest { price: Some(50_000.1), client_order_id: Some("mine1".into()), ..buy() };
    let placed = place(&provider, &limit).await.unwrap();
    assert_eq!((placed.id.as_str(), placed.status, placed.amount), ("77", OrderStatus::Open, 0.1));
    assert_eq!((placed.price, placed.client_order_id.as_deref()), (Some(50_000.1), Some("mine1")));
    place(&provider, &OrderRequest { post_only: true, ..limit.clone() }).await.unwrap();
    place(&provider, &OrderRequest { time_in_force: Some(TimeInForce::Ioc), ..limit }).await.unwrap();
    let close =
        OrderRequest { market: Market::Futures, symbol: SWAP.into(), side: Side::Sell, reduce_only: true, ..buy() };
    place(&provider, &close).await.unwrap();
    let seen = script.desk.seen.lock().unwrap().clone();
    assert_eq!(seen[0], "send Buy Limit 0.1 at 50000.1 when - GTC");
    assert_eq!(seen[1], "send Buy Limit 0.1 at 50000.1 when - PostOnly");
    assert_eq!(seen[2], "send Buy Limit 0.1 at 50000.1 when - IOC");
    assert!(seen[3].starts_with("send Sell Market 0.1 at - when -") && seen[3].ends_with("reduce-only"), "{}", seen[3]);
    assert_eq!(seen.len(), 4);
    // An order without an id gets one, so that it can be found when its answer is lost.
    assert!(script.desk.ids.lock().unwrap().iter().all(Option::is_some));
}

#[tokio::test]
async fn an_order_carries_its_leverage_where_the_exchange_takes_one() {
    let order = OrderRequest { market: Market::Futures, symbol: SWAP.into(), leverage: Some(3), ..buy() };
    let rules = OrderRules { leverage: &[sdk::InstrumentKind::Linear], ..OrderRules::BASIC };
    let (provider, script) = with(Desk { rules: Some(rules), ..Desk::default() });
    place(&provider, &order).await.unwrap();
    assert!(script.desk.seen.lock().unwrap()[0].ends_with(" 3x"));

    let (provider, script) = with(Desk::default());
    assert_eq!(place(&provider, &order).await.unwrap_err().code, ErrorCode::NotSupported);
    assert_eq!(script.desk.count("send"), 0);
}

#[tokio::test]
async fn a_trigger_is_a_stop_or_a_take_profit_by_its_side() {
    let (provider, script) = with(Desk { rules: Some(WITH_TRIGGERS), ..Desk::default() });
    for (side, reach, price) in [
        (Side::Buy, Reach::Above, None),
        (Side::Buy, Reach::Below, None),
        (Side::Sell, Reach::Below, Some(39_000.0)),
        (Side::Sell, Reach::Above, Some(39_000.0)),
    ] {
        let order = OrderRequest {
            market: Market::Futures,
            symbol: SWAP.into(),
            side,
            price,
            trigger: Some((40_000.0, reach)),
            ..buy()
        };
        place(&provider, &order).await.unwrap();
    }
    let seen = script.desk.seen.lock().unwrap().clone();
    let types: Vec<_> = seen.iter().map(|line| line.split(' ').nth(2).unwrap()).collect();
    assert_eq!(types, ["StopMarket", "TakeProfitMarket", "StopLimit", "TakeProfitLimit"]);
    assert!(seen.iter().all(|line| line.contains("when 40000")));
}

#[tokio::test]
async fn what_the_exchange_does_not_have_is_refused_before_it_is_sent() {
    let (provider, script) = with(Desk::default());
    let refused = async |order: OrderRequest| place(&provider, &order).await.unwrap_err();
    let trigger = refused(OrderRequest { trigger: Some((40_000.0, Reach::Below)), ..buy() }).await;
    assert_eq!(trigger.code, ErrorCode::NotSupported);
    assert!(trigger.message.contains("conditional.create"), "{}", trigger.message);
    assert_eq!(refused(OrderRequest { stop_loss: Some(40_000.0), ..buy() }).await.code, ErrorCode::NotSupported);
    assert_eq!(refused(OrderRequest { post_only: true, ..buy() }).await.code, ErrorCode::BadRequest);
    assert_eq!(refused(OrderRequest { symbol: "NO/USDT".into(), ..buy() }).await.code, ErrorCode::BadSymbol);
    // Below the step of the instrument nothing is left of it.
    assert_eq!(refused(OrderRequest { amount: 0.000_000_1, ..buy() }).await.code, ErrorCode::InvalidOrder);
    assert_eq!(script.desk.count("send"), 0);

    let (provider, script) = with(Desk { lacks: vec![Capability::PlaceOrder], ..Desk::default() });
    assert_eq!(place(&provider, &buy()).await.unwrap_err().code, ErrorCode::NotSupported);
    assert_eq!(script.desk.count("send"), 0);
}

#[tokio::test]
async fn a_refusal_has_the_reason_and_no_doubt() {
    for (kind, text, code, message) in [
        (ErrorKind::InsufficientFunds, "Balance is too low.", ErrorCode::InsufficientFunds, "Balance is too low."),
        (ErrorKind::OrderRejected, "Price is off", ErrorCode::InvalidOrder, "Price is off."),
        (ErrorKind::Exchange, "Trading is paused", ErrorCode::InvalidOrder, "Trading is paused."),
    ] {
        let (provider, script) = with(Desk { refuses: error(kind, text), ..Desk::default() });
        let refused = place(&provider, &buy()).await.unwrap_err();
        assert_eq!((refused.code, refused.outcome), (code, None));
        assert!(refused.message.ends_with(message), "{}", refused.message);
        assert_eq!((script.desk.count("send"), script.desk.count("look")), (1, 0));
    }
    // What looks like a key stays here.
    let key = "a1B2c3D4e5F6a7B8c9D0e1F2a3B4";
    let refuses = error(ErrorKind::OrderRejected, &format!("bad signature {key}"));
    let (provider, _) = with(Desk { refuses, ..Desk::default() });
    let refused = place(&provider, &buy()).await.unwrap_err();
    assert!(!refused.message.contains(key) && refused.message.contains("bad signature …"), "{}", refused.message);
}

#[tokio::test(start_paused = true)]
async fn an_order_is_looked_for_while_the_exchange_is_silent() {
    let (provider, script) = with(Desk { silent: Duration::from_secs(60), listed_at: Some(2), ..Desk::default() });
    let began = Instant::now();
    let found = place(&provider, &OrderRequest { client_order_id: Some("mine1".into()), ..buy() }).await.unwrap();
    assert_eq!((found.id.as_str(), found.status), ("88", OrderStatus::Closed));
    assert_eq!(found.client_order_id.as_deref(), Some("mine1"));
    // The page waits 15 s.
    assert!(began.elapsed() < Duration::from_secs(8), "{:?}", began.elapsed());
    assert_eq!((script.desk.count("send"), script.desk.count("look")), (1, 2));
}

#[tokio::test(start_paused = true)]
async fn an_order_without_an_answer_may_have_been_placed_and_is_not_sent_again() {
    let (provider, script) = with(Desk { silent: Duration::from_secs(60), ..Desk::default() });
    let lost = place(&provider, &buy()).await.unwrap_err();
    assert_eq!((lost.code, lost.outcome, lost.retryable), (ErrorCode::Timeout, Some(Outcome::Unknown), false));
    assert!(lost.message.contains("did not find it"), "{}", lost.message);
    assert_eq!(script.desk.count("send"), 1);

    let refuses = error(ErrorKind::OutcomeUnknown, "the connection broke");
    let (provider, script) = with(Desk { refuses: refuses.clone(), ..Desk::default() });
    let lost = place(&provider, &buy()).await.unwrap_err();
    assert_eq!((lost.code, lost.outcome), (ErrorCode::UpstreamUnavailable, Some(Outcome::Unknown)));
    assert_eq!(script.desk.count("send"), 1);

    let (provider, script) = with(Desk { refuses, listed_at: Some(3), ..Desk::default() });
    assert_eq!(place(&provider, &buy()).await.unwrap().id, "88");
    assert_eq!((script.desk.count("send"), script.desk.count("look")), (1, 3));
}

#[tokio::test(start_paused = true)]
async fn without_an_id_of_the_sender_there_is_nothing_to_look_for() {
    let rules = OrderRules { client_id: None, ..OrderRules::BASIC };
    let silent = Duration::from_secs(60);
    let (provider, script) = with(Desk { rules: Some(rules), silent, listed_at: Some(1), ..Desk::default() });
    let lost = place(&provider, &buy()).await.unwrap_err();
    assert_eq!(lost.outcome, Some(Outcome::Unknown));
    assert!(!lost.message.contains("looked for"), "{}", lost.message);
    assert_eq!(script.desk.count("look"), 0);
    let found = provider.find(&account(), Market::Spot, "BTC/USDT", "mine1", T0).await;
    assert_eq!(found.unwrap_err().code, ErrorCode::NotSupported);
}

#[tokio::test]
async fn an_order_is_found_by_its_id_or_in_the_lists() {
    let (provider, _) = with(Desk { listed_at: Some(1), ..Desk::default() });
    let find = async |provider: &TradersdkProvider| {
        let found = provider.find(&account(), Market::Spot, "BTC/USDT", "mine1", T0).await;
        found.unwrap().map(|order| order.id)
    };
    assert_eq!(find(&provider).await.as_deref(), Some("88"));

    let mut finished = sdk::Order::new("99", "BTC/USDT", OrderSide::Buy, sdk::OrderStatus::Filled, "");
    finished.client_order_id = Some("mine1".to_owned());
    finished.created_us = Some(T0);
    let books = accounts::Books { finished: vec![finished], ..accounts::Books::default() };
    let (provider, _) = super::provider(Script { account: books, ..Script::default() });
    assert_eq!(find(&provider).await.as_deref(), Some("99"));

    let (provider, _) = with(Desk::default());
    assert_eq!(find(&provider).await, None);
}

#[tokio::test]
async fn a_cancel_says_when_there_is_no_such_order() {
    let (provider, script) = with(Desk::default());
    provider.cancel(&account(), Market::Spot, "BTC/USDT", "77").await.unwrap();
    assert_eq!(*script.desk.seen.lock().unwrap(), ["cancel Exchange(\"77\")"]);

    let (provider, _) = with(Desk { refuses: error(ErrorKind::OrderNotFound, "gone"), ..Desk::default() });
    let refused = provider.cancel(&account(), Market::Spot, "BTC/USDT", "77").await.unwrap_err();
    assert_eq!((refused.code, refused.message.as_str()), (ErrorCode::NotFound, "no open order 77"));
}

#[tokio::test(start_paused = true)]
async fn leverage_is_set_symbol_by_symbol() {
    let symbols = [SWAP.to_owned(), "NO/USDT:USDT".to_owned()];
    let (provider, script) = with(Desk::default());
    let set = provider.set_leverage(&account(), &symbols, Some(5.0)).await.unwrap();
    let read: Vec<_> = set.iter().map(|one| (one.symbol.as_str(), one.leverage, one.success)).collect();
    assert_eq!(read, [(SWAP, 5.0, true), ("NO/USDT:USDT", 5.0, false)]);
    let half = provider.set_leverage(&account(), &symbols[..1], Some(2.5)).await.unwrap();
    assert!(!half[0].success && half[0].message.contains("whole number"), "{}", half[0].message);
    // The contract of this exchange names no highest leverage.
    let highest = provider.set_leverage(&account(), &symbols[..1], None).await.unwrap();
    assert_eq!((highest[0].success, highest[0].message.as_str()), (false, "No max leverage published for this pair"));
    assert_eq!(*script.desk.seen.lock().unwrap(), [format!("leverage {SWAP} 5")]);

    let refuses = error(ErrorKind::PermissionDenied, "the key may not trade");
    let (provider, _) = with(Desk { refuses, ..Desk::default() });
    let refused = provider.set_leverage(&account(), &symbols, Some(5.0)).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::ExchangeAccessDenied);
}

#[tokio::test]
async fn leverage_that_the_exchange_would_forget_is_refused() {
    let (provider, script) = with(Desk { name: Some("bitfinex"), ..Desk::default() });
    let refused = provider.set_leverage(&account(), &[SWAP.to_owned()], Some(2.0)).await.unwrap_err();
    assert_eq!(refused.code, ErrorCode::NotSupported);
    assert!(refused.message.contains("in each order"), "{}", refused.message);
    assert!(script.desk.seen.lock().unwrap().is_empty());
}

/// Lets the tasks in the background go on until they wait for something.
pub async fn settle() {
    sleep(Duration::from_millis(1)).await;
}

#[tokio::test(start_paused = true)]
async fn the_connection_for_orders_is_opened_once_and_before_the_order() {
    let (provider, script) = with(Desk::default());
    let kept = || Trader::keep(&provider, "a1", "binance", Market::Spot);
    assert!(!kept());
    for _ in 0..3 {
        provider.ready(&account(), Market::Spot);
    }
    settle().await;
    provider.ready(&account(), Market::Spot);
    settle().await;
    assert!(kept() && !Trader::keep(&provider, "a2", "binance", Market::Spot));
    place(&provider, &buy()).await.unwrap();
    assert_eq!((script.desk.count("connect"), script.connected.lock().unwrap().len()), (1, 1));
}

#[tokio::test(start_paused = true)]
async fn a_connection_that_did_not_open_is_tried_again_unless_the_keys_are_refused() {
    for (kind, tries) in [(ErrorKind::Network, 2), (ErrorKind::PermissionDenied, 1)] {
        let (provider, script) = with(Desk { breaks: Mutex::new(vec![kind]), ..Desk::default() });
        provider.ready(&account(), Market::Spot);
        settle().await;
        assert_eq!(Trader::keep(&provider, "a1", "binance", Market::Spot), tries == 1);
        provider.ready(&account(), Market::Spot);
        settle().await;
        assert!(Trader::keep(&provider, "a1", "binance", Market::Spot));
        assert_eq!(script.desk.count("connect"), tries);
    }
    // An exchange without such a connection has nothing to open.
    let (provider, script) = with(Desk { lacks: vec![Capability::ConnectOrders], ..Desk::default() });
    provider.ready(&account(), Market::Spot);
    settle().await;
    assert!(Trader::keep(&provider, "a1", "binance", Market::Spot));
    assert_eq!(script.desk.count("connect"), 0);
}

#[tokio::test]
async fn margin_orders_are_refused_before_anything_is_sent() {
    let (provider, script) = with(Desk::default());
    let error = place(&provider, &OrderRequest { market: Market::Margin, ..buy() }).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::NotSupported);
    assert_eq!(
        error.message,
        "binance does not support margin orders yet; cross or isolated margin and borrowing are not set. The order was not sent."
    );
    let error = provider.cancel(&account(), Market::Margin, "BTC/USDT", "77").await.unwrap_err();
    assert_eq!(error.code, ErrorCode::NotSupported);
    assert_eq!(error.message, "binance does not support canceling margin orders yet. The cancel was not sent.");
    let error = provider.find(&account(), Market::Margin, "BTC/USDT", "mine1", T0).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::NotSupported);
    // Getting ready opens nothing either, and there is nothing to open again later.
    provider.ready(&account(), Market::Margin);
    assert!(Trader::keep(&provider, "a1", "binance", Market::Margin));
    assert!(script.desk.seen.lock().unwrap().is_empty());
    assert!(script.connected.lock().unwrap().is_empty());
}

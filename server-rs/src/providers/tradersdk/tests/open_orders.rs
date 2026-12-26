//! Open orders that the private stream of an account keeps up to date.

use std::collections::HashMap;
use std::time::Duration;

use tokio::time::sleep;
use tradersdk_providers::exchange::AccountEvent;

use super::accounts::{Books, order};
use super::orders::{Desk, WITH_TRIGGERS, account, buy, settle};
use super::*;
use crate::contract::{Order, OrderStatus, Reach};
use crate::market::{AccountReader, HistoryQuery, OrderKey, Trader};

type Events = mpsc::Sender<AccountEvent>;

fn stream() -> (Events, ExchangeResult<sdk::AccountStream>) {
    let (events, receiver) = mpsc::channel(8);
    (events, Ok(sdk::AccountStream::new(receiver)))
}

/// An exchange with one open order and a stream that is open.
async fn live(account_books: Books, mut desk: Desk) -> (TradersdkProvider, Arc<Script>, Events) {
    let (events, opened) = stream();
    desk.streams.get_mut().unwrap().push_front(opened);
    let books = Books { open: vec![order("1", sdk::OrderStatus::New, T0)], ..account_books };
    let (provider, script) = provider(Script { desk, account: books, ..Script::default() });
    provider.ready(&account(), Market::Spot);
    settle().await;
    (provider, script, events)
}

async fn tell(events: &Events, event: AccountEvent) {
    events.send(event).await.unwrap();
    settle().await;
}

async fn ids_at(provider: &TradersdkProvider, symbol: Option<&str>) -> Vec<String> {
    let symbol = symbol.map(str::to_owned);
    let query = HistoryQuery { market: Market::Spot, symbol, since_us: None, limit: None };
    let orders = provider.orders(&account(), &query, true).await.unwrap().orders;
    orders.into_iter().map(|order| order.id).collect()
}

async fn ids(provider: &TradersdkProvider) -> Vec<String> {
    ids_at(provider, None).await
}

/// What somebody who follows the orders is told: the open ones and how the others ended.
async fn told(provider: &TradersdkProvider, known: &mut HashMap<OrderKey, Order>) -> (Vec<String>, Vec<OrderStatus>) {
    let query = HistoryQuery { market: Market::Spot, symbol: None, since_us: None, limit: None };
    let now = provider.orders_now(&account(), &query, known).await.unwrap();
    let key = |order: &Order| (order.instrument.symbol.clone(), order.id.clone());
    *known = now.open.iter().map(|order| (key(order), order.clone())).collect();
    (now.open.into_iter().map(|order| order.id).collect(), now.ended.into_iter().map(|order| order.status).collect())
}

fn asked(script: &Script) -> usize {
    script.account.asked.lock().unwrap().len()
}

#[tokio::test(start_paused = true)]
async fn a_fill_shows_without_another_question() {
    let (provider, script, events) = live(Books::default(), Desk::default()).await;
    assert_eq!((ids(&provider).await, ids(&provider).await), (vec!["1".to_owned()], vec!["1".to_owned()]));
    tell(&events, AccountEvent::Order(order("2", sdk::OrderStatus::New, T0 + 1))).await;
    assert_eq!(ids(&provider).await, ["1", "2"]);
    tell(&events, AccountEvent::Order(order("1", sdk::OrderStatus::Filled, T0))).await;
    assert_eq!((ids(&provider).await, asked(&script)), (vec!["2".to_owned()], 1));
    // The exchange is still asked from time to time.
    sleep(Duration::from_secs(10)).await;
    ids(&provider).await;
    assert_eq!(asked(&script), 2);
}

#[tokio::test(start_paused = true)]
async fn a_follower_hears_how_an_order_ended() {
    let (provider, script, events) = live(Books::default(), Desk::default()).await;
    let mut known = HashMap::new();
    let mut signal = provider.order_signal(&account(), Market::Spot).unwrap();
    assert_eq!(told(&provider, &mut known).await, (vec!["1".to_owned()], vec![]));
    assert!(!signal.changed.has_changed().unwrap());

    tell(&events, AccountEvent::Order(order("1", sdk::OrderStatus::Filled, T0))).await;
    assert!(signal.changed.has_changed().unwrap());
    signal.changed.mark_unchanged();
    assert_eq!(told(&provider, &mut known).await, (vec![], vec![OrderStatus::Closed]));
    assert_eq!(told(&provider, &mut known).await, (vec![], vec![]));
    assert_eq!(asked(&script), 1);

    tell(&events, AccountEvent::Reconnected).await;
    assert!(signal.changed.has_changed().unwrap());
    told(&provider, &mut known).await;
    assert_eq!(asked(&script), 2);
}

#[tokio::test(start_paused = true)]
async fn after_a_break_the_list_is_read_once_more() {
    let (provider, script, events) = live(Books::default(), Desk::default()).await;
    ids(&provider).await;
    let unreadable = ExchangeError::new(ErrorKind::InvalidResponse, "binance", "a new kind of message");
    for (times, event) in [(2, AccountEvent::Reconnected), (3, AccountEvent::Unreadable(unreadable))] {
        tell(&events, event).await;
        ids(&provider).await;
        ids(&provider).await;
        assert_eq!(asked(&script), times);
    }
}

#[tokio::test(start_paused = true)]
async fn an_own_order_and_its_cancel_show_at_once() {
    let (provider, script, events) = live(Books::default(), Desk::default()).await;
    ids(&provider).await;
    let placed = provider.place(&account(), &buy()).await.unwrap();
    // The stream has not told of it, so the exchange is asked.
    ids(&provider).await;
    assert_eq!((placed.id.as_str(), asked(&script)), ("77", 2));
    tell(&events, AccountEvent::Order(order("77", sdk::OrderStatus::New, T0 + 1))).await;
    assert_eq!((ids(&provider).await, asked(&script)), (vec!["1".to_owned(), "77".to_owned()], 2));

    provider.cancel(&account(), Market::Spot, "BTC/USDT", "77").await.unwrap();
    ids(&provider).await;
    assert_eq!(asked(&script), 3);
    tell(&events, AccountEvent::Order(order("77", sdk::OrderStatus::Cancelled, T0 + 1))).await;
    assert_eq!((ids(&provider).await, asked(&script)), (vec!["1".to_owned()], 3));
}

#[tokio::test(start_paused = true)]
async fn a_list_of_one_symbol_is_kept_for_that_symbol() {
    let books = Books { one_symbol: Some(ErrorKind::Unsupported), ..Books::default() };
    let (provider, script, _events) = live(books, Desk::default()).await;
    // The symbol may be written as the exchange does.
    for symbol in ["BTC/USDT", "BTCUSDT"] {
        assert_eq!(ids_at(&provider, Some(symbol)).await, ["1"]);
    }
    assert_eq!(*script.account.asked.lock().unwrap(), ["open BTC/USDT"]);
}

#[tokio::test(start_paused = true)]
async fn without_a_stream_every_question_goes_to_the_exchange() {
    let refused = || Err(ExchangeError::new(ErrorKind::Authentication, "binance", "a wrong key"));
    let lacking = Desk { lacks: vec![Capability::AccountEvents], ..Desk::default() };
    let turned_down = Desk { streams: Mutex::new([refused()].into()), ..Desk::default() };
    for (desk, tried) in [(lacking, 0), (turned_down, 1)] {
        let (provider, script) = provider(Script { desk, ..Script::default() });
        for _ in 0..3 {
            provider.ready(&account(), Market::Spot);
            sleep(Duration::from_secs(31)).await;
            ids(&provider).await;
        }
        assert_eq!((asked(&script), script.desk.count("events")), (3, tried));
    }
}

#[tokio::test(start_paused = true)]
async fn a_stream_that_ended_is_opened_again_after_a_pause() {
    let (_second, again) = stream();
    let down = || ExchangeError::new(ErrorKind::Network, "binance", "no route");
    let desk = Desk { streams: Mutex::new([Err(down()), again].into()), ..Desk::default() };
    let (provider, script, events) = live(Books::default(), desk).await;
    tell(&events, AccountEvent::Closed(down())).await;
    drop(events);
    for (after, tried) in [(1, 1), (30, 2), (1, 2), (30, 3), (30, 3)] {
        sleep(Duration::from_secs(after)).await;
        provider.ready(&account(), Market::Spot);
        settle().await;
        assert_eq!(script.desk.count("events"), tried);
    }
    ids(&provider).await;
    ids(&provider).await;
    assert_eq!(asked(&script), 1);
}

#[tokio::test(start_paused = true)]
async fn a_lost_answer_is_found_in_the_stream() {
    let lost = ExchangeError::new(ErrorKind::OutcomeUnknown, "binance", "the connection broke");
    let desk = Desk { refuses: Some(lost), rules: Some(WITH_TRIGGERS), ..Desk::default() };
    let (provider, script, events) = live(Books::default(), desk).await;
    // A trigger order cannot be asked for, but the stream tells of it.
    let mut stop = buy();
    stop.trigger = Some((60_000.0, Reach::Above));
    let telling = async {
        sleep(Duration::from_secs(2)).await;
        let mut taken = order("78", sdk::OrderStatus::New, T0 + 1);
        taken.client_order_id = script.desk.ids.lock().unwrap()[0].clone();
        tell(&events, AccountEvent::Order(taken)).await;
    };
    let account = account();
    let (placed, ()) = tokio::join!(provider.place(&account, &stop), telling);
    let placed = placed.unwrap();
    assert_eq!((placed.id.as_str(), placed.status), ("78", OrderStatus::Open));
    assert_eq!((script.desk.count("send"), script.desk.count("look")), (1, 0));
}

#[tokio::test(start_paused = true)]
async fn an_adapter_that_goes_closes_its_stream() {
    let (provider, _script, events) = live(Books::default(), Desk::default()).await;
    ids(&provider).await;
    assert!(!events.is_closed());
    drop(provider);
    settle().await;
    assert!(events.is_closed());
}

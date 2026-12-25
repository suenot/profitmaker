use std::collections::BTreeMap;
use std::sync::Mutex;

use async_trait::async_trait;
use serde_json::{Value, json};
use tokio::sync::mpsc::Receiver;

use super::*;
use crate::config::tests::read as config;
use crate::contract::{
    Balances, Candles, DataSupport, FuturesStats, Instrument, Ledger, LeverageMarketType, LeverageMarkets, Leverages,
    Market, MarketInfo, MyTrades, OrderBook, OrderStatus, Positions, ProviderCapabilities, ServedExchanges, Side,
    Ticker, Timeframe, Trades, TransferBalances, TransferWallets, TsPrecision, TsUs,
};
use crate::db::{sessions, users};
use crate::keys::{ExchangeKeys, NewAccount, Owner, master_key};
use crate::market::{AccountReader, MarketProvider, Registry};
use crate::stream::Frame;

const TOKEN: &str = "0b9ff8a4-6f3c-4a56-9d2b-0a4c1c7f5e11";
const T0: TsUs = 1_760_000_000_000_000;

fn order(id: &str, status: OrderStatus, filled: f64) -> Order {
    let (exchange, symbol) = ("binance".to_owned(), "BTC/USDT".to_owned());
    Order {
        instrument: Instrument { exchange, market: Market::Spot, symbol },
        id: id.to_owned(),
        client_order_id: None,
        kind: "limit".to_owned(),
        side: Side::Buy,
        status,
        price: Some(100.0),
        trigger_price: None,
        take_profit_price: None,
        stop_loss_price: None,
        average: None,
        amount: 2.0,
        filled,
        remaining: Some(2.0 - filled),
        cost: None,
        reduce_only: None,
        post_only: None,
        time_in_force: None,
        fee: None,
        ts_us: T0,
        ts_precision: TsPrecision::Us,
        updated_ts_us: None,
    }
}

fn open(id: &str, filled: f64) -> Order {
    order(id, OrderStatus::Open, filled)
}

#[test]
fn only_what_is_new_is_told() {
    let mut sent = Sent::default();
    let mut news = |open: &[Order], ended: &[Order]| {
        let told = sent.news(OrdersNow { open: open.to_vec(), ended: ended.to_vec() });
        told.map(|(whole, orders)| {
            (whole, orders.into_iter().map(|order| (order.id, order.filled)).collect::<Vec<_>>())
        })
    };
    let named = |id: &str, filled| (id.to_owned(), filled);
    // The first time also when there is nothing.
    assert_eq!(news(&[], &[]), Some((true, vec![])));
    assert_eq!(news(&[], &[]), None);
    assert_eq!(news(&[open("1", 0.0)], &[]), Some((false, vec![named("1", 0.0)])));
    assert_eq!(news(&[open("1", 0.5), open("2", 0.0)], &[]), Some((false, vec![named("1", 0.5), named("2", 0.0)])));
    assert_eq!(news(&[open("1", 0.5), open("2", 0.0)], &[]), None);
    // An end that the client never heard the beginning of is no news.
    let ended = [order("1", OrderStatus::Closed, 2.0), order("9", OrderStatus::Closed, 2.0)];
    assert_eq!(news(&[open("2", 0.0)], &ended), Some((false, vec![named("1", 2.0)])));
    // Nobody can say what became of order 2.
    assert_eq!(news(&[open("3", 0.0)], &[]), Some((true, vec![named("3", 0.0)])));
}

#[test]
fn an_order_keeps_the_time_it_was_first_seen_with() {
    let mut sent = Sent::default();
    let read_at = |ts_us, filled| OrdersNow { open: vec![Order { ts_us, ..open("1", filled) }], ended: vec![] };
    sent.news(read_at(T0, 0.0));
    assert!(sent.news(read_at(T0 + 5, 0.0)).is_none());
    let (_, orders) = sent.news(read_at(T0 + 9, 1.0)).unwrap();
    assert_eq!(orders[0].ts_us, T0);
}

/// An exchange that says when to look, and has the orders the test gives it.
struct Exchange {
    capabilities: ProviderCapabilities,
    said: watch::Sender<()>,
    follows: bool,
    orders: Mutex<Answer<(Vec<Order>, Vec<Order>)>>,
}

impl Exchange {
    fn new(follows: bool) -> Arc<Self> {
        let asked = DataSupport { fetch: true, stream: None };
        let capabilities = ProviderCapabilities {
            exchanges: ServedExchanges::All,
            markets: vec![Market::Spot],
            data: BTreeMap::from([(DataType::Orders, asked)]),
            trading: false,
        };
        let orders = Mutex::new(Ok((vec![open("1", 0.0)], vec![])));
        Arc::new(Self { capabilities, said: watch::Sender::default(), follows, orders })
    }

    fn set(&self, orders: Answer<(Vec<Order>, Vec<Order>)>) {
        *self.orders.lock().unwrap() = orders;
        self.said.send_replace(());
    }
}

fn not_asked<T>() -> Answer<T> {
    unreachable!("a follower of orders asks for nothing else")
}

#[async_trait]
impl AccountReader for Arc<Exchange> {
    fn order_signal(&self, _: &OpenAccount, _: Market) -> Answer<OrderSignal> {
        if !self.follows {
            return Err(ApiError::new(ErrorCode::NotSupported));
        }
        Ok(OrderSignal { changed: self.said.subscribe(), look_every: Duration::from_secs(60) })
    }

    async fn orders_now(&self, _: &OpenAccount, _: &HistoryQuery, _: &HashMap<OrderKey, Order>) -> Answer<OrdersNow> {
        let (open, ended) = self.orders.lock().unwrap().clone()?;
        Ok(OrdersNow { open, ended })
    }

    async fn balances(&self, _: &OpenAccount, _: Market, _: Option<&str>) -> Answer<Balances> {
        not_asked()
    }

    async fn orders(&self, _: &OpenAccount, _: &HistoryQuery, _: bool) -> Answer<Orders> {
        not_asked()
    }

    async fn positions(&self, _: &OpenAccount, _: Market, _: Option<&[String]>) -> Answer<Positions> {
        not_asked()
    }

    async fn my_trades(&self, _: &OpenAccount, _: &HistoryQuery) -> Answer<MyTrades> {
        not_asked()
    }

    async fn ledger(&self, _: &OpenAccount, _: &HistoryQuery, _: Option<&str>, _: Option<&str>) -> Answer<Ledger> {
        not_asked()
    }

    async fn leverage_markets(&self, _: &OpenAccount, _: Option<LeverageMarketType>) -> Answer<LeverageMarkets> {
        not_asked()
    }

    async fn leverages(&self, _: &OpenAccount, _: Option<&[String]>, _: bool) -> Answer<Leverages> {
        not_asked()
    }

    async fn transfer_wallets(&self, _: &OpenAccount) -> Answer<TransferWallets> {
        not_asked()
    }

    async fn transfer_balances(&self, _: &OpenAccount, _: &str) -> Answer<TransferBalances> {
        not_asked()
    }
}

#[async_trait]
impl MarketProvider for Arc<Exchange> {
    fn id(&self) -> &str {
        "x"
    }

    fn display_name(&self) -> &str {
        "x"
    }

    fn priority(&self) -> u32 {
        1
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.capabilities
    }

    fn accounts(&self) -> Option<&dyn AccountReader> {
        Some(self)
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        not_asked()
    }

    async fn symbols(&self, _: &str, _: Market) -> Answer<Vec<String>> {
        not_asked()
    }

    async fn info(&self, _: &Instrument) -> Answer<Option<MarketInfo>> {
        not_asked()
    }

    async fn ticker(&self, _: &Instrument) -> Answer<Ticker> {
        not_asked()
    }

    async fn order_book(&self, _: &Instrument, _: Option<usize>) -> Answer<OrderBook> {
        not_asked()
    }

    async fn trades(&self, _: &Instrument, _: Option<TsUs>, _: Option<usize>) -> Answer<Trades> {
        not_asked()
    }

    async fn candles(&self, _: &Instrument, _: Timeframe, _: Option<TsUs>, _: Option<usize>) -> Answer<Candles> {
        not_asked()
    }

    async fn futures_stats(&self, _: &Instrument) -> Answer<Option<FuturesStats>> {
        not_asked()
    }
}

/// A signed-in person who follows the orders of their account on this exchange.
struct Page {
    app: Arc<App>,
    feed: OrderFeed,
    frames: Receiver<Frame>,
    topic: String,
    _token: watch::Sender<String>,
}

impl Page {
    async fn open(exchange: &Arc<Exchange>) -> Self {
        let config = config(&[("PROFITMAKER_DEMO", "1"), ("KEYS_MASTER_KEY", master_key::KEY)]).unwrap();
        let mut app = App::new(config).await.unwrap();
        app.registry = Arc::new(Registry::new(vec![Box::new(Arc::clone(exchange))]));
        let app = Arc::new(app);
        let made = app.db.run(|db| users::register(db, "ann@example.test", None, "hash", TOKEN)).await.unwrap();
        let owner = Owner { id: made.expect("a new person").id, sso: None };
        let keys = ExchangeKeys::new("key".into(), "secret".into(), None).unwrap();
        let account = NewAccount { exchange: "binance".to_owned(), label: None, keys, read_only: false };
        let account_id = app.keys.create(&owner, "db", account).await.unwrap().id;

        let (out, frames) = Outbox::new();
        let token = watch::Sender::new(TOKEN.to_owned());
        let exchange = "binance".to_owned();
        let channel = OrdersChannel { account_id, exchange, market: Market::Spot, symbol: None };
        let topic = channel.topic();
        let feed = OrderFeed::start(Arc::clone(&app), out, token.subscribe(), "r1".to_owned(), channel);
        Self { app, feed, frames, topic, _token: token }
    }

    /// The next message. All of them name the topic.
    async fn next(&mut self) -> Value {
        match timeout(Duration::from_secs(600), self.frames.recv()).await {
            Ok(Some(Frame::Text(text))) => {
                let message: Value = serde_json::from_str(&text).unwrap();
                assert_eq!(message["topic"], self.topic);
                message
            }
            other => panic!("no message: {other:?}"),
        }
    }

    async fn expect(&mut self, op: &str) -> Value {
        let message = self.next().await;
        assert_eq!(message["op"], op, "{message}");
        message
    }
}

#[tokio::test(start_paused = true)]
async fn a_change_reaches_the_client_when_the_exchange_tells_of_it() {
    let exchange = Exchange::new(true);
    let mut page = Page::open(&exchange).await;
    let subscribed = page.expect("subscribed").await;
    assert_eq!(
        (&subscribed["id"], &subscribed["provider"], &subscribed["transport"]),
        (&json!("r1"), &json!("x"), &json!("push"))
    );
    let first = page.expect("orders").await;
    assert_eq!((&first["snapshot"], &first["data"]["orders"][0]["id"]), (&json!(true), &json!("1")));

    let started = Instant::now();
    exchange.set(Ok((vec![], vec![order("1", OrderStatus::Closed, 2.0)])));
    let filled = page.expect("orders").await;
    let order = &filled["data"]["orders"][0];
    assert_eq!(
        (&filled["snapshot"], &order["status"], &order["filled"]),
        (&json!(false), &json!("closed"), &json!(2.0))
    );
    assert!(started.elapsed() < Duration::from_secs(1), "it did not wait for the clock");
}

#[tokio::test(start_paused = true)]
async fn a_break_is_told_and_ends_with_a_new_reading() {
    let exchange = Exchange::new(true);
    let mut page = Page::open(&exchange).await;
    page.expect("subscribed").await;
    page.expect("orders").await;

    exchange.set(Err(ApiError::new(ErrorCode::Timeout)));
    for wait_ms in [2_000, 4_000] {
        let status = page.expect("status").await;
        assert_eq!((&status["state"], &status["retry_in_ms"]), (&json!("retrying"), &json!(wait_ms)));
    }
    exchange.set(Ok((vec![open("1", 1.0)], vec![])));
    assert_eq!(page.expect("status").await["state"], "live");
    assert_eq!(page.expect("orders").await["data"]["orders"][0]["filled"], 1.0);
    assert!(!page.feed.has_ended());
}

#[tokio::test(start_paused = true)]
async fn it_ends_with_the_session_of_the_person() {
    let exchange = Exchange::new(true);
    let mut page = Page::open(&exchange).await;
    page.expect("subscribed").await;
    page.expect("orders").await;
    page.app.db.run(|db| sessions::delete(db, TOKEN)).await.unwrap();
    let error = page.expect("error").await;
    assert_eq!((&error["error"]["code"], &error["fatal"]), (&json!("UNAUTHORIZED"), &json!(true)));
    assert!(error["id"].is_null() && page.feed.has_ended());
}

#[tokio::test(start_paused = true)]
async fn an_exchange_that_tells_nothing_refuses_the_request() {
    let mut page = Page::open(&Exchange::new(false)).await;
    let error = page.expect("error").await;
    assert_eq!((&error["id"], &error["error"]["code"]), (&json!("r1"), &json!("NOT_SUPPORTED")));
    assert_eq!((&error["fatal"], page.feed.has_ended()), (&json!(true), true));
}

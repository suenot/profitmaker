//! Topics against providers that do what a test tells them, on a clock that jumps.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use serde_json::{Value, json};
use tokio::sync::mpsc::Receiver;
use tokio::time::{Instant, interval, sleep, timeout};

use super::{Client, Frame, Hub, Outbox};
use crate::contract::{
    ApiError, Candles, ClientMessage, DataSupport, DataType, ErrorCode, FuturesStats, Instrument, Market, MarketInfo,
    OrderBook, ProviderCapabilities, ServedExchanges, Side, StreamKind, StreamMode, Subscription, Ticker, Timeframe,
    Trade, Trades, TsPrecision, TsUs,
};
use crate::market::{Answer, MarketProvider, Registry, StreamRequest, Update};
use crate::time::SECOND;

const UP: u8 = 0;
const DOWN: u8 = 1;
const WITHOUT_THE_SYMBOL: u8 = 2;
const BUSY: u8 = 3;
const WITHOUT_STREAMS: u8 = 4;
const T0: TsUs = 1_800_000_000 * SECOND;
const STEP: Duration = Duration::from_millis(100);

/// Sends something every 100 ms while it is up. Its prices are multiples of its priority.
#[derive(Clone)]
struct Fake(Arc<Inner>);

struct Inner {
    id: &'static str,
    priority: u32,
    capabilities: ProviderCapabilities,
    state: AtomicU8,
    opened: AtomicUsize,
    /// Every trade so far. All fakes of a test see the same ones.
    trades: Arc<Mutex<Vec<Trade>>>,
}

impl Fake {
    fn new(id: &'static str, priority: u32) -> Self {
        Self::sharing(id, priority, Arc::default())
    }

    fn sharing(id: &'static str, priority: u32, trades: Arc<Mutex<Vec<Trade>>>) -> Self {
        let live = DataSupport { fetch: true, stream: Some(StreamMode::Push) };
        let data = [DataType::Ticker, DataType::Orderbook, DataType::Trades].map(|data| (data, live));
        let capabilities = ProviderCapabilities {
            exchanges: ServedExchanges::All,
            markets: vec![Market::Spot],
            data: BTreeMap::from(data),
            trading: false,
        };
        let (state, opened) = (AtomicU8::new(UP), AtomicUsize::new(0));
        Self(Arc::new(Inner { id, priority, capabilities, state, opened, trades }))
    }

    fn set(&self, state: u8) {
        self.0.state.store(state, Ordering::Relaxed);
    }

    fn opened(&self) -> usize {
        self.0.opened.load(Ordering::Relaxed)
    }

    fn check(&self) -> Answer<()> {
        match self.0.state.load(Ordering::Relaxed) {
            UP => Ok(()),
            DOWN => Err(ApiError::new(ErrorCode::UpstreamUnavailable)),
            BUSY => Err(ApiError { retry_after_ms: Some(30_000), ..ApiError::new(ErrorCode::RateLimited) }),
            WITHOUT_STREAMS => Err(ApiError::new(ErrorCode::NotSupported)),
            _ => Err(ApiError::new(ErrorCode::BadSymbol)),
        }
    }

    fn update(&self, request: &StreamRequest, step: u32) -> Update {
        let price = f64::from(self.0.priority);
        let (instrument, ts_precision) = (request.at.clone(), TsPrecision::Us);
        let ts_us = T0 + i64::from(step) * SECOND / 10;
        match request.kind {
            StreamKind::Ticker => Update::Ticker(Ticker {
                instrument,
                ts_us,
                ts_precision,
                bid: None,
                ask: None,
                last: Some(price),
                bid_size: None,
                ask_size: None,
                open_24h: None,
                high_24h: None,
                low_24h: None,
                volume_24h_base: None,
                volume_24h_quote: None,
                change_24h_pct: None,
            }),
            StreamKind::Orderbook => {
                let bids = vec![[price, f64::from(step + 1)], [price / 2.0, 1.0]];
                Update::Book(OrderBook { instrument, ts_us, ts_precision, bids, asks: vec![[price * 2.0, 1.0]] })
            }
            StreamKind::Trades | StreamKind::Candles(_) => {
                let mut trades = self.0.trades.lock().unwrap();
                let id = trades.len();
                let side = if id.is_multiple_of(2) { Side::Buy } else { Side::Sell };
                let ts_us = T0 + id as i64 * SECOND / 10;
                trades.push(Trade { id: id.to_string(), ts_us, price: 100.0, amount: 1.0, side });
                // Exchanges repeat trades too.
                let trades = trades[id.saturating_sub(5)..].to_vec();
                Update::Trades(Trades { instrument, ts_precision, trades })
            }
        }
    }
}

#[async_trait]
impl MarketProvider for Fake {
    fn id(&self) -> &str {
        self.0.id
    }

    fn display_name(&self) -> &str {
        self.0.id
    }

    fn priority(&self) -> u32 {
        self.0.priority
    }

    fn capabilities(&self) -> &ProviderCapabilities {
        &self.0.capabilities
    }

    async fn exchanges(&self) -> Answer<Vec<String>> {
        Ok(Vec::new())
    }

    async fn symbols(&self, _: &str, _: Market) -> Answer<Vec<String>> {
        Ok(Vec::new())
    }

    async fn info(&self, _: &Instrument) -> Answer<Option<MarketInfo>> {
        Ok(None)
    }

    async fn ticker(&self, at: &Instrument) -> Answer<Ticker> {
        match self.update(&StreamRequest { at: at.clone(), kind: StreamKind::Ticker }, 0) {
            Update::Ticker(ticker) => Ok(ticker),
            _ => unreachable!(),
        }
    }

    async fn order_book(&self, _: &Instrument, _: Option<usize>) -> Answer<OrderBook> {
        Err(ApiError::new(ErrorCode::NotSupported))
    }

    async fn trades(&self, _: &Instrument, _: Option<TsUs>, _: Option<usize>) -> Answer<Trades> {
        Err(ApiError::new(ErrorCode::NotSupported))
    }

    async fn candles(&self, _: &Instrument, _: Timeframe, _: Option<TsUs>, _: Option<usize>) -> Answer<Candles> {
        Err(ApiError::new(ErrorCode::NotSupported))
    }

    async fn futures_stats(&self, _: &Instrument) -> Answer<Option<FuturesStats>> {
        Ok(None)
    }

    fn stream<'a>(&'a self, request: &'a StreamRequest) -> Option<BoxStream<'a, Answer<Update>>> {
        self.0.opened.fetch_add(1, Ordering::Relaxed);
        let updates = stream::unfold((interval(STEP), 0), async move |(mut ticks, step)| {
            ticks.tick().await;
            Some((self.check().map(|()| self.update(request, step)), (ticks, step + 1)))
        });
        Some(updates.boxed())
    }
}

fn hub(fakes: &[&Fake]) -> Arc<Hub> {
    let boxed = |fake: &&Fake| -> Box<dyn MarketProvider> { Box::new((*fake).clone()) };
    Hub::new(Arc::new(Registry::new(fakes.iter().map(boxed).collect())))
}

/// A connection without its socket.
struct Peer {
    client: Client,
    out: Outbox,
    frames: Receiver<Frame>,
}

impl Peer {
    fn new(hub: &Arc<Hub>) -> Self {
        let (out, frames) = Outbox::new();
        Self { client: hub.connect(out.clone()), out, frames }
    }

    fn subscribe(&self, id: &str, symbol: &str, channel: &Value) {
        let mut asked = json!({ "exchange": "x", "market": "spot", "symbol": symbol });
        asked.as_object_mut().unwrap().extend(channel.as_object().unwrap().clone());
        let message = json!({ "op": "subscribe", "id": id, "channel": asked }).to_string();
        match ClientMessage::parse(&message) {
            Ok(ClientMessage::Subscribe { id, channel: Subscription::Market(channel) }) => {
                self.client.subscribe(id, channel)
            }
            other => panic!("not a subscribe message: {other:?}"),
        }
    }

    async fn next(&mut self) -> Value {
        match timeout(Duration::from_secs(600), self.frames.recv()).await {
            Ok(Some(Frame::Text(text))) => serde_json::from_str(&text).unwrap(),
            other => panic!("no message: {other:?}"),
        }
    }

    /// The next message that fits; the ones before it are dropped.
    async fn until(&mut self, fits: impl Fn(&Value) -> bool) -> Value {
        for _ in 0..10_000 {
            let message = self.next().await;
            if fits(&message) {
                return message;
            }
        }
        panic!("the message did not come");
    }

    async fn op(&mut self, op: &str) -> Value {
        self.until(|message| message["op"] == op).await
    }
}

fn ticker() -> Value {
    json!({ "type": "ticker" })
}

#[tokio::test(start_paused = true)]
async fn moves_to_the_next_provider_and_back() {
    let (first, second) = (Fake::new("first", 1), Fake::new("second", 2));
    let hub = hub(&[&second, &first]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &ticker());
    let subscribed = peer.op("subscribed").await;
    assert_eq!((&subscribed["id"], &subscribed["provider"]), (&json!("a"), &json!("first")));
    assert_eq!(peer.op("ticker").await["data"]["last"], 1.0);

    first.set(DOWN);
    peer.until(|message| message["data"]["last"] == 2.0).await;
    let failed_over = Instant::now();
    first.set(UP);
    peer.until(|message| message["data"]["last"] == 1.0).await;
    let away = failed_over.elapsed();
    assert!((Duration::from_secs(55)..Duration::from_secs(65)).contains(&away), "{away:?}");
    sleep(Duration::from_secs(5)).await;
    assert_eq!((first.opened(), second.opened()), (2, 1));
}

#[tokio::test(start_paused = true)]
async fn waits_longer_each_time_when_nobody_answers() {
    let only = Fake::new("only", 1);
    only.set(DOWN);
    let hub = hub(&[&only]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &ticker());
    for wait_ms in [1000, 2000, 4000] {
        let status = peer.op("status").await;
        assert_eq!((&status["state"], &status["retry_in_ms"]), (&json!("retrying"), &json!(wait_ms)), "{status}");
        assert_eq!(status["error"]["code"], "UPSTREAM_UNAVAILABLE");
    }
    only.set(UP);
    assert_eq!(peer.op("subscribed").await["provider"], "only");
    peer.op("ticker").await;

    only.set(DOWN);
    let status = peer.op("status").await;
    assert_eq!((&status["state"], &status["retry_in_ms"]), (&json!("retrying"), &json!(1000)), "{status}");
    only.set(UP);
    let status = peer.op("status").await;
    assert_eq!((&status["state"], &status["provider"]), (&json!("live"), &json!("only")), "{status}");
}

#[tokio::test(start_paused = true)]
async fn waits_as_long_as_the_exchange_asks() {
    let only = Fake::new("only", 1);
    only.set(BUSY);
    let hub = hub(&[&only]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &ticker());
    let status = peer.op("status").await;
    assert_eq!(
        (&status["error"]["code"], &status["retry_in_ms"]),
        (&json!("RATE_LIMITED"), &json!(30_000)),
        "{status}"
    );
}

#[tokio::test(start_paused = true)]
async fn asks_for_a_ticker_that_is_not_streamed_every_few_seconds() {
    let only = Fake::new("only", 1);
    only.set(WITHOUT_STREAMS);
    let hub = hub(&[&only]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &ticker());
    let subscribed = peer.op("subscribed").await;
    assert_eq!((&subscribed["transport"], &subscribed["interval_ms"]), (&json!("pull"), &json!(5000)), "{subscribed}");
    peer.op("ticker").await;
    let first = Instant::now();
    peer.op("ticker").await;
    assert_eq!(first.elapsed().as_secs(), 5);
}

#[tokio::test(start_paused = true)]
async fn ends_a_topic_that_nobody_has() {
    let (first, second) = (Fake::new("first", 1), Fake::new("second", 2));
    first.set(WITHOUT_THE_SYMBOL);
    second.set(WITHOUT_THE_SYMBOL);
    let hub = hub(&[&first, &second]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "NO/SUCH", &ticker());
    let error = peer.op("error").await;
    assert_eq!((&error["id"], &error["fatal"]), (&json!("a"), &json!(true)), "{error}");
    assert_eq!(error["error"]["code"], "BAD_SYMBOL");
    assert_eq!((first.opened(), second.opened(), hub.running()), (1, 1, 0));
    // The connection may ask again.
    first.set(UP);
    peer.subscribe("b", "NO/SUCH", &ticker());
    assert_eq!(peer.op("subscribed").await["id"], "b");
}

#[tokio::test(start_paused = true)]
async fn shares_one_upstream_and_stops_it_after_the_last_client() {
    let only = Fake::new("only", 1);
    let hub = hub(&[&only]);
    let (mut one, mut two) = (Peer::new(&hub), Peer::new(&hub));
    one.subscribe("a", "BTC/USDT", &ticker());
    let topic = one.op("subscribed").await["topic"].as_str().unwrap().to_owned();
    two.subscribe("b", "BTC/USDT", &ticker());
    assert_eq!(two.op("subscribed").await["topic"], topic);
    two.op("ticker").await;
    assert_eq!((only.opened(), hub.running()), (1, 1));

    one.client.unsubscribe(&topic);
    one.op("unsubscribed").await;
    assert_eq!(hub.running(), 1);
    one.client.unsubscribe(&topic);
    assert_eq!(one.op("error").await["error"]["code"], "NOT_FOUND");
    drop(two);
    assert_eq!(hub.running(), 0);
}

#[tokio::test(start_paused = true)]
async fn limits_the_topics_of_a_connection() {
    let only = Fake::new("only", 1);
    let hub = hub(&[&only]);
    let mut peer = Peer::new(&hub);
    for n in 0..49 {
        peer.subscribe("in", &format!("C{n}/USDT"), &ticker());
    }
    // One that is not served from here counts too.
    peer.client.reserve("account:1").unwrap();
    assert_eq!(peer.client.reserve("account:1").unwrap_err().code, ErrorCode::Conflict);
    assert_eq!(peer.client.reserve("account:2").unwrap_err().code, ErrorCode::RateLimited);
    peer.subscribe("again", "C0/USDT", &ticker());
    peer.subscribe("over", "C50/USDT", &ticker());
    let again = peer.op("error").await;
    assert_eq!((&again["id"], &again["error"]["code"]), (&json!("again"), &json!("CONFLICT")));
    let over = peer.op("error").await;
    assert_eq!((&over["id"], &over["error"]["code"]), (&json!("over"), &json!("RATE_LIMITED")));
    assert_eq!(hub.running(), 49);
    peer.client.release("account:1");
    peer.client.reserve("account:2").unwrap();
}

#[tokio::test(start_paused = true)]
async fn starts_the_book_again_after_a_change_of_provider() {
    let (first, second) = (Fake::new("first", 1), Fake::new("second", 2));
    let hub = hub(&[&first, &second]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &json!({ "type": "orderbook" }));
    let snapshot = peer.op("book_snapshot").await;
    assert_eq!(snapshot["data"]["bids"], json!([[1.0, 1.0], [0.5, 1.0]]));
    let delta = peer.next().await;
    assert_eq!(delta["op"], "book_delta", "{delta}");
    assert_eq!(delta["data"]["bids"], json!([[1.0, 2.0]]));
    assert_eq!(delta["data"]["asks"], json!([]));

    first.set(DOWN);
    let snapshot = peer.op("book_snapshot").await;
    assert_eq!(snapshot["data"]["bids"], json!([[2.0, 1.0], [1.0, 1.0]]));
}

#[tokio::test(start_paused = true)]
async fn sends_a_trade_once() {
    let trades = Arc::default();
    let (first, second) = (Fake::sharing("first", 1, Arc::clone(&trades)), Fake::sharing("second", 2, trades));
    let hub = hub(&[&first, &second]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &json!({ "type": "trades" }));
    let mut ids = Vec::new();
    while ids.len() < 40 {
        if ids.len() == 20 {
            first.set(DOWN);
        }
        let message = peer.op("trades").await;
        let new = message["data"]["trades"].as_array().unwrap().iter();
        ids.extend(new.map(|trade| trade["id"].as_str().unwrap().parse::<usize>().unwrap()));
    }
    assert_eq!(ids, (0..ids.len()).collect::<Vec<_>>());
}

#[tokio::test(start_paused = true)]
async fn adds_up_footprints() {
    let only = Fake::new("only", 1);
    let hub = hub(&[&only]);
    let mut peer = Peer::new(&hub);
    peer.subscribe("a", "BTC/USDT", &json!({ "type": "footprint", "timeframe": "5s" }));
    let mut volume = BTreeMap::new();
    let mut snapshots = Vec::new();
    while volume.len() < 3 {
        let message = peer.op("footprint").await;
        snapshots.push(message["snapshot"].as_bool().unwrap());
        for bar in message["data"]["bars"].as_array().unwrap() {
            let levels = bar["levels"].as_array().unwrap().iter();
            let total: f64 = levels.map(|level| level[1].as_f64().unwrap() + level[2].as_f64().unwrap()).sum();
            volume.insert(bar["ts_us"].as_i64().unwrap(), total);
        }
    }
    assert!(snapshots[0] && !snapshots[1..].contains(&true), "{snapshots:?}");
    let full: Vec<_> = volume.into_iter().take(2).collect();
    assert_eq!(full, [(T0, 50.0), (T0 + 5 * SECOND, 50.0)]);
    // The footprint and its trades.
    assert_eq!((only.opened(), hub.running()), (1, 2));
}

#[tokio::test(start_paused = true)]
async fn gives_up_on_a_client_that_does_not_read() {
    let only = Fake::new("only", 1);
    let hub = hub(&[&only]);
    let slow = Peer::new(&hub);
    slow.subscribe("a", "BTC/USDT", &ticker());
    assert!(timeout(Duration::from_secs(60), slow.out.overflowed()).await.is_err());
    assert!(timeout(Duration::from_secs(60), slow.out.overflowed()).await.is_ok());
}

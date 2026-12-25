//! Against a stand-in for Bun: a shell that names the port of a server in this process.

use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use serde_json::Value;

use super::*;
use crate::contract::{ErrorCode, Outcome, Reach, Side, TimeInForce};
use crate::host::{Environment, Role};
use crate::keys::ExchangeKeys;
use crate::market::{OpenAccount, OrderRequest, TransferRequest};
use crate::secret::Secret;

struct Ccxt {
    provider: CcxtProvider,
    /// The path and the body of each request.
    asked: Arc<Mutex<Vec<(String, Value)>>>,
}

impl Ccxt {
    async fn answering(answer: impl Fn(&str) -> Response + Clone + Send + Sync + 'static) -> Self {
        let asked: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let log = Arc::clone(&asked);
        let router = Router::new().fallback(async move |uri: Uri, Json(body): Json<Value>| {
            log.lock().unwrap().push((uri.path().to_owned(), body));
            answer(uri.path())
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, router).await });
        let ready = format!("read token; echo '@profitmaker-host {{\"port\":{port}}}'; read end");
        Self { provider: provider(&ready), asked }
    }

    fn asked(&self) -> (String, Value) {
        let mut asked = self.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "one request, never sent again");
        asked.remove(0)
    }
}

fn provider(script: &str) -> CcxtProvider {
    let mut environment = Environment::default();
    environment.set("PATH", std::env::var("PATH").unwrap());
    let args = vec!["-c".into(), script.into()];
    CcxtProvider::new(Program { role: Role::Exchanges, path: "sh".into(), args, environment }, Duration::from_secs(600))
}

fn at() -> Instrument {
    Instrument { exchange: "bitvavo".into(), market: Market::Spot, symbol: "BTC/EUR".into() }
}

fn account() -> OpenAccount {
    let keys = ExchangeKeys::new(Secret::from("key"), Secret::from("secret"), None).unwrap();
    OpenAccount { id: "server:1".into(), exchange: "bitvavo".into(), keys }
}

fn order() -> OrderRequest {
    OrderRequest {
        market: Market::Spot,
        symbol: "BTC/EUR".into(),
        side: Side::Buy,
        amount: 0.5,
        price: Some(100.0),
        reduce_only: false,
        post_only: true,
        time_in_force: Some(TimeInForce::Gtc),
        client_order_id: Some("mine".into()),
        trigger: Some((90.0, Reach::Below)),
        take_profit: Some(120.0),
        stop_loss: None,
        leverage: None,
    }
}

fn refusal(status: StatusCode, error: Value) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

/// Leaves out what is not set, the way the process reads it.
fn without_nulls(value: Value) -> Value {
    match value {
        Value::Object(fields) => {
            let set = fields.into_iter().filter(|(_, value)| !value.is_null());
            Value::Object(set.map(|(name, value)| (name, without_nulls(value))).collect())
        }
        other => other,
    }
}

#[tokio::test]
async fn it_serves_the_exchanges_without_a_typed_connector() {
    // Nothing runs for the list: a page that opens must not start Bun.
    let provider = provider("exit 1");
    let served = provider.exchanges().await.unwrap();
    for id in ["bitvavo", "binanceus", "okxus", "coinbase"] {
        assert!(served.iter().any(|served| served == id), "{id}");
        assert!(provider.capabilities().exchanges.includes(id), "{id}");
    }
    for id in ["binance", "binanceusdm", "bybit", "gate", "kraken", "krakenfutures", "nowhere"] {
        assert!(!provider.capabilities().exchanges.includes(id), "{id}");
    }
}

#[tokio::test]
async fn a_question_goes_to_the_process_and_its_answer_comes_back() {
    let book = json!({
        "exchange": "bitvavo", "market": "spot", "symbol": "BTC/EUR",
        "ts_us": 5, "ts_precision": "ms", "bids": [[99.0, 1.0]], "asks": [[101.0, 2.0]],
    });
    let ccxt = Ccxt::answering(move |_| Json(book.clone()).into_response()).await;
    let book = ccxt.provider.order_book(&at(), Some(20)).await.unwrap();
    assert_eq!((book.bids, book.asks), (vec![[99.0, 1.0]], vec![[101.0, 2.0]]));
    let asked = json!({ "exchange": "bitvavo", "market": "spot", "symbol": "BTC/EUR", "limit": 20 });
    assert_eq!(ccxt.asked(), ("/exchanges/orderBook".to_owned(), asked));
}

#[tokio::test]
async fn an_unknown_symbol_is_nothing() {
    let ccxt = Ccxt::answering(|_| Json(Value::Null).into_response()).await;
    assert!(ccxt.provider.info(&at()).await.unwrap().is_none());
}

#[tokio::test]
async fn an_error_of_the_exchange_stays_as_it_is() {
    let error = json!({ "code": "RATE_LIMITED", "message": "Slow down.", "retryable": true, "retry_after_ms": 900 });
    let ccxt = Ccxt::answering(move |_| refusal(StatusCode::TOO_MANY_REQUESTS, error.clone())).await;
    let error = ccxt.provider.ticker(&at()).await.unwrap_err();
    assert_eq!((error.code, error.message.as_str()), (ErrorCode::RateLimited, "Slow down."));
    assert_eq!(error.retry_after_ms, Some(900));
}

#[tokio::test]
async fn a_stream_is_read_line_by_line() {
    let trades = json!({
        "exchange": "bitvavo", "market": "spot", "symbol": "BTC/EUR", "ts_precision": "ms",
        "trades": [{ "id": "1", "ts_us": 5, "price": 100.0, "amount": 0.5, "side": "buy" }],
    });
    let lost = json!({ "code": "UPSTREAM_UNAVAILABLE", "message": "The socket closed.", "retryable": true });
    let lines = [json!({ "type": "trades", "data": trades }), json!({ "type": "error", "data": lost })];
    let text = lines.map(|line| format!("{line}\n")).concat();
    let ccxt = Ccxt::answering(move |_| {
        // Cut anywhere, also inside a line.
        let parts: Vec<Bytes> = text.as_bytes().chunks(7).map(Bytes::copy_from_slice).collect();
        Body::from_stream(stream::iter(parts.into_iter().map(Ok::<_, Infallible>))).into_response()
    })
    .await;

    let request = StreamRequest { at: at(), kind: StreamKind::Trades };
    let updates: Vec<_> = ccxt.provider.stream(&request).unwrap().collect().await;
    let [Ok(Update::Trades(trades)), Err(error)] = updates.as_slice() else { panic!("{updates:?}") };
    assert_eq!(trades.trades[0].price, 100.0);
    assert_eq!(error.message, "The socket closed.");
    let (path, asked) = ccxt.asked();
    assert_eq!((path.as_str(), &asked["type"]), ("/exchanges/stream", &json!("trades")));
}

#[tokio::test]
async fn a_stream_the_exchange_does_not_have_is_refused_at_once() {
    let error = json!({ "code": "NOT_SUPPORTED", "message": "No.", "retryable": false });
    let ccxt = Ccxt::answering(move |_| refusal(StatusCode::NOT_IMPLEMENTED, error.clone())).await;
    let request = StreamRequest { at: at(), kind: StreamKind::Candles(Timeframe::M1) };
    let updates: Vec<_> = ccxt.provider.stream(&request).unwrap().collect().await;
    let [Err(error)] = updates.as_slice() else { panic!("{updates:?}") };
    assert_eq!(error.code, ErrorCode::NotSupported);
    assert_eq!(ccxt.asked().1["timeframe"], "1m");
}

#[tokio::test]
async fn an_order_brings_the_account_along() {
    let error = json!({ "code": "INSUFFICIENT_FUNDS", "message": "Too little.", "retryable": false });
    let ccxt = Ccxt::answering(move |_| refusal(StatusCode::UNPROCESSABLE_ENTITY, error.clone())).await;
    let error = ccxt.provider.place(&account(), &order()).await.unwrap_err();
    assert_eq!((error.code, error.outcome), (ErrorCode::InsufficientFunds, None));

    let (path, body) = ccxt.asked();
    assert_eq!(path, "/exchanges/placeOrder");
    let asked = json!({
        "exchange": "bitvavo",
        "market": "spot",
        "accountId": "server:1",
        "config": { "exchangeId": "bitvavo", "marketType": "spot", "apiKey": "key", "secret": "secret" },
        "order": {
            "symbol": "BTC/EUR",
            "side": "buy",
            "type": "limit",
            "amount": 0.5,
            "price": 100.0,
            "post_only": true,
            "time_in_force": "GTC",
            "client_order_id": "mine",
            "trigger_price": 90.0,
            "trigger_when": "below",
            "take_profit": { "trigger_price": 120.0 },
        },
    });
    assert_eq!(without_nulls(body), asked);
}

#[tokio::test]
async fn nobody_knows_what_became_of_an_order_without_an_answer() {
    // The connection breaks after the request arrived.
    let ccxt = Ccxt::answering(|_| panic!("the process ends")).await;
    let error = ccxt.provider.place(&account(), &order()).await.unwrap_err();
    assert_eq!((error.outcome, error.retryable), (Some(Outcome::Unknown), false));
    assert!(error.message.contains("The order may still have been placed"), "{}", error.message);
    ccxt.asked();

    let transfer = TransferRequest { currency: "EUR".into(), amount: 1.0, from: "a".into(), to: "b".into() };
    let error = ccxt.provider.transfer(&account(), &transfer).await.unwrap_err();
    assert_eq!((error.outcome, error.retryable), (Some(Outcome::Unknown), false));
    assert!(error.message.contains("The funds may still have moved"), "{}", error.message);
}

#[tokio::test]
async fn an_order_is_not_in_doubt_when_there_was_nobody_to_take_it() {
    let error = provider("exit 1").place(&account(), &order()).await.unwrap_err();
    assert_eq!((error.code, error.outcome), (ErrorCode::UpstreamUnavailable, None));
}

#[tokio::test]
async fn a_lost_question_may_be_asked_again() {
    let ccxt = Ccxt::answering(|_| panic!("the process ends")).await;
    let error = ccxt.provider.ticker(&at()).await.unwrap_err();
    assert_eq!((error.code, error.outcome, error.retryable), (ErrorCode::UpstreamUnavailable, None, true));
}

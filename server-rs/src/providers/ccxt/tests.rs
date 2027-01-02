//! Against a stand-in for Bun: a shell that names the port of a server in this process.

use std::convert::Infallible;
use std::sync::Mutex;

use axum::body::{Body, Bytes};
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use futures_util::{StreamExt, stream};
use serde_json::{Value, json};

use super::*;
use crate::contract::{ErrorCode, Instrument, Outcome, Reach, Side, StreamKind, TimeInForce, Timeframe};
use crate::host::{Environment, Role};
use crate::keys::ExchangeKeys;
use crate::market::{
    AccountReader, HistoryQuery, MarketProvider, OpenAccount, OrderRequest, Pick, Registry, StreamRequest, Trader,
    TransferRequest, Update,
};
use crate::providers::{KucoinPartners, TradersdkProvider};
use crate::secret::Secret;

struct Ccxt {
    provider: HostedProvider,
    accounts: CcxtAccounts,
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
        let (provider, accounts) = started_by(&ready);
        Self { provider, accounts, asked }
    }

    fn asked(&self) -> (String, Value) {
        let mut asked = self.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "one request, never sent again");
        asked.remove(0)
    }
}

fn started_by(script: &str) -> (HostedProvider, CcxtAccounts) {
    let mut environment = Environment::default();
    environment.set("PATH", std::env::var("PATH").unwrap());
    let args = vec!["-c".into(), script.into()];
    ccxt(Program { role: Role::Exchanges, path: "sh".into(), args, environment }, Duration::from_secs(600))
}

fn at() -> Instrument {
    Instrument { exchange: "bitvavo".into(), market: Market::Spot, symbol: "BTC/EUR".into() }
}

fn account() -> OpenAccount {
    account_on("bitvavo")
}

fn account_on(exchange: &str) -> OpenAccount {
    let keys = ExchangeKeys::new(Secret::from("key"), Secret::from("secret"), None).unwrap();
    OpenAccount { id: "server:1".into(), exchange: exchange.into(), keys }
}

fn of(market: Market) -> HistoryQuery {
    HistoryQuery { market, symbol: None, since_us: None, limit: None }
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
    let (provider, _) = started_by("exit 1");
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
    let error = ccxt.provider.trader().unwrap().place(&account(), &order()).await.unwrap_err();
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
    let error = ccxt.provider.trader().unwrap().place(&account(), &order()).await.unwrap_err();
    assert_eq!((error.outcome, error.retryable), (Some(Outcome::Unknown), false));
    assert!(error.message.contains("The order may still have been placed"), "{}", error.message);
    ccxt.asked();

    let transfer =
        TransferRequest { currency: "EUR".into(), amount: 1.0, from: "a".into(), to: "b".into(), symbol: None };
    let error = ccxt.provider.trader().unwrap().transfer(&account(), &transfer).await.unwrap_err();
    assert_eq!((error.outcome, error.retryable), (Some(Outcome::Unknown), false));
    assert!(error.message.contains("The funds may still have moved"), "{}", error.message);
}

#[tokio::test]
async fn an_order_is_not_in_doubt_when_there_was_nobody_to_take_it() {
    let error = started_by("exit 1").0.trader().unwrap().place(&account(), &order()).await.unwrap_err();
    assert_eq!((error.code, error.outcome), (ErrorCode::UpstreamUnavailable, None));
}

#[tokio::test]
async fn a_lost_question_may_be_asked_again() {
    let ccxt = Ccxt::answering(|_| panic!("the process ends")).await;
    let error = ccxt.provider.ticker(&at()).await.unwrap_err();
    assert_eq!((error.code, error.outcome, error.retryable), (ErrorCode::UpstreamUnavailable, None, true));
}

#[test]
fn an_exchange_of_the_library_asks_ccxt_for_account_data_only() {
    let (ccxt, accounts) = started_by("exit 1");
    let registry = Registry::new(vec![
        Arc::new(accounts),
        Arc::new(TradersdkProvider::new(KucoinPartners::default())),
        Arc::new(ccxt),
    ]);
    let asked = |exchange, data| {
        let pick = Pick { exchange, market: Market::Futures, data, pinned: None, live: false };
        registry.now().candidates(&pick).unwrap().iter().map(|provider| provider.id().to_owned()).collect::<Vec<_>>()
    };
    assert_eq!(asked("bybit", Some(DataType::Ledger)), ["ccxt-accounts"]);
    assert_eq!(asked("bybit", Some(DataType::Transfers)), ["ccxt-accounts"]);
    assert_eq!(asked("bybit", Some(DataType::Leverage)), ["ccxt-accounts", "tradersdk"]);
    for data in [None, Some(DataType::Ticker), Some(DataType::Orders), Some(DataType::Positions)] {
        assert_eq!(asked("bybit", data), ["tradersdk"], "{data:?}");
    }
    assert_eq!(asked("binanceus", Some(DataType::Ledger)), ["ccxt"]);
}

#[tokio::test]
async fn ccxt_gets_its_own_name_of_the_exchange_and_the_account_keeps_its_own() {
    let leverages = json!({ "account_id": "server:1", "exchange": "krakenfutures", "leverages": [] });
    let ccxt = Ccxt::answering(move |_| Json(leverages.clone()).into_response()).await;
    let leverages = ccxt.accounts.leverages(&account_on("kraken"), None, true).await.unwrap();
    assert_eq!(leverages.exchange, "kraken");
    let (path, body) = ccxt.asked();
    assert_eq!(path, "/exchanges/leverages");
    assert_eq!((&body["exchange"], &body["config"]["exchangeId"]), (&json!("krakenfutures"), &json!("krakenfutures")));

    let ledger = json!({ "account_id": "server:1", "exchange": "gate", "entries": [] });
    let ccxt = Ccxt::answering(move |_| Json(ledger.clone()).into_response()).await;
    let ledger = ccxt.accounts.ledger(&account_on("gateio"), &of(Market::Spot), None, None).await.unwrap();
    assert_eq!(ledger.exchange, "gateio");
    assert_eq!(ccxt.asked().1["exchange"], "gate");
}

#[test]
fn a_margin_order_is_not_taken_on_any_real_exchange() {
    let (ccxt, accounts) = started_by("exit 1");
    let library = TradersdkProvider::new(KucoinPartners::default());
    let lineup = Registry::new(vec![Arc::new(ccxt), Arc::new(accounts), Arc::new(library)]).now();
    for exchange in ["bitvavo", "binance"] {
        let trader = lineup.trader(exchange, Market::Margin).expect(exchange);
        let error = trader.accepts(exchange, Market::Margin).unwrap_err();
        assert_eq!(error.code, ErrorCode::NotSupported, "{}", error.message);
        assert!(trader.accepts(exchange, Market::Spot).is_ok(), "{exchange}");
    }
}

#[tokio::test]
async fn what_ccxt_cannot_do_is_known_without_starting_it() {
    let (_, provider) = started_by("exit 1");
    let wallets = provider.transfer_wallets(&account_on("kraken")).await.unwrap();
    assert_eq!((wallets.supported, wallets.exchange.as_str()), (false, "kraken"));
    let transfer =
        TransferRequest { currency: "USDT".into(), amount: 1.0, from: "a".into(), to: "b".into(), symbol: None };
    let refused = [
        provider.ledger(&account_on("bitflyer"), &of(Market::Spot), None, None).await.unwrap_err(),
        provider.leverages(&account_on("upbit"), None, false).await.unwrap_err(),
        provider.transfer_balances(&account_on("kraken"), "spot", None).await.unwrap_err(),
        provider.transfer(&account_on("kraken"), &transfer).await.unwrap_err(),
    ];
    for error in refused {
        assert_eq!(error.code, ErrorCode::NotSupported, "{}", error.message);
    }
    // Asked where it can, it does not start here.
    let error = provider.ledger(&account_on("bybit"), &of(Market::Spot), None, None).await.unwrap_err();
    assert_eq!(error.code, ErrorCode::UpstreamUnavailable);
}

#[tokio::test]
async fn a_transfer_is_sent_once_on_an_exchange_of_the_library_too() {
    let ccxt = Ccxt::answering(|_| panic!("the process ends")).await;
    let transfer =
        TransferRequest { currency: "USDT".into(), amount: 1.0, from: "spot".into(), to: "swap".into(), symbol: None };
    let error = ccxt.accounts.transfer(&account_on("okx"), &transfer).await.unwrap_err();
    assert_eq!((error.outcome, error.retryable), (Some(Outcome::Unknown), false));
    assert_eq!(ccxt.asked().0, "/exchanges/transfer");
}

#[tokio::test]
async fn the_name_of_a_sub_account_goes_along() {
    let ccxt = Ccxt::answering(|_| refusal(StatusCode::BAD_REQUEST, json!({ "code": "BAD_REQUEST" }))).await;
    let mut account = account_on("cex");
    account.keys = account.keys.with_sub_account(Some("desk".into()));
    assert!(ccxt.provider.trader().unwrap().place(&account, &order()).await.is_err());
    let config = json!({
        "exchangeId": "cex", "marketType": "spot", "apiKey": "key", "secret": "secret", "subAccount": "desk",
    });
    assert_eq!(without_nulls(ccxt.asked().1)["config"], config);
}

#[tokio::test]
async fn isolated_margin_symbol_and_wallet_metadata_cross_the_ccxt_bridge() {
    let account = account_on("binance");

    let balances = json!({
        "account_id": "server:1",
        "exchange": "binance",
        "wallet": "isolated",
        "ts_us": 5,
        "ts_precision": "ms",
        "balances": [],
    });
    let ccxt = Ccxt::answering(move |_| Json(balances.clone()).into_response()).await;
    ccxt.provider
        .accounts()
        .unwrap()
        .balances(&account, Market::Margin, Some("isolated"), Some("BTC/USDT"))
        .await
        .unwrap();
    let (path, body) = ccxt.asked();
    assert_eq!(path, "/exchanges/balances");
    assert_eq!((&body["wallet"], &body["symbol"]), (&json!("isolated"), &json!("BTC/USDT")));

    let transfer_balances =
        json!({ "account_id": "server:1", "wallet": "isolated", "symbol": "BTC/USDT", "balances": [] });
    let ccxt = Ccxt::answering(move |_| Json(transfer_balances.clone()).into_response()).await;
    let held =
        ccxt.provider.accounts().unwrap().transfer_balances(&account, "isolated", Some("BTC/USDT")).await.unwrap();
    assert_eq!(held.symbol.as_deref(), Some("BTC/USDT"));
    let (path, body) = ccxt.asked();
    assert_eq!(path, "/exchanges/transferBalances");
    assert_eq!((&body["wallet"], &body["symbol"]), (&json!("isolated"), &json!("BTC/USDT")));

    let transfer_result = json!({
        "account_id": "server:1",
        "transfer": {
            "id": "t1",
            "status": "ok",
            "currency": "USDT",
            "amount": 25.0,
            "from": "spot",
            "to": "isolated",
            "symbol": "BTC/USDT",
            "ts_us": 5,
        },
    });
    let ccxt = Ccxt::answering(move |_| Json(transfer_result.clone()).into_response()).await;
    let request = TransferRequest {
        currency: "USDT".into(),
        amount: 25.0,
        from: "spot".into(),
        to: "isolated".into(),
        symbol: Some("BTC/USDT".into()),
    };
    let moved = ccxt.provider.trader().unwrap().transfer(&account, &request).await.unwrap();
    assert_eq!(moved.symbol.as_deref(), Some("BTC/USDT"));
    let (path, body) = ccxt.asked();
    assert_eq!(path, "/exchanges/transfer");
    assert_eq!(body["symbol"], json!("BTC/USDT"));

    let wallets = json!({
        "account_id": "server:1",
        "exchange": "binance",
        "supported": true,
        "wallets": [
            { "id": "spot", "label": "Spot" },
            { "id": "isolated", "label": "Isolated margin", "needs_symbol": true },
        ],
    });
    let ccxt = Ccxt::answering(move |_| Json(wallets.clone()).into_response()).await;
    let listed = ccxt.provider.accounts().unwrap().transfer_wallets(&account).await.unwrap();
    assert_eq!(listed.wallets[0].needs_symbol, None);
    assert_eq!(listed.wallets[1].needs_symbol, Some(true));
    assert_eq!(ccxt.asked().0, "/exchanges/transferWallets");
}

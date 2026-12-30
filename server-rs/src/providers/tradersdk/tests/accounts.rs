//! Accounts on an exchange that holds what a test tells it.

use super::*;
use crate::contract::{LeverageMarketType, LiquidityRole, OrderStatus, PositionSide};
use crate::market::{AccountReader, HistoryQuery, OpenAccount};

const SWAP: &str = "BTC/USDT:USDT";
const INVERSE: &str = "BTC/USD:BTC";

#[derive(Default)]
pub struct Books {
    pub assets: Vec<sdk::AssetBalance>,
    pub held: Vec<sdk::Position>,
    pub open: Vec<sdk::Order>,
    pub finished: Vec<sdk::Order>,
    pub fills: Vec<sdk::Fill>,
    /// How it refuses a question that names no symbol.
    pub one_symbol: Option<ErrorKind>,
    /// The questions, in order.
    pub asked: Mutex<Vec<String>>,
}

impl Books {
    pub fn ask(&self, what: &str, symbol: Option<&str>) -> ExchangeResult<()> {
        self.asked.lock().unwrap().push(format!("{what} {}", symbol.unwrap_or("all")));
        match self.one_symbol {
            Some(kind) if symbol.is_none() => Err(ExchangeError::new(kind, "htx", "a symbol is needed")),
            _ => Ok(()),
        }
    }

    pub fn balances(&self, market: MarketType) -> sdk::Balances {
        self.asked.lock().unwrap().push(format!("balances {market:?}"));
        sdk::Balances { assets: self.assets.clone(), ..sdk::Balances::default() }
    }

    pub fn positions(&self, symbol: Option<&str>) -> Vec<sdk::Position> {
        self.asked.lock().unwrap().push(format!("positions {}", symbol.unwrap_or("all")));
        self.held.iter().filter(|held| symbol.is_none_or(|symbol| held.symbol == symbol)).cloned().collect()
    }
}

fn with(account: Books) -> (TradersdkProvider, Arc<Script>) {
    provider(Script { account, ..Script::default() })
}

pub fn account_with(id: &str, key: &str) -> OpenAccount {
    let keys = ExchangeKeys::new(key.into(), "the-secret".into(), None).unwrap();
    OpenAccount { id: id.to_owned(), exchange: "binance".to_owned(), keys }
}

fn account(key: &str) -> OpenAccount {
    account_with(&format!("account of {key}"), key)
}

fn query(market: Market) -> HistoryQuery {
    HistoryQuery { market, symbol: None, since_us: None, limit: None }
}

fn asset(name: &str, total: &str, available: &str) -> sdk::AssetBalance {
    sdk::AssetBalance { asset: name.to_owned(), total: dec(total), available: dec(available) }
}

fn position(symbol: &str, side: sdk::PositionSide, quantity: &str) -> sdk::Position {
    sdk::Position {
        symbol: symbol.to_owned(),
        side,
        quantity: dec(quantity),
        entry_price: Some(dec("40000")),
        mark_price: Some(dec("50000")),
        liquidation_price: Some(Decimal::ZERO),
        leverage: Some(dec("10")),
        margin_mode: Some(sdk::MarginMode::Cross),
        margin: None,
        unrealized_pnl: Some(dec("-1.5")),
        hedged: false,
        updated_us: Some(T0),
    }
}

pub fn order(id: &str, status: sdk::OrderStatus, created_us: i64) -> sdk::Order {
    let mut order = sdk::Order::new(id, "BTC/USDT", OrderSide::Buy, status, "as the exchange says");
    order.order_type = Some(sdk::OrderType::Limit);
    order.price = Some(dec("50000"));
    order.quantity = Some(dec("0.5"));
    order.created_us = Some(created_us);
    order
}

fn fill(id: &str, ts_us: i64) -> sdk::Fill {
    sdk::Fill {
        fill_id: id.to_owned(),
        order_id: String::new(),
        client_order_id: None,
        symbol: "BTC/USDT".to_owned(),
        side: OrderSide::Sell,
        price: dec("50000"),
        quantity: dec("0.1"),
        fee: Some(sdk::Fee { amount: dec("5"), asset: "USDT".to_owned() }),
        is_maker: Some(true),
        ts_us,
    }
}

#[tokio::test]
async fn balances_are_sorted_and_without_the_empty_ones() {
    let assets = vec![asset("USDT", "100", "60"), asset("ETH", "0", "0"), asset("BTC", "1", "1")];
    let (provider, script) = with(Books { assets, ..Books::default() });
    let balances = provider.balances(&account("k1"), Market::Spot, None, None).await.unwrap().balances;
    let read: Vec<_> = balances.iter().map(|one| (one.currency.as_str(), one.free, one.used, one.total)).collect();
    assert_eq!(read, [("BTC", Some(1.0), Some(0.0), Some(1.0)), ("USDT", Some(60.0), Some(40.0), Some(100.0))]);
    // The name of the wallet decides, and it comes back as it was asked.
    let futures = provider.balances(&account("k1"), Market::Spot, Some("swap"), None).await.unwrap();
    assert_eq!(futures.wallet.as_deref(), Some("swap"));
    assert_eq!(*script.account.asked.lock().unwrap(), ["balances Spot", "balances Swap"]);
    let earn = provider.balances(&account("k1"), Market::Spot, Some("earn"), None).await.unwrap_err();
    assert_eq!(earn.code, ErrorCode::NotSupported);
}

#[tokio::test]
async fn an_adapter_belongs_to_the_keys_it_signs_with() {
    let (provider, script) = with(Books::default());
    for key in ["k1", "k1", "k2", "k1"] {
        provider.balances(&account(key), Market::Spot, None, None).await.unwrap();
    }
    provider.positions(&account("k1"), Market::Futures, None).await.unwrap();
    // Public data is read without anybody's keys.
    provider.leverage_markets(&account("k1"), None).await.unwrap();
    let connected: Vec<_> = script.connected.lock().unwrap().clone();
    assert_eq!(connected, [Some("k1".to_owned()), Some("k2".to_owned()), Some("k1".to_owned()), None]);
}

#[tokio::test]
async fn new_keys_of_an_account_replace_the_adapter_with_the_old_ones() {
    let (provider, script) = with(Books::default());
    for key in ["old", "new", "new", "old"] {
        provider.balances(&account_with("a1", key), Market::Spot, None, None).await.unwrap();
    }
    let connected: Vec<_> = script.connected.lock().unwrap().iter().flatten().cloned().collect();
    assert_eq!(connected, ["old", "new", "old"]);
}

#[tokio::test]
async fn adapters_do_not_pile_up() {
    let (provider, script) = with(Books::default());
    for n in 0..40 {
        provider.balances(&account(&format!("k{n}")), Market::Spot, None, None).await.unwrap();
    }
    provider.balances(&account("k39"), Market::Spot, None, None).await.unwrap();
    assert_eq!(script.connected.lock().unwrap().len(), 40);
    provider.balances(&account("k0"), Market::Spot, None, None).await.unwrap();
    assert_eq!(script.connected.lock().unwrap().len(), 41);
}

#[tokio::test]
async fn an_order_that_ends_between_two_questions_is_there_once() {
    let open = vec![order("new", sdk::OrderStatus::New, T0 + 3), order("both", sdk::OrderStatus::New, T0 + 1)];
    let mut done = order("both", sdk::OrderStatus::Filled, T0 + 1);
    (done.filled, done.avg_price) = (dec("0.5"), Some(dec("49000")));
    let finished = vec![order("old", sdk::OrderStatus::Cancelled, T0), done];
    let (provider, script) = with(Books { open, finished, ..Books::default() });
    let account = account("k1");

    let orders = provider.orders(&account, &query(Market::Spot), false).await.unwrap().orders;
    let read: Vec<_> = orders.iter().map(|one| (one.id.as_str(), one.status, one.cost, one.remaining)).collect();
    let both = ("both", OrderStatus::Closed, Some(24500.0), Some(0.0));
    let old = ("old", OrderStatus::Canceled, Some(0.0), Some(0.5));
    assert_eq!(read, [old, both, ("new", OrderStatus::Open, Some(0.0), Some(0.5))]);
    // The other way round it would be in neither list.
    assert_eq!(*script.account.asked.lock().unwrap(), ["open all", "history all"]);

    let ids = async |since_us, limit, open_only| {
        let query = HistoryQuery { since_us, limit, ..query(Market::Spot) };
        let orders = provider.orders(&account, &query, open_only).await.unwrap().orders;
        orders.into_iter().map(|one| one.id).collect::<Vec<_>>()
    };
    assert_eq!(ids(None, Some(2), false).await, ["both", "new"]);
    assert_eq!(ids(Some(T0), Some(2), false).await, ["old", "both"]);
    assert_eq!(ids(Some(T0 + 2), None, true).await, ["new"]);
}

#[tokio::test]
async fn an_order_keeps_its_rules_and_loses_what_is_not_there() {
    let mut stop = order("stop", sdk::OrderStatus::New, 0);
    stop.order_type = Some(sdk::OrderType::StopMarket);
    (stop.price, stop.trigger_price) = (Some(Decimal::ZERO), Some(dec("45000")));
    (stop.time_in_force, stop.reduce_only) = (Some(sdk::TimeInForce::GTC), true);
    stop.updated_us = Some(T0);
    let mut maker = order("maker", sdk::OrderStatus::New, T0 + 1);
    maker.time_in_force = Some(sdk::TimeInForce::GTX);
    // An order for a sum of money, with nothing filled yet.
    (maker.quantity, maker.client_order_id) = (None, Some(String::new()));
    let (provider, _) = with(Books { open: vec![stop, maker], ..Books::default() });
    let orders = provider.orders(&account("k1"), &query(Market::Spot), true).await.unwrap().orders;
    let maker = orders.iter().find(|one| one.id == "maker").unwrap();
    let stop = orders.iter().find(|one| one.id == "stop").unwrap();
    assert_eq!((stop.kind.as_str(), stop.price, stop.trigger_price), ("market", None, Some(45000.0)));
    assert_eq!(
        (stop.reduce_only, stop.post_only, stop.time_in_force.as_deref()),
        (Some(true), Some(false), Some("GTC"))
    );
    assert_eq!(
        (maker.kind.as_str(), maker.post_only, maker.time_in_force.as_deref()),
        ("limit", Some(true), Some("PO"))
    );
    assert_eq!((maker.amount, maker.remaining, maker.client_order_id.as_deref()), (0.0, None, None));
}

#[tokio::test]
async fn an_exchange_that_wants_a_symbol_says_so() {
    for kind in [ErrorKind::Unsupported, ErrorKind::InvalidOrder] {
        let (provider, _) = with(Books { one_symbol: Some(kind), fills: vec![fill("f1", T0)], ..Books::default() });
        let error = provider.my_trades(&account("k1"), &query(Market::Spot)).await.unwrap_err();
        assert_eq!(error.code, ErrorCode::BadRequest);
        assert_eq!(error.message, "binance lists trades of one symbol at a time: name the symbol");
        let asked = HistoryQuery { symbol: Some("BTC/USDT".to_owned()), ..query(Market::Spot) };
        assert_eq!(provider.my_trades(&account("k1"), &asked).await.unwrap().trades.len(), 1);
    }
}

#[tokio::test]
async fn trades_are_in_the_order_they_happened() {
    let (provider, _) = with(Books { fills: vec![fill("f2", T0 + 2), fill("f1", T0 + 1)], ..Books::default() });
    let trades = provider.my_trades(&account("k1"), &query(Market::Spot)).await.unwrap().trades;
    assert_eq!(trades.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["f1", "f2"]);
    let first = &trades[0];
    assert_eq!((first.cost, first.order_id.as_deref()), (Some(5000.0), None));
    assert_eq!((first.taker_or_maker, first.ts_precision), (Some(LiquidityRole::Maker), TsPrecision::Us));
    assert_eq!(first.fee.as_ref().map(|fee| (fee.currency.as_str(), fee.cost)), Some(("USDT", 5.0)));
}

#[tokio::test]
async fn the_value_of_a_position_follows_the_kind_of_its_contract() {
    let held = vec![
        position(SWAP, sdk::PositionSide::Short, "-0.2"),
        position(INVERSE, sdk::PositionSide::Long, "1000"),
        position("ETH/USDT:USDT", sdk::PositionSide::Long, "0"),
    ];
    let (provider, script) = with(Books { held, ..Books::default() });
    let account = account("k1");
    let positions = provider.positions(&account, Market::Futures, None).await.unwrap().positions;
    assert_eq!(positions.len(), 2);
    let (linear, inverse) = (&positions[0], &positions[1]);
    assert_eq!((linear.side, linear.contracts, linear.notional), (PositionSide::Short, 0.2, Some(10000.0)));
    assert_eq!((linear.liquidation_price, linear.unrealized_pnl), (None, Some(-1.5)));
    assert_eq!((inverse.contracts, inverse.notional), (1000.0, Some(0.02)));

    let symbols = |names: &[&str]| names.iter().map(|&name| name.to_owned()).collect::<Vec<_>>();
    let one = provider.positions(&account, Market::Futures, Some(&symbols(&[SWAP]))).await.unwrap();
    assert_eq!(one.positions.len(), 1);
    let two = provider.positions(&account, Market::Futures, Some(&symbols(&[SWAP, "XRP/USDT:USDT"]))).await.unwrap();
    assert_eq!(two.positions.len(), 1);
    let asked = script.account.asked.lock().unwrap();
    assert_eq!(*asked, ["positions all", "positions BTC/USDT:USDT", "positions all"]);
}

#[tokio::test]
async fn a_long_and_a_short_held_at_once_have_a_leverage_each() {
    let mut long = position(SWAP, sdk::PositionSide::Long, "1");
    let mut short = position(SWAP, sdk::PositionSide::Short, "1");
    (long.hedged, short.hedged, short.leverage) = (true, true, Some(dec("5")));
    let mut unknown = position("ETH/USDT:USDT", sdk::PositionSide::Long, "1");
    unknown.leverage = None;
    let held = vec![short, long, unknown, position(INVERSE, sdk::PositionSide::Long, "100")];
    let (provider, _) = with(Books { held, ..Books::default() });
    let leverages = provider.leverages(&account("k1"), None, false).await.unwrap().leverages;
    let read: Vec<_> = leverages
        .iter()
        .map(|one| (one.symbol.as_str(), one.leverage, one.long_leverage, one.short_leverage))
        .collect();
    assert_eq!(read, [(INVERSE, Some(10.0), None, None), (SWAP, None, Some(10.0), Some(5.0))]);
}

#[tokio::test]
async fn lists_the_contracts_that_have_a_leverage() {
    let (provider, _) = with(Books::default());
    let account = account("k1");
    let futures = provider.leverage_markets(&account, Some(LeverageMarketType::Future)).await.unwrap();
    assert!(futures.markets.is_empty());
    let swaps = provider.leverage_markets(&account, Some(LeverageMarketType::Swap)).await.unwrap().markets;
    assert!(swaps.len() == 3 && swaps.is_sorted_by(|a, b| a.symbol < b.symbol));
}

#[tokio::test]
async fn a_margin_account_is_not_read_from_the_spot_account() {
    let (provider, script) = with(Books::default());
    let (account, query) = (account("k1"), query(Market::Margin));
    let orders = "binance does not support reading margin orders yet.";
    let refused = [
        (
            provider.balances(&account, Market::Margin, None, None).await.err(),
            "binance does not support reading margin balances yet.",
        ),
        (provider.orders(&account, &query, true).await.err(), orders),
        (provider.orders(&account, &query, false).await.err(), orders),
        (provider.orders_now(&account, &query, &HashMap::new()).await.err(), orders),
        (provider.order_signal(&account, Market::Margin).err(), orders),
        (provider.my_trades(&account, &query).await.err(), "binance does not support reading margin trades yet."),
        (
            provider.positions(&account, Market::Margin, None).await.err(),
            "binance does not support margin accounts yet.",
        ),
    ];
    for (error, message) in refused {
        let error = error.unwrap();
        assert_eq!((error.code, error.message.as_str()), (ErrorCode::NotSupported, message));
    }
    assert!(script.account.asked.lock().unwrap().is_empty());
    assert!(script.connected.lock().unwrap().is_empty());
    // A wallet that is named says itself which account it is.
    provider.balances(&account, Market::Margin, Some("spot"), None).await.unwrap();
    assert_eq!(*script.account.asked.lock().unwrap(), ["balances Spot"]);
}

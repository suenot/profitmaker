use super::*;
use crate::demo::history::used_account;
use crate::time::{HOUR, MINUTE, SECOND};

const NOW: i64 = 1_790_000_000_000_000;
const BTC: &str = "BTC/USDT";
const SWAP: &str = "BTC/USDT:USDT";

fn floor() -> Floor {
    Floor::new(7, "binance", 0)
}

fn order(symbol: &str, side: Side, amount: f64, price: Option<f64>) -> NewOrder<'_> {
    NewOrder::new(symbol, side, amount, price)
}

fn best(floor: &mut Floor, symbol: &str, t_us: i64) -> (f64, f64) {
    let market = floor.market(symbol, t_us).unwrap();
    floor.best(&market, t_us)
}

fn all(market: Market) -> Asked<'static> {
    Asked { market, symbol: None, window: Window::default() }
}

fn total(paper: &Paper, wallet: Wallet, currency: &str) -> f64 {
    let balances = paper.balances(wallet);
    balances.iter().find(|balance| balance.currency == currency).and_then(|balance| balance.total).unwrap_or(0.0)
}

fn close_to(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

fn code<T>(result: Result<T, ApiError>) -> Option<ErrorCode> {
    result.err().map(|error| error.code)
}

#[test]
fn a_market_order_trades_at_the_touch_and_pays_a_fee() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 50_000.0, NOW);
    let (_, ask) = best(&mut floor, BTC, NOW + SECOND);
    paper.place(&mut floor, order(BTC, Side::Buy, 0.1, None), NOW + SECOND).unwrap();

    let trades = paper.trades("binance", &all(Market::Spot));
    assert_eq!(trades.len(), 1);
    assert_eq!((trades[0].price, trades[0].amount), (ask, 0.1));
    assert_eq!(trades[0].taker_or_maker, Some(LiquidityRole::Taker));
    let (cost, fee) = (trades[0].cost.unwrap(), trades[0].fee.clone().unwrap());
    assert!(close_to(cost, ask * 0.1) && close_to(fee.cost, cost * 0.001));
    assert!(close_to(total(&paper, Wallet::Spot, "USDT"), 50_000.0 - cost - fee.cost));
    assert_eq!(total(&paper, Wallet::Spot, "BTC"), 0.1);

    let orders = paper.orders("binance", &all(Market::Spot), false);
    assert_eq!(
        (orders[0].status, orders[0].kind.as_str(), orders[0].price),
        (OrderStatus::Closed, "market", Some(ask))
    );
    assert!(paper.orders("binance", &all(Market::Spot), true).is_empty());
    assert!(paper.orders("binance", &all(Market::Futures), false).is_empty());
    let kinds: Vec<_> = paper.ledger(Wallet::Spot, None, Window::default()).into_iter().map(|e| e.kind).collect();
    assert_eq!(kinds, ["transaction", "trade", "trade", "fee"]);
}

#[test]
fn a_limit_order_waits_for_its_price() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 50_000.0, NOW);
    let limit = (best(&mut floor, BTC, NOW).0 * 0.999).floor();
    paper.place(&mut floor, order(BTC, Side::Buy, 0.1, Some(limit)), NOW).unwrap();
    let locked = paper.balances(Wallet::Spot)[0].used.unwrap();
    assert!(close_to(locked, limit * 0.1 * 1.001));

    // The first second when the price is there, found the slow way.
    let reached = (1..2 * 86_400).map(|second| NOW + second * SECOND).find(|t| best(&mut floor, BTC, *t).1 <= limit);
    let reached = reached.expect("the price moves by a thousandth in two days");
    paper.catch_up(&mut floor, reached - 1);
    assert_eq!(paper.orders("binance", &all(Market::Spot), true).len(), 1);
    paper.catch_up(&mut floor, reached + 3 * HOUR);
    let trades = paper.trades("binance", &all(Market::Spot));
    assert_eq!((trades[0].ts_us, trades[0].price), (reached, limit));
    assert_eq!(trades[0].taker_or_maker, Some(LiquidityRole::Maker));
    assert_eq!(paper.balances(Wallet::Spot).iter().map(|b| b.used.unwrap()).sum::<f64>(), 0.0);
}

#[test]
fn skipping_minutes_finds_the_same_second() {
    let mut floor = floor();
    let market = floor.market("ETH/USDT", NOW).unwrap();
    for (side, share) in [(Side::Buy, 0.9985), (Side::Sell, 1.0015), (Side::Buy, 0.9995), (Side::Sell, 1.004)] {
        let limit = floor.price(&market, NOW) * share;
        let end = NOW + 20 * HOUR + 17 * SECOND;
        let slow = (1..).map(|second| NOW + second * SECOND).take_while(|t| *t <= end).find(|t| {
            let (bid, ask) = floor.best(&market, *t);
            if side == Side::Buy { ask <= limit } else { bid >= limit }
        });
        assert_eq!(floor.first_cross(&market, side, limit, NOW, end), slow);
    }
}

#[test]
fn a_position_opens_shrinks_and_turns_over() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Future, "USDT", 20_000.0, NOW);
    let steps = [(Side::Buy, 0.2), (Side::Sell, 0.05), (Side::Buy, 0.1), (Side::Sell, 0.4)];
    let mut sizes = Vec::new();
    for (step, (side, amount)) in steps.into_iter().enumerate() {
        paper.place(&mut floor, order(SWAP, side, amount, None), NOW + step as i64 * HOUR).unwrap();
        sizes.push(paper.size(SWAP));
    }
    assert_eq!(sizes, [0.2, 0.15, 0.25, -0.15]);

    let positions = paper.positions(&mut floor, Market::Futures, NOW + 4 * HOUR);
    let held = &positions[0];
    assert_eq!((held.side, held.contracts, held.leverage), (PositionSide::Short, 0.15, Some(10.0)));
    let last = paper.trades("binance", &all(Market::Futures)).pop().unwrap();
    assert_eq!(held.entry_price, Some(last.price), "the turned over part is opened at the price of the trade");
    assert!(held.liquidation_price > held.entry_price);

    // Everything that moved the wallet is in the ledger.
    let ledger = paper.ledger(Wallet::Future, None, Window::default());
    let sum: f64 =
        ledger.iter().map(|e| if e.direction == Some(LedgerDirection::In) { e.amount } else { -e.amount }).sum();
    assert!(close_to(sum, total(&paper, Wallet::Future, "USDT")));
    assert_eq!(ledger.last().unwrap().balance_after, Some(total(&paper, Wallet::Future, "USDT")));
}

#[test]
fn an_order_that_cannot_be_placed_changes_nothing() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 1_000.0, NOW);
    paper.deposit(&mut floor, Wallet::Future, "USDT", 100.0, NOW);
    let mut refused = |order| code(paper.place(&mut floor, order, NOW));
    assert_eq!(refused(order(BTC, Side::Buy, 1.0, None)), Some(ErrorCode::InsufficientFunds));
    assert_eq!(refused(order(BTC, Side::Sell, 1.0, None)), Some(ErrorCode::InsufficientFunds));
    assert_eq!(refused(order(BTC, Side::Buy, 1.0, Some(20_000.0))), Some(ErrorCode::InsufficientFunds));
    assert_eq!(refused(order(SWAP, Side::Buy, 1.0, None)), Some(ErrorCode::InsufficientFunds));
    assert_eq!(refused(order(SWAP, Side::Sell, 1.0, Some(900_000.0))), Some(ErrorCode::InsufficientFunds));
    assert_eq!(refused(order(BTC, Side::Buy, 1e-9, None)), Some(ErrorCode::InvalidOrder));
    assert_eq!(refused(order(BTC, Side::Buy, f64::NAN, None)), Some(ErrorCode::InvalidOrder));
    assert_eq!(refused(order(BTC, Side::Buy, 0.1, Some(-1.0))), Some(ErrorCode::InvalidOrder));
    assert_eq!(refused(order(BTC, Side::Buy, 0.001, Some(1.0))), Some(ErrorCode::InvalidOrder));
    let reduce = NewOrder { reduce_only: true, ..order(SWAP, Side::Buy, 0.1, None) };
    assert_eq!(refused(reduce), Some(ErrorCode::InvalidOrder));
    assert_eq!(refused(order("BTC/EUR:EUR", Side::Buy, 0.1, None)), Some(ErrorCode::NotSupported));
    assert!(paper.orders.is_empty() && paper.trades.is_empty());
    assert_eq!(paper.balances(Wallet::Spot)[0].used, Some(0.0));
}

#[test]
fn funds_move_between_wallets() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 1_000.0, NOW);
    paper.deposit(&mut floor, Wallet::Spot, "BTC", 1.0, NOW);
    let mut moved = |wallets, currency, amount| code(paper.transfer(&mut floor, wallets, currency, amount, NOW));
    assert_eq!(moved((Wallet::Spot, Wallet::Future), "USDT", 400.0), None);
    assert_eq!(moved((Wallet::Spot, Wallet::Future), "USDT", 601.0), Some(ErrorCode::InsufficientFunds));
    assert_eq!(moved((Wallet::Spot, Wallet::Future), "BTC", 0.5), Some(ErrorCode::BadRequest));
    assert_eq!(moved((Wallet::Spot, Wallet::Spot), "BTC", 0.5), Some(ErrorCode::BadRequest));
    assert_eq!(moved((Wallet::Spot, Wallet::Funding), "BTC", 0.0), Some(ErrorCode::BadRequest));
    assert_eq!((total(&paper, Wallet::Spot, "USDT"), total(&paper, Wallet::Future, "USDT")), (600.0, 400.0));
    let entries = paper.ledger(Wallet::Future, Some("USDT"), Window::default());
    assert_eq!((entries.len(), entries[0].kind.as_str(), entries[0].amount), (1, "transfer", 400.0));
    assert_eq!(paper.transferable(&mut floor, Wallet::Spot, NOW).len(), 2);
}

#[test]
fn a_new_account_has_two_weeks_behind_it() {
    let paper = |seed| used_account(&mut Floor::new(seed, "binance", 0), NOW + 5 * MINUTE);
    let first = paper(7);
    let filled = |market| first.orders("binance", &all(market), false);
    assert_eq!(filled(Market::Spot).len() + filled(Market::Futures).len(), 9, "no step was refused");
    assert_eq!(first.trades("binance", &all(Market::Futures)).len(), 3);
    assert_eq!(first.positions.len(), 2);
    assert_eq!(total(&first, Wallet::Funding, "USDT"), 1_000.0);
    let seen = |paper: &Paper| format!("{:?}", paper.ledger(Wallet::Spot, None, Window::default()));
    assert_eq!(seen(&first), seen(&paper(7)), "the same seed and time give the same account");
    assert_ne!(seen(&first), seen(&paper(8)));

    let limited = Window { since_us: None, limit: Some(3) };
    let (last, every) =
        (first.ledger(Wallet::Spot, None, limited), first.ledger(Wallet::Spot, None, Window::default()));
    assert_eq!(last[0].id, every[every.len() - 3].id, "without a start the newest are kept");
    let from = Window { since_us: Some(every[2].ts_us), limit: Some(2) };
    assert_eq!(first.ledger(Wallet::Spot, None, from)[0].id, every[2].id);
}

fn used(paper: &Paper, wallet: Wallet) -> f64 {
    paper.balances(wallet).iter().find(|balance| balance.currency == "USDT").and_then(|b| b.used).unwrap()
}

#[test]
fn a_trigger_order_waits_outside_the_book() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 50_000.0, NOW);
    let (bid, ask) = best(&mut floor, BTC, NOW);
    let level = (ask * 1.001).ceil();
    let plain = order(BTC, Side::Buy, 0.1, None);
    let stop = NewOrder { trigger: Some((level, Reach::Above)), client_order_id: Some("mine"), ..plain };
    let id = paper.place(&mut floor, stop, NOW).unwrap();
    let seen = paper.order("binance", Market::Spot, id).unwrap();
    assert_eq!((seen.status, seen.trigger_price), (OrderStatus::Open, Some(level)));
    assert_eq!(seen.client_order_id.as_deref(), Some("mine"));
    assert_eq!(used(&paper, Wallet::Spot), 0.0, "it locks nothing before it fires");

    let seconds = (1..).map(|second| NOW + second * SECOND);
    let reached = seconds.take(86_400).find(|t| best(&mut floor, BTC, *t).0 >= level).unwrap();
    paper.catch_up(&mut floor, reached + 3 * HOUR);
    let trades = paper.trades("binance", &all(Market::Spot));
    assert_eq!((trades.len(), trades[0].ts_us), (1, reached));
    assert_eq!(trades[0].price, best(&mut floor, BTC, reached).1);
    assert_eq!(trades[0].order_id, Some(id.to_string()));

    let now = reached + 3 * HOUR;
    let mut refused = |order| code(paper.place(&mut floor, order, now));
    let at = |price, when| NewOrder { trigger: Some((price, when)), ..plain };
    assert_eq!(refused(at(bid * 0.5, Reach::Above)), Some(ErrorCode::InvalidOrder), "it would fire at once");
    assert_eq!(refused(at(0.0, Reach::Below)), Some(ErrorCode::InvalidOrder));
    assert_eq!(refused(NewOrder { post_only: true, ..at(bid * 2.0, Reach::Above) }), Some(ErrorCode::InvalidOrder));
    let with_exit = NewOrder { stop_loss: Some(bid), ..at(bid * 2.0, Reach::Above) };
    assert_eq!(refused(with_exit), Some(ErrorCode::NotSupported));
}

#[test]
fn a_filled_order_gets_its_exits() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Future, "USDT", 20_000.0, NOW);
    let (_, ask) = best(&mut floor, SWAP, NOW);
    let plain = order(SWAP, Side::Buy, 0.1, None);
    let wrong = NewOrder { take_profit: Some(ask * 0.99), ..plain };
    assert_eq!(code(paper.place(&mut floor, wrong, NOW)), Some(ErrorCode::InvalidOrder));
    let wrong = NewOrder { stop_loss: Some(ask * 1.01), ..plain };
    assert_eq!(code(paper.place(&mut floor, wrong, NOW)), Some(ErrorCode::InvalidOrder));

    let with_exits = NewOrder { take_profit: Some(ask * 1.002), stop_loss: Some(ask * 0.998), ..plain };
    paper.place(&mut floor, with_exits, NOW).unwrap();
    let exits = paper.orders("binance", &all(Market::Futures), true);
    assert_eq!(exits.len(), 2);
    assert!(exits.iter().all(|exit| exit.side == Side::Sell && exit.reduce_only == Some(true) && exit.amount == 0.1));

    paper.catch_up(&mut floor, NOW + 2 * DAY);
    assert_eq!(paper.size(SWAP), 0.0);
    let exits = paper.orders("binance", &all(Market::Futures), false);
    let mut ends: Vec<_> = exits[1..].iter().map(|exit| exit.status).collect();
    ends.sort_by_key(|status| *status == OrderStatus::Canceled);
    assert_eq!(ends, [OrderStatus::Closed, OrderStatus::Canceled], "one exit cancels the other");
}

#[test]
fn a_long_absence_ends_like_a_watched_day() {
    let play = |step: i64| {
        let (mut floor, mut paper) = (floor(), Paper::default());
        paper.deposit(&mut floor, Wallet::Future, "USDT", 20_000.0, NOW);
        let price = best(&mut floor, SWAP, NOW).0;
        for (side, share) in [(Side::Buy, 0.9995), (Side::Buy, 0.998), (Side::Sell, 1.0005), (Side::Sell, 1.002)] {
            let entry = price * share;
            let (up, down) = (Some(entry * 1.003), Some(entry * 0.997));
            let (take_profit, stop_loss) = if side == Side::Buy { (up, down) } else { (down, up) };
            let limit = order(SWAP, side, 0.05, Some(entry));
            paper.place(&mut floor, NewOrder { take_profit, stop_loss, ..limit }, NOW).unwrap();
        }
        for (when, share) in [(Reach::Below, 0.999), (Reach::Above, 1.001)] {
            let stop = NewOrder { trigger: Some((price * share, when)), ..order(SWAP, Side::Sell, 0.02, None) };
            paper.place(&mut floor, stop, NOW).unwrap();
        }
        for t_us in (NOW..=NOW + DAY).step_by(step as usize) {
            paper.catch_up(&mut floor, t_us);
        }
        assert!(paper.trades.len() > 2, "a day with {} trades proves little", paper.trades.len());
        let orders = paper.orders("binance", &all(Market::Futures), false);
        format!("{orders:?} {:?}", paper.ledger(Wallet::Future, None, Window::default()))
    };
    assert_eq!(play(DAY), play(10 * MINUTE));
}

#[test]
fn an_order_that_must_not_rest_is_canceled() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 50_000.0, NOW);
    let (bid, ask) = best(&mut floor, BTC, NOW);
    for time_in_force in [TimeInForce::Ioc, TimeInForce::Fok] {
        let limit = |price| NewOrder { time_in_force, ..order(BTC, Side::Buy, 0.01, Some(price)) };
        let mut end = |price| {
            let id = paper.place(&mut floor, limit(price), NOW).unwrap();
            paper.order("binance", Market::Spot, id).unwrap().status
        };
        assert_eq!((end(bid * 0.9), end(ask * 1.01)), (OrderStatus::Canceled, OrderStatus::Closed));
    }
    assert_eq!(used(&paper, Wallet::Spot), 0.0);
    let maker = |price| NewOrder { post_only: true, ..order(BTC, Side::Buy, 0.01, price) };
    assert_eq!(code(paper.place(&mut floor, maker(Some(ask)), NOW)), Some(ErrorCode::InvalidOrder));
    assert_eq!(code(paper.place(&mut floor, maker(None), NOW)), Some(ErrorCode::InvalidOrder));
    assert_eq!(code(paper.place(&mut floor, maker(Some(bid * 0.9)), NOW)), None);
}

#[test]
fn a_canceled_order_gives_its_funds_back() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Spot, "USDT", 50_000.0, NOW);
    let price = best(&mut floor, BTC, NOW).0 * 0.5;
    let id = paper.place(&mut floor, order(BTC, Side::Buy, 0.1, Some(price)), NOW).unwrap().to_string();
    assert!(used(&paper, Wallet::Spot) > 0.0);
    assert_eq!(code(paper.cancel(&mut floor, &id, "ETH/USDT", NOW)), Some(ErrorCode::NotFound));
    assert_eq!(code(paper.cancel(&mut floor, "first", BTC, NOW)), Some(ErrorCode::NotFound));
    assert_eq!(code(paper.cancel(&mut floor, &id, BTC, NOW)), None);
    assert_eq!(used(&paper, Wallet::Spot), 0.0);
    assert_eq!(code(paper.cancel(&mut floor, &id, BTC, NOW)), Some(ErrorCode::NotFound), "only once");
}

#[test]
fn an_order_may_bring_the_leverage_of_its_contract() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Future, "USDT", 5_000.0, NOW);
    let with = |amount, leverage| NewOrder { leverage: Some(leverage), ..order(SWAP, Side::Buy, amount, None) };
    paper.place(&mut floor, with(0.05, 4), NOW).unwrap();
    assert_eq!(paper.leverage_of(SWAP), 4.0);
    // An order that only reduces leaves it as it is.
    let close = NewOrder { reduce_only: true, side: Side::Sell, ..with(0.02, 9) };
    paper.place(&mut floor, close, NOW).unwrap();
    assert_eq!(paper.leverage_of(SWAP), 4.0);
    // So does one that is refused.
    assert_eq!(code(paper.place(&mut floor, with(50.0, 20), NOW)), Some(ErrorCode::InsufficientFunds));
    assert_eq!(code(paper.place(&mut floor, with(0.01, 126), NOW)), Some(ErrorCode::BadRequest));
    assert_eq!(paper.leverage_of(SWAP), 4.0);
}

#[test]
fn another_leverage_locks_another_margin() {
    let (mut floor, mut paper) = (floor(), Paper::default());
    paper.deposit(&mut floor, Wallet::Future, "USDT", 10_000.0, NOW);
    let limit = (best(&mut floor, SWAP, NOW).0 * 0.5).floor();
    paper.place(&mut floor, order(SWAP, Side::Buy, 0.1, Some(limit)), NOW).unwrap();
    paper.place(&mut floor, order(SWAP, Side::Buy, 0.1, None), NOW).unwrap();
    let entry = paper.position(SWAP).1;
    let margin = |leverage: f64| 0.1 * (limit + entry) / leverage;
    let fee = used(&paper, Wallet::Future) - margin(10.0);
    assert!(fee > 0.0 && fee < 0.1 * limit * 0.001);

    let mut choose = |symbol, leverage| paper.set_leverage(&mut floor, symbol, leverage, NOW);
    assert!(!choose(SWAP, 10.0).unwrap(), "it was that before");
    assert!(choose(SWAP, 5.0).unwrap());
    assert_eq!(code(choose(SWAP, 1.0)), Some(ErrorCode::InsufficientFunds));
    assert_eq!(code(choose(SWAP, 2.5)), Some(ErrorCode::BadRequest));
    assert_eq!(code(choose(SWAP, 126.0)), Some(ErrorCode::BadRequest));
    assert_eq!(code(choose(BTC, 5.0)), Some(ErrorCode::BadRequest));
    assert!(close_to(used(&paper, Wallet::Future), margin(5.0) + fee));
}

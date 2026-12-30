use super::testing::waiting;
use super::*;
use crate::app::Caller;
use crate::commands::{self, Page};
use crate::config::tests::read as config;
use crate::contract::{AccessLevel, ConditionalKind, DistanceStep, Side};
use crate::db::users;
use crate::keys::{ExchangeKeys, NewAccount, Permit, master_key};
use crate::market::{MarketProvider, Registry};
use crate::providers::{KucoinPartners, TradersdkProvider};
use crate::time::SECOND;

fn topic(rows: Vec<Stored>, now: Instant) -> Topic {
    let row = |stored: Stored| (stored.order.id.clone(), Row { stored, _hold: None, saved_at: now, save_at: None });
    Topic { rows: rows.into_iter().map(row).collect(), last: None, changed: Arc::default() }
}

#[test]
fn a_price_takes_out_the_orders_it_reaches() {
    let now = Instant::now();
    let with_level = |level| {
        let mut stored = waiting(ConditionalKind::StopLoss, Side::Sell);
        stored.order.trigger_price = Some(level);
        stored
    };
    let mut topic = topic(vec![with_level(100.0), with_level(90.0)], now);
    assert!(topic.look(now, now_us()).due.is_empty());

    topic.last = Some((95.0, now));
    let late = topic.look(now + PRICE_LASTS + Duration::from_millis(1), now_us());
    assert!(late.due.is_empty(), "the price is too old");

    let look = topic.look(now, now_us());
    let levels: Vec<_> = look.due.iter().map(|row| row.stored.order.trigger_price).collect();
    assert_eq!((levels, look.over), (vec![Some(100.0)], false));
    topic.last = Some((80.0, now));
    let look = topic.look(now, now_us());
    assert_eq!((look.due.len(), look.over), (1, true));
}

#[test]
fn a_best_price_is_saved_now_and_then() {
    let now = Instant::now();
    let mut trailing = waiting(ConditionalKind::TrailingStop, Side::Sell);
    trailing.order.trail_percent = Some(10.0);
    let mut topic = topic(vec![trailing], now);
    let mut at = |after: Duration, price: f64| {
        topic.last = Some((price, now + after));
        let look = topic.look(now + after, now_us());
        (look.save.first().and_then(|order| order.peak_price), look.wake_at.map(|at| at - now))
    };
    assert_eq!(at(Duration::from_secs(1), 100.0), (None, Some(SAVE_EVERY)));
    assert_eq!(at(Duration::from_secs(2), 101.0), (None, Some(SAVE_EVERY)));
    assert_eq!(at(SAVE_EVERY, 101.0), (Some(101.0), None));
    assert_eq!(at(SAVE_EVERY, 102.0), (None, Some(SAVE_EVERY * 2)));
}

#[test]
fn a_step_wakes_the_topic_and_is_saved_at_once() {
    let (now, now_us) = (Instant::now(), now_us());
    let mut stop = waiting(ConditionalKind::StopLoss, Side::Sell);
    let step = |seconds: i64, percent| DistanceStep { after_us: seconds * SECOND, percent };
    stop.order.created_ts_us = now_us;
    stop.order.entry_price = Some(100.0);
    stop.order.trigger_price = Some(90.0);
    stop.order.steps = Some(vec![step(0, 10.0), step(30, 2.0)]);
    let mut topic = topic(vec![stop], now);
    let look = topic.look(now, now_us);
    assert_eq!((look.save.len(), look.wake_at), (0, Some(now + Duration::from_secs(30))));

    let later = now + Duration::from_secs(30);
    topic.last = Some((99.0, later));
    let look = topic.look(later, now_us + 30 * SECOND);
    assert_eq!((look.save[0].trigger_price, look.wake_at, look.due.len()), (Some(98.0), None, 0));
    topic.last = Some((97.5, later));
    assert_eq!(topic.look(later, now_us + 31 * SECOND).due.len(), 1);
}

#[test]
fn a_name_that_exchanges_take() {
    let name = client_order_id("5f1c1a52-0c57-4b1e-9f0e-7f2f6f1a9b3c");
    assert_eq!(name, "pm5f1c1a520c574b1e9f0e7f2f6f1a");
}

/// A server with demo markets, a person and their account on Binance.
async fn server() -> (Arc<App>, Owner, String) {
    let config = config(&[("PROFITMAKER_DEMO", "1"), ("KEYS_MASTER_KEY", master_key::KEY)]).unwrap();
    let app = Arc::new(App::new(config).await.unwrap());
    let made = app.db.run(|db| users::register(db, "ann@example.test", None, "hash", "token")).await.unwrap();
    let owner = Owner { id: made.expect("a new person").id, sso: None };
    let keys = ExchangeKeys::new("key".into(), "secret".into(), None).unwrap();
    let account = NewAccount { exchange: "binance".to_owned(), label: None, keys, read_only: false };
    let account = app.keys.create(&owner, "db", account).await.unwrap();
    (app, owner, account.id)
}

/// Puts an order into the table that is due at this price or below.
async fn set(app: &App, owner: &Owner, account_id: &str, level: f64) -> Stored {
    let mut stored = waiting(ConditionalKind::StopLoss, Side::Sell);
    (stored.user, stored.owner) = (owner.id.clone(), owner.key());
    stored.order.account_id = account_id.to_owned();
    stored.order.trigger_price = Some(level);
    stored.order.oco_group = Some("g".to_owned());
    let new = stored.clone();
    app.db.write(move |db| table::create(db, &new)).await.unwrap();
    stored
}

async fn now(app: &App, stored: &Stored) -> ConditionalOrder {
    let (user, id) = (stored.user.clone(), stored.order.id.clone());
    app.db.run(move |db| table::find(db, &user, &id)).await.unwrap().unwrap().order
}

async fn finished(app: &App, stored: &Stored) -> ConditionalOrder {
    for _ in 0..200 {
        let order = now(app, stored).await;
        if !matches!(order.status, ConditionalStatus::Active | ConditionalStatus::Triggered) {
            return order;
        }
        sleep(Duration::from_millis(50)).await;
    }
    panic!("the order still waits");
}

/// The server went down while it sent this order.
async fn cut_off(app: &App, stored: &Stored) -> Stored {
    let id = stored.order.id.clone();
    let back = "UPDATE conditional_orders SET status = 'triggered', order_id = NULL, fired_at = ?2 WHERE id = ?1";
    let fired = now_us() / 1_000 - 20_000;
    app.db.run(move |db| db.execute(back, rusqlite::params![id, fired])).await.unwrap();
    Stored { order: now(app, stored).await, ..stored.clone() }
}

#[tokio::test]
async fn a_reached_order_is_placed_and_its_group_is_over() {
    let (app, owner, account) = server().await;
    let (far, due) = (set(&app, &owner, &account, 1.0).await, set(&app, &owner, &account, 1e9).await);
    start(&app).await.unwrap();
    let placed = finished(&app, &due).await;
    assert_eq!((placed.status, placed.message), (ConditionalStatus::Placed, None));
    let order_id = placed.order_id.expect("an id of the exchange");
    assert_eq!(finished(&app, &far).await.status, ConditionalStatus::Canceled);
    app.conditional.all_placed().await;
    assert!(app.conditional.topics().values().all(|topic| topic.rows.is_empty()));

    // The exchange still knows it by its name.
    let unfinished = cut_off(&app, &due).await;
    settle::settle(Arc::clone(&app), unfinished).await;
    let settled = now(&app, &due).await;
    assert_eq!((settled.status, settled.order_id), (ConditionalStatus::Placed, Some(order_id)));
}

#[tokio::test]
async fn an_order_that_never_arrived_is_not_sent_again() {
    let (app, owner, account) = server().await;
    let stored = set(&app, &owner, &account, 1e9).await;
    let unfinished = cut_off(&app, &stored).await;
    settle::settle(Arc::clone(&app), unfinished).await;
    let settled = now(&app, &stored).await;
    assert_eq!((settled.status, settled.order_id), (ConditionalStatus::Failed, None));
    assert!(settled.message.unwrap().contains("does not list it"));
}

#[tokio::test]
async fn an_account_that_is_gone_fails_the_order() {
    let (app, owner, account) = server().await;
    let stored = set(&app, &owner, &account, 1e9).await;
    app.keys.remove(&owner, &account).await.unwrap();
    start(&app).await.unwrap();
    let failed = finished(&app, &stored).await;
    assert_eq!((failed.status, failed.order_id), (ConditionalStatus::Failed, None));
    assert!(app.keys.resolve(&owner, &account, AccessLevel::Trade, "binance").await.is_err());
}

#[tokio::test]
async fn proofs_of_a_person_who_signed_out() {
    let vars = [("PROFITMAKER_DEMO", "1"), ("EXCHANGE_KEYS_URL", "http://127.0.0.1:9"), ("EXCHANGE_KEYS_SECRET", "s")];
    let app = Arc::new(App::new(config(&vars).unwrap()).await.unwrap());
    let mut stored = waiting(ConditionalKind::StopLoss, Side::Sell);
    (stored.owner, stored.order.account_id) = ("ann-sso".to_owned(), "c1".to_owned());
    assert!(owners(&app, &stored).is_empty());
    let refused = send(&app, &stored).await.unwrap_err();
    assert_eq!((refused.code, refused.message.as_str()), (ErrorCode::Unauthorized, NO_SIGN_IN));
    assert_eq!(shown(&app, &stored).sign_in_until_ts_us, Some(0));

    let until = now_us() + SECOND;
    stored.permit = Some(Permit { id: "p1".to_owned(), until_us: until });
    let proofs: Vec<_> = owners(&app, &stored).into_iter().map(|owner| owner.sso.unwrap().proof).collect();
    assert!(matches!(&proofs[..], [Some(Proof::Permit(id))] if id == "p1"));
    let order = shown(&app, &stored);
    assert_eq!([order.sign_in_until_ts_us, order.without_sign_in_until_ts_us], [Some(until); 2]);

    stored.permit = Some(Permit { id: "p1".to_owned(), until_us: now_us() - 1 });
    assert!(owners(&app, &stored).is_empty());
}

#[tokio::test]
async fn a_margin_order_that_can_never_be_placed_is_not_taken() {
    let (mut app, owner, account) = server().await;
    let providers: Vec<Box<dyn MarketProvider>> = vec![Box::new(TradersdkProvider::new(KucoinPartners::default()))];
    Arc::get_mut(&mut app).expect("nothing runs yet").registry = Arc::new(Registry::new(providers));
    let caller = Caller::User(owner.clone());
    let order = json!({
        "account_id": account, "exchange": "binance", "market": "margin", "symbol": "BTC/USDT", "side": "sell",
        "amount": 1,
    });
    let with = |field: &str, value: &str| {
        let mut input = order.clone();
        input[field] = value.into();
        input
    };
    let mut stop = with("kind", "stop_loss");
    (stop["trigger_price"], stop["when"]) = (90.into(), "below".into());
    let mut proposed = with("type", "market");
    proposed["margin_mode"] = "cross".into();
    for (command, input) in [("conditional.create", stop), ("orders.propose", proposed)] {
        let error = commands::run(&app, &caller, Page::default(), command, input).await.err().expect(command);
        assert_eq!(error.code, ErrorCode::NotSupported, "{command}: {}", error.message);
        assert!(error.message.starts_with("binance does not support margin orders yet"), "{}", error.message);
    }
    let user = owner.id.clone();
    let kept = app.db.run(move |db| {
        db.query_row("SELECT count(*) FROM conditional_orders WHERE user_id = ?1", [user], |row| row.get::<_, i64>(0))
    });
    assert_eq!(kept.await.unwrap(), 0);
    assert!(app.proposals.is_empty());
}

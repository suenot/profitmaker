//! Orders on real exchanges.
//!
//! An order goes over the WebSocket of its exchange, which is opened in
//! advance, and over HTTP where the exchange has no such way or the connection
//! is down. An order is sent once. When the exchange is silent about it, it is
//! looked for by its client order id: in the private stream of the account and
//! over HTTP.

use std::pin::pin;
use std::time::Duration;

use async_trait::async_trait;
use futures_util::future::{Either, select};
use rust_decimal::Decimal;
use tokio::time::{Instant, sleep, timeout, timeout_at};
use tradersdk_providers::exchange::{self as sdk, Capability, Exchange};
use tradersdk_providers::{ErrorKind, ExchangeError};

use super::accounts::{Adapter, refuse_margin};
use super::convert::{refused, with_reason};
use super::open_orders::OpenOrders;
use super::order_id::{client_id, is_same};
use super::{PATIENCE, TradersdkProvider, in_time, records, within};
use crate::contract::{
    ApiError, ErrorCode, LeverageResult, Market, Order, OrderStatus, Reach, Side, TimeInForce, TsUs,
};
use crate::market::{Answer, HistoryQuery, OpenAccount, OrderRequest, Trader, find_listed, refuse_margin_orders};

/// The page waits 15 s for an answer, so an order that is found has to be back
/// well before that.
const QUIET: Duration = Duration::from_secs(5);
const FIRST_PAUSE: Duration = Duration::from_secs(1);
const LONGEST_PAUSE: Duration = Duration::from_secs(5);
/// How long an order is looked for after its answer is lost.
const LOOKED_FOR: Duration = Duration::from_secs(5);

/// Exchanges count these requests strictly.
const BETWEEN_LEVERAGES: Duration = Duration::from_millis(100);
/// Bitfinex has no setting: it takes the leverage from each order. The library remembers the number only as long as
/// the adapter lives, and an order after that would go with the 10x of the exchange.
const LEVERAGE_IN_EACH_ORDER: &str = "bitfinex";

/// What the exchange said about an order that was sent.
enum Sent {
    Taken(sdk::OrderAck),
    Found(sdk::Order),
}

#[async_trait]
impl Trader for TradersdkProvider {
    fn accepts(&self, exchange: &str, market: Market) -> Answer<()> {
        refuse_margin_orders(exchange, market)
    }

    async fn place(&self, account: &OpenAccount, order: &OrderRequest) -> Answer<Order> {
        refuse_margin_orders(&account.exchange, order.market)?;
        let Adapter { exchange, orders, .. } = self.adapter(account, order.market)?;
        let request = request_of(exchange.as_ref(), order)?;
        // A failure here says for sure that nothing was sent.
        within(exchange.instrument(&order.symbol)).await?;
        let sent = send(exchange.as_ref(), &orders, &request).await?;
        orders.placed(match &sent {
            Sent::Taken(ack) => &ack.order_id,
            Sent::Found(found) => &found.order_id,
        });
        let placed = match sent {
            Sent::Taken(ack) => records::placed(&account.exchange, order, request, ack),
            Sent::Found(found) => Order {
                take_profit_price: order.take_profit,
                stop_loss_price: order.stop_loss,
                ..records::order(&account.exchange, order.market, found)
            },
        };
        if placed.status == OrderStatus::Rejected {
            return Err(ApiError::new(ErrorCode::InvalidOrder));
        }
        Ok(placed)
    }

    async fn cancel(&self, account: &OpenAccount, market: Market, symbol: &str, id: &str) -> Answer<Option<Order>> {
        refuse_margin(account, market, "canceling margin orders yet. The cancel was not sent.")?;
        let Adapter { exchange, orders, .. } = self.adapter(account, market)?;
        let order_id = sdk::OrderId::Exchange(id.to_owned());
        let answer = in_time(exchange.cancel_order(symbol, &order_id)).await;
        // Whatever the answer is, the order may have ended.
        orders.cancelled(id);
        match answer? {
            Ok(()) => Ok(None),
            Err(error) if error.kind() == ErrorKind::OrderNotFound => {
                Err(ApiError::with(ErrorCode::NotFound, format!("no open order {id}")))
            }
            Err(error) => Err(refused(error)),
        }
    }

    async fn set_leverage(
        &self,
        account: &OpenAccount,
        symbols: &[String],
        leverage: Option<f64>,
    ) -> Answer<Vec<LeverageResult>> {
        let exchange = self.signed(account, Market::Futures)?;
        if exchange.name() == LEVERAGE_IN_EACH_ORDER {
            return Err(not_there(exchange.as_ref(), "keeps no leverage; name it in each order"));
        }
        if !exchange.capabilities().has(Capability::SetLeverage) {
            return Err(not_there(exchange.as_ref(), "does not let a program set the leverage"));
        }
        let mut results: Vec<LeverageResult> = Vec::with_capacity(symbols.len());
        for symbol in symbols {
            if !results.is_empty() {
                sleep(BETWEEN_LEVERAGES).await;
            }
            let (leverage, set) = match leverage_for(exchange.as_ref(), symbol, leverage).await {
                Ok(whole) => (f64::from(whole), leverage_set(exchange.as_ref(), symbol, whole).await),
                Err(error) => (leverage.unwrap_or_default(), Err(error)),
            };
            let (success, message) = match set {
                Ok(()) => (true, format!("leverage set to {leverage}x")),
                // The keys are no good for the other symbols either.
                Err(error) if results.is_empty() && is_about_the_keys(&error) => return Err(error),
                Err(error) => (false, error.message),
            };
            results.push(LeverageResult { symbol: symbol.clone(), leverage, success, unchanged: false, message });
        }
        Ok(results)
    }

    fn ready(&self, account: &OpenAccount, market: Market) {
        self.connect(account, market);
    }

    fn keep(&self, account_id: &str, exchange: &str, market: Market) -> bool {
        Self::keep(self, account_id, exchange, market)
    }

    async fn find(
        &self,
        account: &OpenAccount,
        market: Market,
        symbol: &str,
        client_order_id: &str,
        since_us: TsUs,
    ) -> Answer<Option<Order>> {
        let exchange = self.signed(account, market)?;
        let Some(rule) = exchange.order_rules().client_id else {
            return Err(not_there(exchange.as_ref(), "keeps no ids of the sender, so an order cannot be found by one"));
        };
        let id = client_id(&rule, client_order_id);
        match in_time(exchange.order(symbol, &sdk::OrderId::Client(id.clone()))).await? {
            Ok(found) => return Ok(Some(records::order(&account.exchange, market, found))),
            // Some exchanges find only open orders by this id.
            Err(error) if matches!(error.kind(), ErrorKind::OrderNotFound | ErrorKind::Unsupported) => {}
            Err(error) => return Err(refused(error)),
        }
        let symbol = Some(symbol.to_owned());
        let query = HistoryQuery { market, symbol, since_us: Some(since_us), limit: None };
        find_listed(self, account, &query, |listed| is_same(listed, &id)).await
    }
}

fn not_there(exchange: &dyn Exchange, what: &str) -> ApiError {
    ApiError::with(ErrorCode::NotSupported, format!("{} {what}", exchange.name()))
}

fn is_about_the_keys(error: &ApiError) -> bool {
    matches!(error.code, ErrorCode::ExchangeAccessDenied | ErrorCode::ExchangeIpNotAllowed)
}

/// Exactly the number that was written: `0.1` and not the nearest binary fraction.
fn decimal(value: f64, what: &str) -> Answer<Decimal> {
    let number = value.to_string().parse::<Decimal>().ok().filter(|number| !number.is_zero());
    number.ok_or_else(|| ApiError::because(ErrorCode::BadRequest, &format!("the {what} {value} cannot be sent")))
}

/// The order in the words of the library. What the exchange does not have is
/// refused here, before anything is sent.
fn request_of(exchange: &dyn Exchange, order: &OrderRequest) -> Answer<sdk::OrderRequest> {
    if !exchange.capabilities().has(Capability::PlaceOrder) {
        return Err(not_there(exchange, "takes no orders here"));
    }
    let rules = exchange.order_rules();
    let side = match order.side {
        Side::Buy => sdk::OrderSide::Buy,
        Side::Sell => sdk::OrderSide::Sell,
    };
    let limit = order.price.is_some();
    let kind = match order.trigger {
        None if limit => sdk::OrderType::Limit,
        None => sdk::OrderType::Market,
        // A stop goes with the price: it buys above or sells below. A take profit goes against it.
        Some((_, reach)) => match ((side == sdk::OrderSide::Buy) == (reach == Reach::Above), limit) {
            (true, true) => sdk::OrderType::StopLimit,
            (true, false) => sdk::OrderType::StopMarket,
            (false, true) => sdk::OrderType::TakeProfitLimit,
            (false, false) => sdk::OrderType::TakeProfitMarket,
        },
    };
    if !rules.accepts(kind) {
        let what = if order.trigger.is_some() {
            "does not keep such trigger orders; conditional.create keeps one on the server"
        } else {
            "does not take this type of order"
        };
        return Err(not_there(exchange, what));
    }
    if (order.take_profit.is_some() || order.stop_loss.is_some()) && !rules.attached_exits {
        let what =
            "does not attach a take profit or a stop loss to an order; conditional.create keeps them on the server";
        return Err(not_there(exchange, what));
    }
    if order.reduce_only && !rules.reduce_only {
        return Err(not_there(exchange, "has no reduce-only orders here"));
    }
    let time_in_force = match (order.post_only, order.time_in_force) {
        (true, _) if !limit => {
            return Err(ApiError::because(ErrorCode::BadRequest, "only a limit order can be post-only"));
        }
        (true, Some(TimeInForce::Ioc | TimeInForce::Fok)) => {
            return Err(ApiError::because(ErrorCode::BadRequest, "a post-only order cannot be IOC or FOK"));
        }
        (true, _) => Some(sdk::TimeInForce::PostOnly),
        (false, Some(TimeInForce::Ioc)) => Some(sdk::TimeInForce::IOC),
        (false, Some(TimeInForce::Fok)) => Some(sdk::TimeInForce::FOK),
        (false, Some(TimeInForce::Gtc)) if limit => Some(sdk::TimeInForce::GTC),
        (false, _) => None,
    };
    if time_in_force.is_some_and(|rule| !rules.time_in_force.contains(&rule)) {
        return Err(not_there(exchange, "does not take this time in force"));
    }
    let priced = |price: Option<f64>, what| price.map(|price| decimal(price, what)).transpose();
    let exit = |price, what| priced(price, what).map(|price| price.map(sdk::ExitTrigger::market));
    let amount = sdk::Amount::Base(decimal(order.amount, "amount")?);
    let mut request = sdk::OrderRequest::new(order.symbol.as_str(), side, kind, amount);
    request.price = priced(order.price, "price")?;
    request.trigger_price = priced(order.trigger.map(|(price, _)| price), "trigger price")?;
    request.time_in_force = time_in_force;
    request.reduce_only = order.reduce_only;
    request.take_profit = exit(order.take_profit, "take profit")?;
    request.stop_loss = exit(order.stop_loss, "stop loss")?;
    request.leverage = order.leverage;
    request.client_order_id = rules.client_id.map(|rule| match &order.client_order_id {
        Some(given) => client_id(&rule, given),
        None => rule.generate(),
    });
    Ok(request)
}

/// Sends an order once. It is looked for when the exchange says nothing for a
/// while, and again when the answer is lost for good.
async fn send(exchange: &dyn Exchange, orders: &OpenOrders, request: &sdk::OrderRequest) -> Answer<Sent> {
    // A trigger order is not among the usual ones, so not finding it would say nothing.
    let can_ask = request.trigger_price.is_none() && exchange.capabilities().has(Capability::GetOrder);
    let id = request.client_order_id.as_deref().filter(|_| can_ask || orders.is_live());
    let sent = Instant::now();
    let look = |id, time| async move {
        let told = pin!(orders.told(id, sent));
        let asked = pin!(async {
            if can_ask {
                return look_for(exchange, &request.symbol, id, time).await;
            }
            sleep(time).await;
            Err(Absent(false))
        });
        match select(told, asked).await {
            Either::Left((order, _)) => Ok(order),
            Either::Right((found, _)) => found,
        }
    };

    let mut placing = pin!(timeout(PATIENCE, exchange.place_order(request)));
    let answer = match id {
        None => placing.await,
        Some(id) => {
            let looking = pin!(async {
                sleep(QUIET).await;
                look(id, PATIENCE).await
            });
            match select(placing.as_mut(), looking).await {
                Either::Left((answer, _)) => answer,
                Either::Right((Ok(found), _)) => return Ok(Sent::Found(found)),
                Either::Right((Err(_), _)) => placing.await,
            }
        }
    };
    let (code, mut what) = match answer {
        Ok(Ok(ack)) => return Ok(Sent::Taken(ack)),
        Ok(Err(error)) if error.kind() != ErrorKind::OutcomeUnknown => return Err(turned_down(error)),
        Ok(Err(error)) => {
            tracing::warn!("{}: the answer to an order is lost: {error}", exchange.name());
            (ErrorCode::UpstreamUnavailable, "The exchange gave no clear answer.".to_owned())
        }
        Err(_) => (ErrorCode::Timeout, "The exchange did not answer in time.".to_owned()),
    };
    if let Some(id) = id {
        match look(id, LOOKED_FOR).await {
            Ok(found) => return Ok(Sent::Found(found)),
            Err(Absent(true)) => what.push_str(" The server looked for the order there and did not find it."),
            Err(Absent(false)) => {}
        }
    }
    Err(ApiError::unknown_order(code, &what))
}

/// Whether the exchange said that it has no such order. It may still get it.
struct Absent(bool);

async fn look_for(exchange: &dyn Exchange, symbol: &str, id: &str, time: Duration) -> Result<sdk::Order, Absent> {
    let id = sdk::OrderId::Client(id.to_owned());
    let ends = Instant::now() + time;
    let (mut pause, mut absent) = (FIRST_PAUSE, false);
    loop {
        match timeout_at(ends, exchange.order(symbol, &id)).await {
            Ok(Ok(found)) => return Ok(found),
            Ok(Err(error)) => absent |= error.kind() == ErrorKind::OrderNotFound,
            Err(_) => return Err(Absent(absent)),
        }
        if Instant::now() + pause >= ends {
            return Err(Absent(absent));
        }
        sleep(pause).await;
        pause = (pause * 3 / 2).min(LONGEST_PAUSE);
    }
}

/// The exchange, or the library before it, did not take an order.
fn turned_down(error: ExchangeError) -> ApiError {
    match error.kind() {
        ErrorKind::Unsupported => with_reason(ErrorCode::NotSupported, &error),
        ErrorKind::Exchange | ErrorKind::PositionNotFound => with_reason(ErrorCode::InvalidOrder, &error),
        _ => refused(error),
    }
}

async fn leverage_set(exchange: &dyn Exchange, symbol: &str, leverage: u32) -> Answer<()> {
    in_time(exchange.set_leverage(symbol, leverage)).await?.map_err(|error| match error.kind() {
        ErrorKind::Unsupported | ErrorKind::Exchange | ErrorKind::InvalidOrder | ErrorKind::OrderRejected => {
            with_reason(ErrorCode::BadRequest, &error)
        }
        _ => refused(error),
    })
}

/// Exchanges take whole numbers. Without one it is the highest of the contract.
async fn leverage_for(exchange: &dyn Exchange, symbol: &str, asked: Option<f64>) -> Answer<u32> {
    let instrument = within(exchange.instrument(symbol)).await?;
    let leverage = match asked {
        Some(asked) => asked,
        None => instrument
            .max_leverage
            .map(f64::from)
            .map(f64::floor)
            .ok_or_else(|| ApiError::with(ErrorCode::NotSupported, "No max leverage published for this pair"))?,
    };
    let whole = format!("{leverage}").parse::<u32>().ok().filter(|whole| *whole > 0);
    whole.ok_or_else(|| ApiError::because(ErrorCode::BadRequest, "the leverage has to be a whole number"))
}

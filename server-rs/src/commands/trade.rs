//! Commands that act on an exchange account: orders, leverage and transfers.

use std::sync::Arc;

use futures_util::FutureExt;
use serde::Deserialize;
use serde_json::Value;

use super::{Answered, answer, not_served, parse};
use crate::app::{App, Caller};
use crate::contract::{
    AccessLevel, ApiError, CanceledOrder, CanceledOrders, DataType, ErrorCode, FailedCancel, LeverageResults,
    MarginLoan, MarginMode, Market, Order, Reach, Side, TimeInForce, TransferResult,
};
use crate::keys::Owner;
use crate::market::{
    Answer, HistoryQuery, Lineup, MarketProvider, OpenAccount, OrderRequest, Pick, Trader, TransferRequest,
    check_leverage,
};

/// The account that a command acts on, and which provider it goes through.
#[derive(Clone, Debug, Deserialize)]
struct Target {
    account_id: String,
    exchange: String,
    market: Option<Market>,
    provider: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum OrderType {
    Limit,
    Market,
}

#[derive(Clone, Copy, Debug, Deserialize)]
struct Attached {
    trigger_price: f64,
}

/// An order as a command describes it.
#[derive(Clone, Debug, Deserialize)]
pub struct OrderInput {
    #[serde(flatten)]
    target: Target,
    symbol: String,
    side: Side,
    #[serde(rename = "type")]
    kind: OrderType,
    amount: f64,
    price: Option<f64>,
    reduce_only: Option<bool>,
    post_only: Option<bool>,
    time_in_force: Option<TimeInForce>,
    client_order_id: Option<String>,
    trigger_price: Option<f64>,
    trigger_when: Option<Reach>,
    take_profit: Option<Attached>,
    stop_loss: Option<Attached>,
    leverage: Option<u32>,
    margin_mode: Option<MarginMode>,
    loan: Option<MarginLoan>,
}

impl OrderInput {
    /// What the JSON Schema of the command cannot say, and what the exchange has no place for.
    pub fn check(&self) -> Result<(), ApiError> {
        let post_only = self.post_only.unwrap_or_default();
        let problem = if self.kind == OrderType::Limit && self.price.is_none() {
            "a limit order needs a price"
        } else if self.trigger_price.is_some() != self.trigger_when.is_some() {
            "trigger_price and trigger_when go together"
        } else if self.trigger_price.is_some() && (post_only || self.take_profit.is_some() || self.stop_loss.is_some())
        {
            "a trigger order cannot be post-only or carry a take profit or a stop loss"
        } else if self.loan.is_some() && self.target.market != Some(Market::Margin) {
            "loan: loan is only allowed with market: \"margin\""
        } else {
            MarginMode::check(self.margin_mode, self.target.market)?;
            return check_leverage(&self.target.exchange, &self.symbol, self.leverage);
        };
        Err(ApiError::with(ErrorCode::BadRequest, problem))
    }

    /// Refuses, before it is kept or shown, an order that can never be placed.
    pub fn check_placeable(&self, app: &App) -> Result<(), ApiError> {
        let market = self.target.market.unwrap_or_default();
        let lineup = app.registry.now();
        let trader = lineup.trader(&self.target.exchange, market);
        trader.map_or(Ok(()), |trader| trader.accepts(&self.target.exchange, market))
    }

    fn request(self) -> OrderRequest {
        OrderRequest {
            market: self.target.market.unwrap_or_default(),
            symbol: self.symbol,
            side: self.side,
            amount: self.amount,
            price: self.price.filter(|_| self.kind == OrderType::Limit),
            reduce_only: self.reduce_only.unwrap_or_default(),
            post_only: self.post_only.unwrap_or_default(),
            time_in_force: self.time_in_force,
            client_order_id: self.client_order_id,
            trigger: self.trigger_price.zip(self.trigger_when),
            take_profit: self.take_profit.map(|attached| attached.trigger_price),
            stop_loss: self.stop_loss.map(|attached| attached.trigger_price),
            leverage: self.leverage,
        }
    }
}

#[derive(Deserialize)]
struct CancelInput {
    #[serde(flatten)]
    target: Target,
    symbol: String,
    order_id: String,
    margin_mode: Option<MarginMode>,
}

#[derive(Deserialize)]
struct CancelAllInput {
    #[serde(flatten)]
    target: Target,
    symbol: String,
    margin_mode: Option<MarginMode>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
enum LeverageAsked {
    Times(f64),
    Word(LeverageWord),
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LeverageWord {
    Max,
}

#[derive(Deserialize)]
struct LeverageInput {
    #[serde(flatten)]
    target: Target,
    symbols: Vec<String>,
    leverage: LeverageAsked,
}

#[derive(Deserialize)]
struct TransferInput {
    #[serde(flatten)]
    target: Target,
    currency: String,
    amount: f64,
    from: String,
    to: String,
    symbol: Option<String>,
}

/// An account that is open for trading, and who is asked to act on it.
struct Acting<'a> {
    app: &'a App,
    lineup: &'a Lineup,
    account: &'a OpenAccount,
    market: Market,
    provider: Option<&'a str>,
}

impl<'a> Acting<'a> {
    /// Asks one provider only, and only once.
    async fn ask<T, F>(
        &self,
        data: DataType,
        act: impl Fn(&'a dyn MarketProvider, &'a dyn Trader) -> F,
    ) -> Answer<(T, &'a str)>
    where
        F: Future<Output = Answer<T>> + Send + 'a,
        T: Send + 'a,
    {
        let pick = Pick {
            exchange: &self.account.exchange,
            market: self.market,
            data: Some(data),
            pinned: self.provider,
            live: false,
        };
        let ask = |provider: &'a dyn MarketProvider| {
            let done = provider.trader().map(|trader| act(provider, trader));
            async move {
                match done {
                    Some(done) => done.await,
                    None => {
                        let message = format!("provider {} does not trade", provider.id());
                        Err(ApiError::with(ErrorCode::NotSupported, message))
                    }
                }
            }
            .boxed()
        };
        let answered = self.lineup.call_once(pick, ask).await;
        if answered.as_ref().is_err_and(|error| error.code == ErrorCode::ExchangeAccessDenied) {
            self.app.keys.forget(&self.account.id);
        }
        answered
    }
}

async fn open(app: &App, owner: &Owner, target: &Target) -> Result<OpenAccount, ApiError> {
    let (id, keys) = app.keys.resolve(owner, &target.account_id, AccessLevel::Trade, &target.exchange).await?;
    Ok(OpenAccount { id, exchange: target.exchange.clone(), keys })
}

/// Places an order for its owner; gives the order and the id of the provider that placed it.
pub async fn place(app: &App, owner: &Owner, input: OrderInput) -> Result<(Order, String), ApiError> {
    input.check()?;
    let target = input.target.clone();
    let account = &open(app, owner, &target).await?;
    let order = &input.request();
    let acting = Acting {
        app,
        lineup: &app.registry.now(),
        account,
        market: order.market,
        provider: target.provider.as_deref(),
    };
    let (placed, by) = acting.ask(DataType::Orders, |_, trader| trader.place(account, order)).await?;
    Ok((placed, by.to_owned()))
}

async fn cancel(app: &App, owner: &Owner, input: CancelInput) -> Result<Answered, ApiError> {
    let CancelInput { target, symbol, order_id, margin_mode } = &input;
    MarginMode::check(*margin_mode, target.market)?;
    let account = &open(app, owner, target).await?;
    let market = target.market.unwrap_or_default();
    let acting = Acting { app, lineup: &app.registry.now(), account, market, provider: target.provider.as_deref() };
    let (order, by) =
        acting.ask(DataType::Orders, |_, trader| trader.cancel(account, market, symbol, order_id)).await?;
    answer(&CanceledOrder { account_id: account.id.clone(), order_id: order_id.clone(), order }, Some(by))
}

async fn cancel_all(app: &App, owner: &Owner, input: CancelAllInput) -> Result<Answered, ApiError> {
    let CancelAllInput { target, symbol, margin_mode } = &input;
    MarginMode::check(*margin_mode, target.market)?;
    let account = &open(app, owner, target).await?;
    let market = target.market.unwrap_or_default();
    let acting = Acting { app, lineup: &app.registry.now(), account, market, provider: target.provider.as_deref() };
    let (canceled, by) =
        acting.ask(DataType::Orders, |provider, trader| cancel_open(provider, trader, account, market, symbol)).await?;
    answer(&canceled, Some(by))
}

/// The orders are canceled where they were read. One that stays does not keep the others.
async fn cancel_open(
    provider: &dyn MarketProvider,
    trader: &dyn Trader,
    account: &OpenAccount,
    market: Market,
    symbol: &str,
) -> Answer<CanceledOrders> {
    let Some(reader) = provider.accounts() else {
        let message = format!("provider {} does not list orders", provider.id());
        return Err(ApiError::with(ErrorCode::NotSupported, message));
    };
    let query = HistoryQuery { market, symbol: Some(symbol.to_owned()), since_us: None, limit: None };
    let mut done = CanceledOrders { account_id: account.id.clone(), canceled: Vec::new(), failed: Vec::new() };
    for order in reader.orders(account, &query, true).await?.orders {
        match trader.cancel(account, market, symbol, &order.id).await {
            Ok(_) => done.canceled.push(order.id),
            Err(error) => done.failed.push(FailedCancel { order_id: order.id, message: error.message }),
        }
    }
    Ok(done)
}

async fn set_leverage(app: &App, owner: &Owner, input: LeverageInput) -> Result<Answered, ApiError> {
    let LeverageInput { target, symbols, leverage } = &input;
    let leverage = match leverage {
        LeverageAsked::Times(times) => Some(*times),
        LeverageAsked::Word(LeverageWord::Max) => None,
    };
    let account = &open(app, owner, target).await?;
    let market = target.market.unwrap_or(Market::Futures);
    let acting = Acting { app, lineup: &app.registry.now(), account, market, provider: target.provider.as_deref() };
    let (results, by) =
        acting.ask(DataType::Orders, |_, trader| trader.set_leverage(account, symbols, leverage)).await?;
    answer(&LeverageResults { account_id: account.id.clone(), results }, Some(by))
}

async fn transfer(app: &App, owner: &Owner, input: TransferInput) -> Result<Answered, ApiError> {
    let TransferInput { target, currency, amount, from, to, symbol } = input;
    let symbol = symbol.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let has_symbol = symbol.is_some();
    let isolated = from == "isolated" || to == "isolated";
    let asked = &TransferRequest { currency: currency.trim().to_uppercase(), amount, from, to, symbol };
    let problem = if asked.currency.is_empty() {
        "a transfer needs a currency"
    } else if asked.from == asked.to {
        "a transfer needs two different wallets"
    } else if isolated && !has_symbol {
        "symbol: symbol is required when from or to is \"isolated\""
    } else if !isolated && has_symbol {
        "symbol: symbol is only allowed when from or to is \"isolated\""
    } else {
        ""
    };
    if !problem.is_empty() {
        return Err(ApiError::with(ErrorCode::BadRequest, problem));
    }
    let account = &open(app, owner, &target).await?;
    let market = target.market.unwrap_or_default();
    let acting = Acting { app, lineup: &app.registry.now(), account, market, provider: target.provider.as_deref() };
    let (transfer, by) = acting.ask(DataType::Transfers, |_, trader| trader.transfer(account, asked)).await?;
    answer(&TransferResult { account_id: account.id.clone(), transfer }, Some(by))
}

/// Who trades: a person, as an access token opens no exchange account.
pub fn trader_of(caller: &Caller) -> Result<&Owner, ApiError> {
    caller.owner().ok_or_else(|| {
        let reason = "an access token uses no exchange accounts: sign in as yourself, or use the page of a local \
                      install";
        ApiError::with(ErrorCode::Unauthorized, reason)
    })
}

/// The error of a command that broke in the middle.
pub fn broken(name: &str) -> ApiError {
    match name {
        "orders.place" | "orders.confirmProposal" => {
            ApiError::unknown_order(ErrorCode::Internal, "The server failed while it sent the request.")
        }
        _ => ApiError::new(ErrorCode::Internal),
    }
}

/// Runs to its end even if whoever asked is gone: half of it may be done already.
pub async fn to_the_end<T: Send + 'static>(
    name: &str,
    work: impl Future<Output = Result<T, ApiError>> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(work).await.unwrap_or_else(|failure| {
        tracing::error!(%failure, name, "a trading command failed");
        Err(broken(name))
    })
}

pub async fn run(app: &Arc<App>, caller: &Caller, name: &str, input: Value) -> Result<Answered, ApiError> {
    let (app, owner, command) = (Arc::clone(app), trader_of(caller)?.clone(), name.to_owned());
    to_the_end(name, async move {
        let (app, owner) = (&app, &owner);
        match command.as_str() {
            "orders.place" => {
                let (order, by) = place(app, owner, parse(input)?).await?;
                answer(&order, Some(&by))
            }
            "orders.cancel" => cancel(app, owner, parse(input)?).await,
            "orders.cancelAll" => cancel_all(app, owner, parse(input)?).await,
            "account.setLeverage" => set_leverage(app, owner, parse(input)?).await,
            "account.transfer" => transfer(app, owner, parse(input)?).await,
            _ => Err(not_served(&command)),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn order(more: Value) -> OrderInput {
        let mut input = json!({
            "account_id": "a", "exchange": "binance", "symbol": "BTC/USDT", "side": "buy", "type": "limit",
            "amount": 1, "price": 100, "reduce_only": false, "post_only": false,
        });
        for (field, value) in more.as_object().unwrap() {
            input[field] = value.clone();
        }
        parse(input).unwrap()
    }

    #[test]
    fn the_fields_of_an_order_fit_together() {
        let refused = |more| order(more).check().unwrap_err();
        assert!(order(json!({})).check().is_ok());
        assert!(order(json!({ "type": "market", "price": null })).check().is_ok());
        assert_eq!(refused(json!({ "price": null })).message, "a limit order needs a price");
        for lone in [json!({ "trigger_price": 90 }), json!({ "trigger_when": "below" })] {
            assert_eq!(refused(lone).message, "trigger_price and trigger_when go together");
        }
        assert!(order(json!({ "trigger_price": 90, "trigger_when": "below" })).check().is_ok());
        for more in [
            json!({ "post_only": true }),
            json!({ "take_profit": { "trigger_price": 120 } }),
            json!({ "stop_loss": { "trigger_price": 80 } }),
        ] {
            let mut more = more;
            more["trigger_price"] = json!(90);
            more["trigger_when"] = json!("below");
            assert_eq!(refused(more).code, ErrorCode::BadRequest);
        }
    }

    #[test]
    fn a_margin_mode_and_a_loan_go_with_the_margin_market() {
        let refused = |more| {
            let error = order(more).check().unwrap_err();
            assert_eq!(error.code, ErrorCode::BadRequest);
            error.message
        };
        let required = "margin_mode: margin_mode is required with market: \"margin\"";
        assert_eq!(refused(json!({ "market": "margin" })), required);
        assert_eq!(refused(json!({ "market": "margin", "loan": "borrow" })), required);
        for other in [json!({}), json!({ "market": "spot" }), json!({ "market": "futures" })] {
            let with = |field: &str, value: &str| {
                let mut more = other.clone();
                more[field] = json!(value);
                more
            };
            assert_eq!(
                refused(with("margin_mode", "cross")),
                "margin_mode: margin_mode is only allowed with market: \"margin\""
            );
            assert_eq!(refused(with("loan", "none")), "loan: loan is only allowed with market: \"margin\"");
        }
        for mode in ["cross", "isolated"] {
            let margin = json!({ "market": "margin", "margin_mode": mode, "loan": "repay" });
            assert!(order(margin).check().is_ok());
        }
    }

    #[test]
    fn a_leverage_goes_with_an_order_that_carries_one() {
        let swap = |exchange| order(json!({ "exchange": exchange, "symbol": "BTC/USDT:USDT", "leverage": 3 }));
        assert!(swap("kucoin").check().is_ok());
        assert_eq!(swap("kucoin").request().leverage, Some(3));
        assert_eq!(swap("binance").check().unwrap_err().code, ErrorCode::NotSupported);
    }

    #[test]
    fn a_market_order_has_no_price() {
        let sent = order(json!({ "type": "market" })).request();
        assert_eq!((sent.price, sent.market), (None, Market::Spot));
        let sent = order(json!({ "time_in_force": "IOC", "take_profit": { "trigger_price": 120 } })).request();
        assert_eq!((sent.price, sent.time_in_force), (Some(100.0), Some(TimeInForce::Ioc)));
        assert_eq!((sent.take_profit, sent.stop_loss), (Some(120.0), None));
    }
}

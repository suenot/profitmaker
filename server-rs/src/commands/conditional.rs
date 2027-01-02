//! Commands of the orders that wait on the server for a price.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::trade::{to_the_end, trader_of};
use super::{Answered, answer, not_served, parse};
use crate::app::{App, Caller};
use crate::conditional::{add, change, closes_when, end_permit, level_at_distance, shown};
use crate::contract::{
    AccessLevel, Action, ApiError, ConditionalKind, ConditionalOrder, ConditionalStatus, DistanceStep, ErrorCode,
    FiredType, Instrument, Market, Reach, Side, TsUs,
};
use crate::db::conditional::{self as table, Stored};
use crate::keys::{Owner, Permit, Proof};
use crate::market::{OpenAccount, check_leverage};
use crate::time::{DAY, MS, now_us};

const WIDEST_TRAIL: f64 = 50.0;

#[derive(Deserialize)]
struct NewOrder {
    account_id: String,
    exchange: String,
    #[serde(default)]
    market: Market,
    symbol: String,
    side: Side,
    amount: f64,
    kind: ConditionalKind,
    when: Option<Reach>,
    trigger_price: Option<f64>,
    trail_percent: Option<f64>,
    trail_amount: Option<f64>,
    #[serde(default)]
    order_type: FiredType,
    limit_price: Option<f64>,
    #[serde(default)]
    reduce_only: bool,
    oco_group: Option<String>,
    without_sign_in_us: Option<TsUs>,
    steps: Option<Vec<DistanceStep>>,
    entry_price: Option<f64>,
    leverage: Option<u32>,
}

impl NewOrder {
    /// What the JSON Schema of the command cannot say, and what the exchange has no place for.
    fn check(&self) -> Result<(), ApiError> {
        let has_level = match self.kind {
            ConditionalKind::TrailingStop => self.trail_percent.is_some() != self.trail_amount.is_some(),
            _ => self.trigger_price.is_some() && self.when.is_some(),
        };
        let problem = if let Some(problem) = self.steps.as_deref().and_then(|steps| self.steps_problem(steps)) {
            problem
        } else if self.steps.is_none() && !has_level {
            "a trailing stop needs trail_percent or trail_amount; the other kinds need trigger_price and when"
        } else if self.order_type == FiredType::Limit && self.limit_price.is_none() {
            "a limit order needs limit_price"
        } else {
            return check_leverage(&self.exchange, &self.symbol, self.leverage);
        };
        Err(ApiError::with(ErrorCode::BadRequest, problem))
    }

    fn steps_problem(&self, steps: &[DistanceStep]) -> Option<&'static str> {
        let trailing = self.kind == ConditionalKind::TrailingStop;
        let below = |entry: f64| steps.iter().any(|step| self.level(entry, step.percent) <= 0.0);
        let problem = if self.kind == ConditionalKind::Trigger {
            "a trigger has no entry to count steps from"
        } else if self.when.is_some() || [self.trigger_price, self.trail_percent, self.trail_amount] != [None; 3] {
            "steps take the place of when, trigger_price, trail_percent and trail_amount"
        } else if self.order_type == FiredType::Limit {
            "an order with steps goes out at market"
        } else if steps.first().is_none_or(|first| first.after_us != 0) {
            "the first step starts at after_us 0"
        } else if !steps.is_sorted_by(|one, next| one.after_us < next.after_us) {
            "each step starts later than the one before it"
        } else if trailing && steps.iter().any(|step| step.percent > WIDEST_TRAIL) {
            "a trail is at most 50%"
        } else if !trailing && self.entry_price.is_none() {
            "a take profit and a stop loss with steps need entry_price"
        } else if !trailing && self.entry_price.is_some_and(below) {
            "a distance below the entry must be under 100%"
        } else {
            return None;
        };
        Some(problem)
    }

    fn level(&self, entry: f64, percent: f64) -> f64 {
        level_at_distance(closes_when(self.kind, self.side), entry, percent)
    }

    fn order(self, account_id: String) -> ConditionalOrder {
        let trailing = self.kind == ConditionalKind::TrailingStop;
        let first = self.steps.as_ref().and_then(|steps| steps.first()).map(|step| step.percent);
        let entry_price = self.entry_price.filter(|_| first.is_some() && !trailing);
        let by_step = first.zip(entry_price).map(|(percent, entry)| self.level(entry, percent));
        let closes_when = closes_when(self.kind, self.side);
        // The table keeps milliseconds.
        let now = now_us() / MS * MS;
        ConditionalOrder {
            id: Uuid::new_v4().to_string(),
            account_id,
            at: Instrument { exchange: self.exchange, market: self.market, symbol: self.symbol },
            side: self.side,
            amount: self.amount,
            kind: self.kind,
            when: self.when.filter(|_| !trailing).unwrap_or(closes_when),
            trigger_price: by_step.or(self.trigger_price).filter(|_| !trailing),
            trail_percent: first.or(self.trail_percent).filter(|_| trailing),
            trail_amount: self.trail_amount.filter(|_| trailing),
            peak_price: None,
            limit_price: self.limit_price.filter(|_| self.order_type == FiredType::Limit),
            order_type: self.order_type,
            reduce_only: self.reduce_only,
            oco_group: self.oco_group,
            status: ConditionalStatus::Active,
            order_id: None,
            message: None,
            created_ts_us: now,
            updated_ts_us: now,
            fired_ts_us: None,
            sign_in_until_ts_us: None,
            without_sign_in_until_ts_us: None,
            steps: self.steps,
            entry_price,
            leverage: self.leverage,
        }
    }
}

async fn create(app: &Arc<App>, owner: &Owner, page: Option<String>, input: NewOrder) -> Result<Answered, ApiError> {
    input.check()?;
    if let Some(trader) = app.registry.now().trader(&input.exchange, input.market) {
        trader.accepts(&input.exchange, input.market)?;
    }
    // From now on the server keeps the sign-in of the person, first of all this one.
    let _hold = owner.sso.as_ref().map(|sso| {
        let hold = app.keys.held.hold(&sso.user_id);
        if let Some(Proof::Token(token)) = &sso.proof {
            app.keys.held.offer(&sso.user_id, token);
        }
        hold
    });
    let (account_id, keys) = app.keys.resolve(owner, &input.account_id, AccessLevel::Trade, &input.exchange).await?;
    let permit = permit(app, owner, &account_id, input.without_sign_in_us).await?;
    let stored = Stored { user: owner.id.clone(), owner: owner.key(), permit, order: input.order(account_id) };
    let new = stored.clone();
    let work = move |db: &rusqlite::Transaction<'_>| table::create(db, &new).map(|()| vec![new]);
    if let Err(error) = change(app, page, Action::Created, work).await {
        end_permit(app, &stored).await;
        return Err(error);
    }
    let answered = answer(&shown(app, &stored), None);
    let Instrument { exchange, market, .. } = stored.order.at.clone();
    if let Some(trader) = app.registry.now().trader(&exchange, market) {
        trader.ready(&OpenAccount { id: stored.order.account_id.clone(), exchange, keys }, market);
    }
    add(app, stored);
    answered
}

/// Lets the server place the order while its person is signed out, if they asked for it and it needs that.
async fn permit(app: &App, owner: &Owner, account_id: &str, for_us: Option<TsUs>) -> Result<Option<Permit>, ApiError> {
    let needed = owner.sso.is_some() && app.keys.needs_sign_in(account_id);
    let Some(for_us) = for_us.filter(|_| needed) else { return Ok(None) };
    let longest = app.config.without_sign_in_us;
    if longest == 0 {
        let reason = "On this server an order works only while its owner is signed in. Leave out without_sign_in_us.";
        return Err(ApiError::with(ErrorCode::NotSupported, reason));
    }
    if for_us > longest {
        let reason = format!("without_sign_in_us: at most {longest} on this server ({} days)", longest / DAY);
        return Err(ApiError::with(ErrorCode::BadRequest, reason));
    }
    app.keys.permit(owner, account_id, for_us).await.map(Some)
}

#[derive(Deserialize)]
struct Wanted {
    id: String,
}

async fn cancel(app: &Arc<App>, owner: &Owner, page: Option<String>, input: Wanted) -> Result<Answered, ApiError> {
    let (user, id) = (owner.id.clone(), input.id);
    let work = move |db: &rusqlite::Transaction<'_>| {
        let canceled = table::cancel(db, &user, &id)?;
        if !canceled.is_empty() {
            return Ok(canceled);
        }
        let error = match table::find(db, &user, &id)? {
            None => ApiError::with(ErrorCode::NotFound, format!("no conditional order {id}")),
            Some(stored) => {
                let status = json!(stored.order.status);
                let reason = format!("the conditional order is already {}", status.as_str().unwrap_or_default());
                ApiError::with(ErrorCode::BadRequest, reason)
            }
        };
        Err(error.into())
    };
    let canceled = change(app, page, Action::Updated, work).await?;
    let Some(stored) = canceled.first() else { return Err(ApiError::new(ErrorCode::Internal)) };
    app.conditional.remove(&stored.order);
    end_permit(app, stored).await;
    answer(&shown(app, stored), None)
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Which {
    #[default]
    Active,
    All,
}

#[derive(Deserialize)]
struct Listing {
    #[serde(default)]
    status: Which,
}

#[derive(Serialize)]
struct Listed {
    orders: Vec<ConditionalOrder>,
}

async fn list(app: &App, owner: &Owner, input: Listing) -> Result<Answered, ApiError> {
    let user = owner.id.clone();
    let stored = app.db.run(move |db| table::list(db, &user, input.status == Which::All)).await?;
    answer(&Listed { orders: stored.iter().map(|stored| shown(app, stored)).collect() }, None)
}

pub async fn run(
    app: &Arc<App>,
    caller: &Caller,
    page: Option<&str>,
    name: &str,
    input: Value,
) -> Result<Answered, ApiError> {
    let (app, owner) = (Arc::clone(app), trader_of(caller)?.clone());
    let (page, command) = (page.map(str::to_owned), name.to_owned());
    to_the_end(name, async move {
        match command.as_str() {
            "conditional.create" => create(&app, &owner, page, parse(input)?).await,
            "conditional.cancel" => cancel(&app, &owner, page, parse(input)?).await,
            "conditional.list" => list(&app, &owner, parse(input)?).await,
            _ => Err(not_served(&command)),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_order(more: &Value) -> NewOrder {
        let mut input = json!({
            "account_id": "a", "exchange": "binance", "symbol": "BTC/USDT", "side": "sell", "amount": 1,
            "kind": "stop_loss",
        });
        for (field, value) in more.as_object().unwrap() {
            input[field] = value.clone();
        }
        parse(input).unwrap()
    }

    fn steps(steps: &[(i64, f64)]) -> Value {
        steps.iter().map(|(after_us, percent)| json!({ "after_us": after_us, "percent": percent })).collect()
    }

    #[test]
    fn says_what_is_missing() {
        let ten = steps(&[(0, 10.0)]);
        for (more, problem) in [
            (json!({}), "a trailing stop needs trail_percent or trail_amount"),
            (json!({ "trigger_price": 5 }), "the other kinds need trigger_price and when"),
            (json!({ "kind": "trailing_stop", "trail_percent": 1, "trail_amount": 1 }), "a trailing stop needs"),
            (json!({ "trigger_price": 5, "when": "below", "order_type": "limit" }), "a limit order needs limit_price"),
            (json!({ "kind": "trigger", "steps": ten }), "a trigger has no entry"),
            (json!({ "steps": ten, "when": "below" }), "steps take the place of"),
            (json!({ "steps": ten, "order_type": "limit", "limit_price": 1 }), "goes out at market"),
            (json!({ "steps": steps(&[(1, 10.0)]) }), "the first step starts at after_us 0"),
            (json!({ "steps": steps(&[(0, 10.0), (5, 9.0), (5, 8.0)]) }), "each step starts later"),
            (json!({ "steps": steps(&[(0, 51.0)]), "kind": "trailing_stop" }), "a trail is at most 50%"),
            (json!({ "steps": ten }), "need entry_price"),
            (json!({ "steps": steps(&[(0, 100.0)]), "entry_price": 10 }), "must be under 100%"),
        ] {
            let error = new_order(&more).check().unwrap_err();
            assert_eq!(error.code, ErrorCode::BadRequest);
            assert!(error.message.contains(problem), "{more}: {}", error.message);
        }
    }

    #[test]
    fn the_first_step_sets_the_level() {
        let two = steps(&[(0, 10.0), (60, 2.0)]);
        let input = new_order(&json!({ "steps": two, "entry_price": 200, "side": "buy" }));
        input.check().unwrap();
        let order = input.order("a".to_owned());
        assert_eq!((order.when, order.trigger_price, order.trail_percent), (Reach::Above, Some(220.0), None));
        assert_eq!(order.entry_price, Some(200.0));

        let input = new_order(&json!({ "steps": two, "kind": "trailing_stop" }));
        input.check().unwrap();
        let order = input.order("a".to_owned());
        assert_eq!((order.when, order.trigger_price, order.trail_percent), (Reach::Below, None, Some(10.0)));
        assert_eq!(order.steps.unwrap().len(), 2);
    }
}

//! What the library says about an account, in the words of the contract.

use std::collections::BTreeMap;

use rust_decimal::Decimal;
use tradersdk_providers::exchange as sdk;

use super::convert::{number, positive, precision, time_or_now};
use crate::contract::{
    Balance, Fee, Instrument, Leverage, LeverageMarket, LeverageMarketType, LeverageSource, LiquidityRole, MarginMode,
    Market, MyTrade, Order, OrderStatus, Position, PositionSide, Side, TsPrecision, TsUs,
};
use crate::market::OrderRequest;

fn at(exchange: &str, market: Market, symbol: String) -> Instrument {
    Instrument { exchange: exchange.to_owned(), market, symbol }
}

fn side(from: sdk::OrderSide) -> Side {
    match from {
        sdk::OrderSide::Buy => Side::Buy,
        sdk::OrderSide::Sell => Side::Sell,
    }
}

fn margin_mode(from: sdk::MarginMode) -> MarginMode {
    match from {
        sdk::MarginMode::Cross => MarginMode::Cross,
        sdk::MarginMode::Isolated => MarginMode::Isolated,
    }
}

fn fee(from: sdk::Fee) -> Fee {
    Fee { currency: from.asset, cost: number(from.amount), rate: None }
}

fn time(ts_us: Option<TsUs>) -> (TsUs, TsPrecision) {
    let ts_us = time_or_now(ts_us);
    (ts_us, precision([ts_us]))
}

/// Whether a contract settles in the coin it trades, like `BTC/USD:BTC`.
fn is_inverse(symbol: &str) -> bool {
    let base = symbol.split('/').next();
    symbol.split_once(':').is_some_and(|(_, settle)| settle.split('-').next() == base)
}

/// The value of an amount in the currency the symbol is paid in. The size of an
/// inverse contract is in the quote currency.
fn value(symbol: &str, amount: Decimal, price: Option<Decimal>) -> Option<f64> {
    let price = price.filter(|price| *price > Decimal::ZERO)?;
    let value = if is_inverse(symbol) { amount.checked_div(price) } else { amount.checked_mul(price) };
    value.map(number)
}

/// The currencies by name, without the empty ones.
pub fn balances(from: sdk::Balances) -> Vec<Balance> {
    let held = from.assets.into_iter().filter(|held| !held.total.is_zero() || !held.available.is_zero());
    let mut balances: Vec<Balance> = held
        .map(|held| Balance {
            currency: held.asset,
            free: Some(number(held.available)),
            used: Some(number((held.total - held.available).max(Decimal::ZERO))),
            total: Some(number(held.total)),
        })
        .collect();
    balances.sort_unstable_by(|a, b| a.currency.cmp(&b.currency));
    balances
}

pub fn order(exchange: &str, market: Market, from: sdk::Order) -> Order {
    let limit = match from.order_type {
        Some(kind) => {
            matches!(kind, sdk::OrderType::Limit | sdk::OrderType::StopLimit | sdk::OrderType::TakeProfitLimit)
        }
        None => from.price.is_some(),
    };
    let status = match from.status {
        sdk::OrderStatus::Filled => OrderStatus::Closed,
        sdk::OrderStatus::Cancelled => OrderStatus::Canceled,
        sdk::OrderStatus::Rejected => OrderStatus::Rejected,
        sdk::OrderStatus::Expired => OrderStatus::Expired,
        _ => OrderStatus::Open,
    };
    let post_only = |rule| matches!(rule, sdk::TimeInForce::PostOnly | sdk::TimeInForce::GTX);
    let time_in_force = |rule| match rule {
        sdk::TimeInForce::GTC => "GTC",
        sdk::TimeInForce::IOC => "IOC",
        sdk::TimeInForce::FOK => "FOK",
        sdk::TimeInForce::PostOnly | sdk::TimeInForce::GTX => "PO",
    };
    let cost = if from.filled.is_zero() { Some(0.0) } else { value(&from.symbol, from.filled, from.avg_price) };
    let (ts_us, ts_precision) = time(from.created_us.or(from.updated_us));
    Order {
        instrument: at(exchange, market, from.symbol),
        id: from.order_id,
        client_order_id: from.client_order_id.filter(|id| !id.is_empty()),
        kind: if limit { "limit" } else { "market" }.to_owned(),
        side: side(from.side),
        status,
        price: from.price.and_then(positive),
        trigger_price: from.trigger_price.and_then(positive),
        take_profit_price: None,
        stop_loss_price: None,
        average: from.avg_price.and_then(positive),
        // An order for a sum of money has no amount until it is filled.
        amount: number(from.quantity.unwrap_or(from.filled)),
        filled: number(from.filled),
        remaining: from.quantity.map(|quantity| number((quantity - from.filled).max(Decimal::ZERO))),
        cost,
        reduce_only: Some(from.reduce_only),
        post_only: from.time_in_force.map(post_only),
        time_in_force: from.time_in_force.map(|rule| time_in_force(rule).to_owned()),
        fee: from.fee.map(fee),
        ts_us,
        ts_precision,
        updated_ts_us: from.updated_us.filter(|ts_us| *ts_us > 0),
    }
}

/// An order that the exchange took: what was asked for, with what the exchange said about it.
pub fn placed(exchange: &str, asked: &OrderRequest, sent: sdk::OrderRequest, ack: sdk::OrderAck) -> Order {
    let quantity = match sent.amount {
        sdk::Amount::Base(quantity) => Some(quantity),
        sdk::Amount::Quote(_) => None,
    };
    let taken = sdk::Order {
        client_order_id: ack.client_order_id.or(sent.client_order_id),
        order_type: Some(sent.order_type),
        price: sent.price,
        trigger_price: sent.trigger_price,
        quantity: ack.quantity.or(quantity),
        filled: ack.filled.unwrap_or_default(),
        avg_price: ack.avg_price,
        time_in_force: sent.time_in_force,
        reduce_only: sent.reduce_only,
        created_us: ack.ts_us,
        ..sdk::Order::new(ack.order_id, sent.symbol, sent.side, ack.status, "")
    };
    // A price here means that the exchange keeps the exit, so one that it refused is not shown.
    let kept = |leg: sdk::ExitLeg, price: Option<f64>, what| match leg {
        sdk::ExitLeg::Failed { error } => {
            tracing::warn!("{exchange}: the {what} of an order was not placed: {error}");
            None
        }
        _ => price,
    };
    Order {
        take_profit_price: kept(ack.take_profit, asked.take_profit, "take profit"),
        stop_loss_price: kept(ack.stop_loss, asked.stop_loss, "stop loss"),
        ..order(exchange, asked.market, taken)
    }
}

pub fn my_trade(exchange: &str, market: Market, from: sdk::Fill) -> MyTrade {
    let (ts_us, ts_precision) = time(Some(from.ts_us));
    MyTrade {
        cost: value(&from.symbol, from.quantity, Some(from.price)),
        instrument: at(exchange, market, from.symbol),
        id: from.fill_id,
        order_id: Some(from.order_id).filter(|id| !id.is_empty()),
        side: side(from.side),
        price: number(from.price),
        amount: number(from.quantity),
        fee: from.fee.map(fee),
        taker_or_maker: from.is_maker.map(|maker| if maker { LiquidityRole::Maker } else { LiquidityRole::Taker }),
        ts_us,
        ts_precision,
    }
}

/// `None`: nothing is held.
pub fn position(exchange: &str, market: Market, from: sdk::Position) -> Option<Position> {
    let quantity = from.quantity.abs();
    if quantity.is_zero() {
        return None;
    }
    let price = [from.mark_price, from.entry_price].into_iter().flatten().find(|price| *price > Decimal::ZERO);
    let (ts_us, ts_precision) = time(from.updated_us);
    Some(Position {
        notional: value(&from.symbol, quantity, price),
        instrument: at(exchange, market, from.symbol),
        side: match from.side {
            sdk::PositionSide::Long => PositionSide::Long,
            sdk::PositionSide::Short => PositionSide::Short,
        },
        contracts: number(quantity),
        contract_size: Some(1.0),
        entry_price: from.entry_price.and_then(positive),
        mark_price: from.mark_price.and_then(positive),
        liquidation_price: from.liquidation_price.and_then(positive),
        unrealized_pnl: from.unrealized_pnl.map(number),
        leverage: from.leverage.and_then(positive),
        margin_mode: from.margin_mode.map(margin_mode),
        collateral: from.margin.and_then(positive),
        ts_us,
        ts_precision,
    })
}

/// The leverage in use, by symbol. A long and a short held at once have one each.
pub fn leverages(positions: Vec<sdk::Position>) -> Vec<Leverage> {
    let mut found: BTreeMap<String, Leverage> = BTreeMap::new();
    for position in positions {
        let Some(leverage) = position.leverage.and_then(positive) else { continue };
        let setting = found.entry(position.symbol.clone()).or_insert_with(|| Leverage {
            symbol: position.symbol,
            leverage: None,
            long_leverage: None,
            short_leverage: None,
            margin_mode: position.margin_mode.map(margin_mode),
            source: LeverageSource::Position,
        });
        let kept = match position.side {
            _ if !position.hedged => &mut setting.leverage,
            sdk::PositionSide::Long => &mut setting.long_leverage,
            sdk::PositionSide::Short => &mut setting.short_leverage,
        };
        *kept = Some(leverage);
    }
    found.into_values().collect()
}

pub fn leverage_market(from: &sdk::Instrument) -> LeverageMarket {
    LeverageMarket {
        symbol: from.symbol.clone(),
        market_type: LeverageMarketType::Swap,
        min_leverage: from.max_leverage.map(|_| 1.0),
        max_leverage: from.max_leverage.map(f64::from),
    }
}

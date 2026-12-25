use serde::Deserialize;
use serde_json::Value;

use super::{Answered, answer, not_served};
use crate::app::App;
use crate::contract::{
    ApiError, Channel, ChannelKind, DataType, ErrorCode, Exchanges, FOOTPRINT_MAX_BARS, Instrument, Market, Symbols,
    Timeframe, TsUs,
};
use crate::market::{Pick, Registry};

/// The input of `market.symbols`.
#[derive(Deserialize)]
struct Place {
    exchange: String,
    #[serde(default)]
    market: Market,
    provider: Option<String>,
}

/// The input of the commands about one symbol.
#[derive(Deserialize)]
struct Query {
    #[serde(flatten)]
    at: Instrument,
    provider: Option<String>,
    #[serde(default)]
    timeframe: Timeframe,
    since_us: Option<TsUs>,
    limit: Option<usize>,
}

fn parse<T: for<'de> Deserialize<'de>>(input: Value) -> Result<T, ApiError> {
    serde_json::from_value(input).map_err(|error| ApiError::because(ErrorCode::BadRequest, &error.to_string()))
}

pub async fn run(app: &App, name: &str, input: Value) -> Result<Answered, ApiError> {
    let registry = &app.registry;
    match name {
        "market.exchanges" => return answer(&Exchanges { exchanges: registry.exchanges().await }, None),
        "market.symbols" => return symbols(registry, parse(input)?).await,
        _ => {}
    }
    let Query { at, provider, timeframe, since_us, limit } = parse(input)?;
    let pick =
        |data| Pick { exchange: &at.exchange, market: at.market, data, pinned: provider.as_deref(), live: false };
    match name {
        "market.info" => {
            let (info, by) = registry.call(pick(None), |p| p.info(&at)).await?;
            let missing =
                || ApiError::with(ErrorCode::NotFound, format!("{} does not list {}", at.exchange, at.symbol));
            answer(&info.ok_or_else(missing)?, Some(by))
        }
        "market.ticker" => {
            let (ticker, by) = registry.call(pick(Some(DataType::Ticker)), |p| p.ticker(&at)).await?;
            answer(&ticker, Some(by))
        }
        "market.orderbook" => {
            let (book, by) = registry.call(pick(Some(DataType::Orderbook)), |p| p.order_book(&at, limit)).await?;
            answer(&book, Some(by))
        }
        "market.trades" => {
            let (trades, by) = registry.call(pick(Some(DataType::Trades)), |p| p.trades(&at, since_us, limit)).await?;
            answer(&trades, Some(by))
        }
        "market.candles" => {
            let ask = pick(Some(DataType::Candles));
            let (candles, by) = registry.call(ask, |p| p.candles(&at, timeframe, since_us, limit)).await?;
            answer(&candles, Some(by))
        }
        "market.footprint" => {
            let kind = ChannelKind::Footprint(timeframe);
            let channel = Channel { at: at.clone(), kind, provider: provider.clone() };
            let limit = limit.unwrap_or(FOOTPRINT_MAX_BARS);
            let (footprint, by) = app.hub.footprint(&channel, timeframe, limit).await?;
            answer(&footprint, Some(&by))
        }
        "market.futuresStats" => {
            let (stats, by) = registry.call(pick(Some(DataType::FuturesStats)), |p| p.futures_stats(&at)).await?;
            let missing = || {
                let message = format!("{} has no derivatives market for {}", at.exchange, at.symbol);
                ApiError::with(ErrorCode::NotFound, message)
            };
            answer(&stats.ok_or_else(missing)?, Some(by))
        }
        _ => Err(not_served(name)),
    }
}

async fn symbols(registry: &Registry, Place { exchange, market, provider }: Place) -> Result<Answered, ApiError> {
    let pick = Pick { exchange: &exchange, market, data: None, pinned: provider.as_deref(), live: false };
    let (symbols, by) = registry.call(pick, |p| p.symbols(&exchange, market)).await?;
    let by = by.to_owned();
    answer(&Symbols { exchange: exchange.clone(), market, symbols }, Some(&by))
}

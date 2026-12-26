//! Funding, open interest and the 24h numbers of a perpetual.

use std::sync::Arc;

use tradersdk_providers::exchange as sdk;
use tradersdk_providers::exchange::Exchange;

use super::convert::{change_pct, number};
use super::within;
use crate::contract::{ApiError, ContractKind, ErrorCode, FuturesStats, Instrument, StatsSection, TsPrecision};
use crate::market::Answer;
use crate::time::{HOUR, MS, now_us};

/// The contract of a symbol. A spot symbol gives the contract of its pair,
/// first of all the one that is settled in the quote currency.
fn pick(book: &sdk::InstrumentBook, symbol: &str) -> Option<Arc<sdk::Instrument>> {
    let active = || book.all().iter().filter(|instrument| instrument.active);
    if let Some(exact) = active().find(|instrument| instrument.symbol == symbol) {
        return Some(Arc::clone(exact));
    }
    let (base, rest) = symbol.split_once('/')?;
    let quote = rest.split(':').next().unwrap_or(rest);
    let same = || active().filter(|instrument| instrument.base == base && instrument.quote == quote);
    same().find(|instrument| instrument.settle.as_deref() == Some(quote)).or_else(|| same().next()).cloned()
}

/// The answers of the three calls, sorted into what came and what did not.
#[derive(Default)]
struct Sections {
    unsupported: Vec<StatsSection>,
    failed: Vec<StatsSection>,
}

impl Sections {
    fn take<T>(&mut self, section: StatsSection, answer: Answer<T>) -> Result<T, ApiError> {
        answer.inspect_err(|error| {
            let list = if error.code == ErrorCode::NotSupported { &mut self.unsupported } else { &mut self.failed };
            list.push(section);
        })
    }
}

pub async fn read(exchange: &dyn Exchange, at: &Instrument) -> Answer<Option<FuturesStats>> {
    let book = within(exchange.instruments()).await?;
    let Some(found) = pick(&book, &at.symbol) else { return Ok(None) };
    let symbol = found.symbol.as_str();
    let (ticker, funding, interest) = tokio::join!(
        within(exchange.ticker(symbol)),
        within(exchange.funding_rate(symbol)),
        within(exchange.open_interest(symbol)),
    );

    let mut sections = Sections::default();
    let ticker = sections.take(StatsSection::Ticker, ticker);
    let funding = sections.take(StatsSection::FundingRate, funding).ok();
    let interest = sections.take(StatsSection::OpenInterest, interest).ok();
    let ticker = match ticker {
        Err(error) if funding.is_none() && interest.is_none() => return Err(error),
        ticker => ticker.ok(),
    };

    let now_us = now_us() / MS * MS;
    let last = ticker.as_ref().and_then(|ticker| ticker.last);
    let mark = ticker.as_ref().and_then(|ticker| ticker.mark);
    let linear = found.kind == sdk::InstrumentKind::Linear;
    let interest_value = interest.as_ref().and_then(|interest| {
        interest.value.or_else(|| {
            // Sizes of inverse contracts are in the quote currency already.
            if linear { Some(interest.quantity * mark.or(last)?) } else { Some(interest.quantity) }
        })
    });
    Ok(Some(FuturesStats {
        exchange: at.exchange.clone(),
        market: at.market,
        symbol: found.symbol.clone(),
        requested_symbol: at.symbol.clone(),
        kind: ContractKind::Swap,
        base: Some(found.base.clone()),
        quote: Some(found.quote.clone()),
        settle: found.settle.clone(),
        linear: Some(linear),
        contract_size: Some(1.0),
        expiry_ts_us: None,
        last_price: last.map(number),
        mark_price: mark.map(number),
        index_price: ticker.as_ref().and_then(|ticker| ticker.index).map(number),
        change_24h_pct: ticker.as_ref().and_then(|ticker| change_pct(ticker.open_24h, ticker.last)),
        volume_24h_quote: ticker.as_ref().and_then(|ticker| ticker.turnover_24h).map(number),
        funding_rate: funding.as_ref().map(|funding| number(funding.rate)),
        predicted_funding_rate: None,
        funding_interval_hours: funding
            .as_ref()
            .and_then(|funding| funding.interval_us)
            .filter(|us| *us > 0)
            .map(|us| us as f64 / HOUR as f64),
        next_funding_ts_us: funding.as_ref().map(|funding| funding.funding_us).filter(|us| *us > now_us),
        open_interest: interest.as_ref().map(|interest| number(interest.quantity)),
        open_interest_value: interest_value.map(number),
        ts_us: now_us,
        ts_precision: TsPrecision::Ms,
        unsupported: sections.unsupported,
        failed: sections.failed,
    }))
}

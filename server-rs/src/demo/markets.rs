//! The markets of the demo venue: which symbols exist, their steps and their fees.

use std::sync::LazyLock;

use regex_lite::Regex;

use super::rng::{fnv1a, unit};
use crate::contract::{ApiError, ErrorCode};
use crate::time::{DAY, HOUR, civil_from_days, days_from_civil};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarketType {
    Spot,
    Swap,
    Future,
}

#[derive(Clone, Debug)]
pub struct DemoMarket {
    pub symbol: String,
    pub base: String,
    pub quote: String,
    pub kind: MarketType,
    /// Expiry of a dated future, µs.
    pub expiry_us: Option<i64>,
    pub active: bool,
    pub price_decimals: usize,
    pub amount_decimals: usize,
    pub tick: f64,
    pub step: f64,
    /// Smallest order value in quote currency.
    pub min_cost: f64,
}

impl DemoMarket {
    pub fn contract(&self) -> bool {
        self.kind != MarketType::Spot
    }

    /// What a contract pays and is paid in.
    pub fn settle(&self) -> Option<&str> {
        self.contract().then_some(self.quote.as_str())
    }

    pub fn maker(&self) -> f64 {
        if self.contract() { 0.0002 } else { 0.001 }
    }

    pub fn taker(&self) -> f64 {
        if self.contract() { 0.0005 } else { 0.001 }
    }

    pub fn max_leverage(&self) -> Option<f64> {
        self.contract().then_some(match self.base.as_str() {
            "BTC" => 125.0,
            "ETH" => 100.0,
            _ => 50.0,
        })
    }
}

const ANCHORS_USD: [(&str, f64); 10] = [
    ("BTC", 64_000.0),
    ("ETH", 3_200.0),
    ("SOL", 145.0),
    ("BNB", 580.0),
    ("XRP", 0.52),
    ("DOGE", 0.12),
    ("ADA", 0.45),
    ("TON", 5.5),
    ("LINK", 14.0),
    ("AVAX", 28.0),
];
const STABLECOINS: [&str; 7] = ["USDT", "USDC", "USD", "FDUSD", "DAI", "TUSD", "BUSD"];
const EXTRA_SPOT: [&str; 4] = ["ETH/BTC", "SOL/BTC", "BTC/USDC", "ETH/USDC"];
const SWAP_BASES: [&str; 5] = ["BTC", "ETH", "SOL", "XRP", "DOGE"];
const FUTURE_BASES: [&str; 1] = ["BTC"];

/// `STEPS[d]` is 10^-d.
const STEPS: [f64; 9] = [1.0, 0.1, 0.01, 0.001, 0.0001, 0.00001, 0.000001, 0.0000001, 0.00000001];

static SYMBOL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([A-Z0-9]{1,20})/([A-Z0-9]{1,20})(?::([A-Z0-9]{1,20})(?:-(\d{6}))?)?$").expect("a valid pattern")
});

pub fn is_stablecoin(code: &str) -> bool {
    STABLECOINS.contains(&code)
}

/// The price in USD a currency moves around.
pub fn anchor_usd(code: &str) -> f64 {
    if is_stablecoin(code) {
        return 1.0;
    }
    if let Some((_, usd)) = ANCHORS_USD.iter().find(|(known, _)| *known == code) {
        return *usd;
    }
    let raw = 10f64.powf(-2.0 + 5.0 * unit(0, [i64::from(fnv1a(code)), 0, 0, 0]));
    significant(raw, 3)
}

/// The value with that many significant digits.
fn significant(value: f64, digits: usize) -> f64 {
    format!("{value:.*e}", digits - 1).parse().unwrap_or(value)
}

fn decimals_for_price(price: f64) -> usize {
    (5.0 - price.log10().floor()).clamp(2.0, 8.0) as usize
}

fn decimals_for_amount(base_usd: f64) -> usize {
    (base_usd.log10().floor() + 1.0).clamp(0.0, 8.0) as usize
}

/// 08:00 UTC of the last Friday of a month.
fn last_friday_us(year: i64, month: i64) -> i64 {
    let last = days_from_civil(year, month + 1, 1) - 1;
    // 1970-01-01 was a Thursday, so a Friday is a day whose number leaves 1.
    (last - (last - 1).rem_euclid(7)) * DAY + 8 * HOUR
}

/// The next expiries of the quarterly futures.
fn quarterly_expiries(now_us: i64, count: usize) -> Vec<i64> {
    let (year, month, _) = civil_from_days(now_us.div_euclid(DAY));
    let first = (month - 1) / 3 * 3 + 3;
    (0..)
        .map(|quarter| last_friday_us(year, first + quarter * 3))
        .filter(|expiry| *expiry > now_us)
        .take(count)
        .collect()
}

fn expiry_code(expiry_us: i64) -> String {
    let (year, month, day) = civil_from_days(expiry_us.div_euclid(DAY));
    format!("{:02}{month:02}{day:02}", year % 100)
}

fn expiry_from_code(code: &str, now_us: i64) -> Option<i64> {
    let part = |from: usize| code.get(from..from + 2)?.parse::<i64>().ok();
    let (yy, month, day) = (part(0)?, part(2)?, part(4)?);
    let now_year = civil_from_days(now_us.div_euclid(DAY)).0;
    let mut year = now_year - now_year % 100 + yy;
    if year < now_year - 50 {
        year += 100;
    } else if year >= now_year + 50 {
        year -= 100;
    }
    let days = days_from_civil(year, month, day);
    (civil_from_days(days) == (year, month, day)).then_some(days * DAY + 8 * HOUR)
}

/// The market of a symbol at a time. Any well-formed pair exists, at an invented price.
pub fn market_for(symbol: &str, now_us: i64) -> Result<DemoMarket, ApiError> {
    let unknown = || ApiError::new(ErrorCode::BadSymbol);
    let parts = SYMBOL.captures(symbol).ok_or_else(unknown)?;
    let part = |i: usize| parts.get(i).map(|m| m.as_str());
    let (base, quote) = (part(1).unwrap_or_default(), part(2).unwrap_or_default());
    // Linear contracts only: they settle in the quote currency.
    if base == quote || part(3).is_some_and(|settle| settle != quote) {
        return Err(unknown());
    }
    let expiry_us = part(4).map(|code| expiry_from_code(code, now_us).ok_or_else(unknown)).transpose()?;
    let kind = match (part(3), expiry_us) {
        (None, _) => MarketType::Spot,
        (Some(_), None) => MarketType::Swap,
        (Some(_), Some(_)) => MarketType::Future,
    };
    let base_usd = anchor_usd(base);
    let price_decimals = decimals_for_price(base_usd / anchor_usd(quote));
    let amount_decimals = decimals_for_amount(base_usd);
    Ok(DemoMarket {
        symbol: symbol.to_owned(),
        base: base.to_owned(),
        quote: quote.to_owned(),
        kind,
        expiry_us,
        active: expiry_us.is_none_or(|expiry| expiry > now_us),
        price_decimals,
        amount_decimals,
        tick: STEPS[price_decimals],
        step: STEPS[amount_decimals],
        min_cost: if is_stablecoin(quote) { 5.0 } else { significant(5.0 / anchor_usd(quote), 1) },
    })
}

/// The symbols the venue lists at a time, spot or contracts.
pub fn listed_symbols(contracts: bool, now_us: i64) -> Vec<String> {
    if !contracts {
        let pairs = ANCHORS_USD.iter().map(|(base, _)| format!("{base}/USDT"));
        return pairs.chain(EXTRA_SPOT.iter().map(ToString::to_string)).collect();
    }
    let swaps = SWAP_BASES.iter().map(|base| format!("{base}/USDT:USDT"));
    let expiries = quarterly_expiries(now_us, 2);
    let futures = FUTURE_BASES
        .iter()
        .flat_map(|base| expiries.iter().map(move |expiry| format!("{base}/USDT:USDT-{}", expiry_code(*expiry))));
    swaps.chain(futures).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::parse_clock;

    #[test]
    fn futures_expire_on_the_last_friday_of_a_quarter() {
        let now = parse_clock("2026-12-24T00:00:00Z").unwrap();
        assert_eq!(quarterly_expiries(now, 2).into_iter().map(expiry_code).collect::<Vec<_>>(), ["261225", "270326"]);
        let after = parse_clock("2026-12-25T08:00:00Z").unwrap();
        assert_eq!(quarterly_expiries(after, 2).into_iter().map(expiry_code).collect::<Vec<_>>(), ["270326", "270625"]);
        assert!(!market_for("BTC/USDT:USDT-261225", after).unwrap().active);
    }

    #[test]
    fn steps_follow_the_price() {
        let now = parse_clock("2026-12-24T00:00:00Z").unwrap();
        let btc = market_for("BTC/USDT", now).unwrap();
        assert_eq!((btc.tick, btc.step, btc.min_cost), (0.01, 0.00001, 5.0));
        let doge = market_for("DOGE/USDT:USDT", now).unwrap();
        assert_eq!((doge.tick, doge.step, doge.contract()), (0.000001, 1.0, true));
    }

    #[test]
    fn refuses_what_it_does_not_list() {
        for symbol in ["", "BTC", "btc/usdt", "BTC/BTC", "BTC/USDT:BTC", "BTC/USDT:USDT-261331"] {
            assert_eq!(market_for(symbol, 1).unwrap_err().code, ErrorCode::BadSymbol, "{symbol}");
        }
    }
}

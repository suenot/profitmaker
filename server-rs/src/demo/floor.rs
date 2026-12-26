//! One demo exchange as its paper accounts see it: prices at any time and the numbers of what
//! they do.

use std::collections::HashMap;

use super::data::Feed;
use super::markets::{DemoMarket, market_for};
use crate::contract::{ApiError, Side};
use crate::time::{MINUTE, SECOND};

const MAX_FEEDS: usize = 256;
const MAX_CACHED_MINUTES: usize = 20_000;

struct Quoted {
    feed: Feed,
    /// The highest bid and the lowest ask on the 60 whole seconds of a minute.
    minutes: HashMap<i64, (f64, f64)>,
}

pub struct Floor {
    seed: u32,
    exchange: String,
    quoted: HashMap<String, Quoted>,
    last_id: u64,
}

impl Floor {
    /// The ids of orders, trades and movements start after `first_id`.
    pub fn new(seed: u32, exchange: &str, first_id: u64) -> Self {
        Self { seed, exchange: exchange.to_owned(), quoted: HashMap::new(), last_id: first_id }
    }

    pub fn next_id(&mut self) -> u64 {
        self.last_id += 1;
        self.last_id
    }

    pub fn exchange(&self) -> &str {
        &self.exchange
    }

    pub fn market(&self, symbol: &str, t_us: i64) -> Result<DemoMarket, ApiError> {
        market_for(symbol, t_us)
    }

    fn quoted(&mut self, market: &DemoMarket) -> &mut Quoted {
        if self.quoted.len() >= MAX_FEEDS && !self.quoted.contains_key(&market.symbol) {
            self.quoted.clear();
        }
        self.quoted.entry(market.symbol.clone()).or_insert_with(|| Quoted {
            feed: Feed::new(self.seed, &self.exchange, market.clone()),
            minutes: HashMap::new(),
        })
    }

    pub fn price(&mut self, market: &DemoMarket, t_us: i64) -> f64 {
        self.quoted(market).feed.price_at(t_us)
    }

    /// The best bid and ask.
    pub fn best(&mut self, market: &DemoMarket, t_us: i64) -> (f64, f64) {
        self.quoted(market).feed.best(t_us)
    }

    /// The first whole second after `from_us` and up to `to_us` when the book reaches a limit price.
    pub fn first_cross(
        &mut self,
        market: &DemoMarket,
        side: Side,
        limit: f64,
        from_us: i64,
        to_us: i64,
    ) -> Option<i64> {
        let Quoted { feed, minutes } = self.quoted(market);
        let reached = |(bid, ask): (f64, f64)| match side {
            Side::Buy => ask <= limit,
            Side::Sell => bid >= limit,
        };
        let mut t = (from_us.div_euclid(SECOND) + 1) * SECOND;
        while t <= to_us {
            // A minute whose best prices do not reach the limit is skipped at once.
            if t % MINUTE == 0 && t + MINUTE - SECOND <= to_us {
                if minutes.len() >= MAX_CACHED_MINUTES {
                    minutes.clear();
                }
                let extremes = *minutes.entry(t / MINUTE).or_insert_with(|| {
                    (0..60)
                        .map(|second| feed.best(t + second * SECOND))
                        .fold((f64::NEG_INFINITY, f64::INFINITY), |(high, low), (bid, ask)| {
                            (high.max(bid), low.min(ask))
                        })
                });
                if !reached(extremes) {
                    t += MINUTE;
                    continue;
                }
            }
            if reached(feed.best(t)) {
                return Some(t);
            }
            t += SECOND;
        }
        None
    }
}

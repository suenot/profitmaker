//! The price model: a random walk of smooth noise over 12 time scales, shared by all symbols.

use std::f64::consts::FRAC_1_SQRT_2;

use super::markets::{DemoMarket, MarketType, anchor_usd, is_stablecoin};
use super::rng::{fnv1a, unit, value_noise};
use crate::time::{DAY, HOUR, SECOND};

const OCTAVES: usize = 12;

/// One noise series. It remembers the cell of every scale, so nearby times cost no hashing.
struct Series {
    key: i64,
    cell: [i64; OCTAVES],
    from: [f64; OCTAVES],
    to: [f64; OCTAVES],
}

impl Series {
    fn new(name: &str) -> Self {
        Self { key: i64::from(fnv1a(name)), cell: [i64::MIN; OCTAVES], from: [0.0; OCTAVES], to: [0.0; OCTAVES] }
    }

    fn at(&mut self, seed: u32, t_us: i64) -> f64 {
        let (mut period, mut amplitude, mut sum) = (15 * SECOND, 4.35e-4, 0.0);
        for k in 0..OCTAVES {
            let cell = t_us.div_euclid(period);
            if cell != self.cell[k] {
                let draw = |i: i64| 2.0 * unit(seed, [self.key, k as i64, i, 0]) - 1.0;
                self.from[k] =
                    if self.cell[k] != i64::MIN && cell == self.cell[k] + 1 { self.to[k] } else { draw(cell) };
                self.to[k] = draw(cell + 1);
                self.cell[k] = cell;
            }
            let f = (t_us - cell * period) as f64 / period as f64;
            let s = f * f * (3.0 - 2.0 * f);
            sum += amplitude * (self.from[k] + (self.to[k] - self.from[k]) * s);
            period *= 4;
            amplitude *= 2.0;
        }
        sum
    }
}

/// The value of one currency in USD; a stablecoin does not move.
struct Leg {
    anchor_ln: f64,
    series: Option<Series>,
}

impl Leg {
    fn new(code: &str) -> Self {
        Self { anchor_ln: anchor_usd(code).ln(), series: (!is_stablecoin(code)).then(|| Series::new(code)) }
    }

    fn log_usd(&mut self, seed: u32, market: f64, t_us: i64) -> f64 {
        match &mut self.series {
            None => 0.0,
            Some(series) => self.anchor_ln + FRAC_1_SQRT_2 * (market + series.at(seed, t_us)),
        }
    }
}

/// The prices of one market of one exchange.
pub struct Prices {
    seed: u32,
    market: Series,
    base: Leg,
    quote: Leg,
    basis: f64,
    premium_key: u32,
    kind: MarketType,
    expiry_us: Option<i64>,
}

impl Prices {
    pub fn new(seed: u32, exchange: &str, market: &DemoMarket) -> Self {
        let draw = unit(seed, [i64::from(fnv1a(exchange)), i64::from(fnv1a(&market.base)), 7, 0]);
        Self {
            seed,
            market: Series::new("market"),
            base: Leg::new(&market.base),
            quote: Leg::new(&market.quote),
            basis: 1.0 + (draw - 0.5) * 0.0008,
            premium_key: fnv1a(&format!("{}:premium", market.base)),
            kind: market.kind,
            expiry_us: market.expiry_us,
        }
    }

    /// The base currency in USD.
    pub fn base_usd(&mut self, t_us: i64) -> f64 {
        let market = self.market.at(self.seed, t_us);
        self.base.log_usd(self.seed, market, t_us).exp()
    }

    /// The price without the basis of the exchange and the premium of the contract.
    pub fn index(&mut self, t_us: i64) -> f64 {
        let market = self.market.at(self.seed, t_us);
        let base = self.base.log_usd(self.seed, market, t_us);
        (base - self.quote.log_usd(self.seed, market, t_us)).exp()
    }

    /// How far a perpetual contract trades above its index.
    pub fn premium(&self, t_us: i64) -> f64 {
        let slow = i64::from((self.premium_key ^ 0x5bd1_e995) as i32);
        0.0001
            + 0.00025 * value_noise(self.seed, i64::from(self.premium_key), HOUR, t_us)
            + 0.00025 * value_noise(self.seed, slow, 8 * HOUR, t_us)
    }

    pub fn mid(&mut self, t_us: i64) -> f64 {
        let spot = self.index(t_us) * self.basis;
        match self.kind {
            MarketType::Spot => spot,
            MarketType::Swap => spot * (1.0 + self.premium(t_us)),
            MarketType::Future => {
                let left = (self.expiry_us.unwrap_or(t_us) - t_us).max(0) as f64 / (365 * DAY) as f64;
                spot * (0.05 * left + self.premium(t_us)).exp()
            }
        }
    }
}

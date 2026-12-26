//! What the demo venue answers: book, trades, candles, ticker and futures stats of one market.
//! Every answer is a function of the seed, the exchange, the symbol and the time.

use super::markets::{DemoMarket, MarketType, is_stablecoin};
use super::prices::Prices;
use super::rng::{fnv1a, unit, value_noise};
use crate::contract::{Candle, Level, Side, Trade};
use crate::time::{DAY, HOUR, MINUTE, MS, SECOND};

/// The book and the prices change four times a second.
pub const BUCKET: i64 = 250 * MS;
const FUNDING_INTERVAL: i64 = 8 * HOUR;
const WEEK: i64 = 7 * DAY;
const MAX_BOOK_DEPTH: usize = 1_000;
const MAX_TRADES: usize = 1_000;
const MAX_CANDLES: usize = 1_000;
const CANDLE_SAMPLES: i64 = 32;
const TICKER_SAMPLE: i64 = 15 * MINUTE;
/// How many seconds a request for trades may look through, per trade asked for.
const SLOTS_PER_TRADE: usize = 64;

#[derive(Clone, Copy)]
pub(super) enum Rounding {
    Nearest,
    Down,
    Up,
}

/// Rounds to a number of decimals; a value already on a step stays there.
pub(super) fn snap(value: f64, decimals: usize, rounding: Rounding) -> f64 {
    let scale = 10f64.powi(decimals as i32);
    let scaled = value * scale;
    let nearest = (scaled + 0.5).floor();
    let on_step = (scaled - nearest).abs() <= scaled.abs() * 8.0 * f64::EPSILON;
    let n = match rounding {
        _ if on_step => nearest,
        Rounding::Nearest => nearest,
        Rounding::Down => scaled.floor(),
        Rounding::Up => scaled.ceil(),
    };
    n / scale + 0.0
}

/// The open of the bar a time belongs to; weeks start on Monday.
pub fn candle_open(t_us: i64, bar_us: i64) -> i64 {
    let offset = if bar_us == WEEK { 4 * DAY } else { 0 };
    (t_us - offset).div_euclid(bar_us) * bar_us + offset
}

struct Top {
    ts_us: i64,
    bucket: i64,
    bid: f64,
    ask: f64,
    level_step: f64,
}

#[derive(Clone, Debug)]
pub struct TickerData {
    pub ts_us: i64,
    pub last: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub bid: f64,
    pub ask: f64,
    pub bid_size: f64,
    pub ask_size: f64,
    pub base_volume: f64,
    pub quote_volume: f64,
    pub change_pct: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Funding {
    pub rate: f64,
    pub next_rate: f64,
    pub next_us: i64,
    pub interval_hours: f64,
}

#[derive(Clone, Debug)]
pub struct StatsData {
    pub ticker: TickerData,
    pub index: f64,
    /// Perpetual contracts only.
    pub funding: Option<Funding>,
    pub open_interest: f64,
    pub open_interest_value: f64,
}

/// One market of one exchange, ready to answer.
pub struct Feed {
    seed: u32,
    exchange_key: u32,
    key: i64,
    market: DemoMarket,
    prices: Prices,
}

impl Feed {
    pub fn new(seed: u32, exchange: &str, market: DemoMarket) -> Self {
        let exchange_key = fnv1a(exchange);
        Self {
            seed,
            exchange_key,
            key: i64::from(fnv1a(&market.symbol) ^ exchange_key),
            prices: Prices::new(seed, exchange, &market),
            market,
        }
    }

    fn draw(&self, a: i64, b: i64, c: i64) -> f64 {
        unit(self.seed, [self.key, a, b, c])
    }

    pub fn price_at(&mut self, t_us: i64) -> f64 {
        let mid = self.prices.mid(t_us);
        snap(mid, self.market.price_decimals, Rounding::Nearest).max(self.market.tick)
    }

    fn amount(&self, amount: f64) -> f64 {
        snap(amount, self.market.amount_decimals, Rounding::Down)
    }

    fn top(&mut self, bucket: i64) -> Top {
        let ts_us = bucket * BUCKET;
        let mid = self.prices.mid(ts_us);
        let (tick, decimals) = (self.market.tick, self.market.price_decimals);
        let spread = (mid * 0.0001 * (0.5 + self.draw(bucket, 1, 0))).max(tick);
        let bid = snap(mid - spread / 2.0, decimals, Rounding::Down).max(tick);
        let mut ask = snap(mid + spread / 2.0, decimals, Rounding::Up);
        if ask <= bid {
            ask = snap(bid + tick, decimals, Rounding::Nearest);
        }
        let level_step = snap(mid * 0.00002, decimals, Rounding::Up).max(tick);
        Top { ts_us, bucket, bid, ask, level_step }
    }

    /// The best bid and ask.
    pub fn best(&mut self, t_us: i64) -> (f64, f64) {
        let top = self.top(t_us.div_euclid(BUCKET));
        (top.bid, top.ask)
    }

    fn levels(&self, top: &Top, side: Side, depth: usize, base_usd: f64) -> Vec<Level> {
        let scale = 10f64.powi(self.market.price_decimals as i32);
        let (best, direction, salt) = match side {
            Side::Buy => (top.bid, -1, 3),
            Side::Sell => (top.ask, 1, 2),
        };
        let best = (best * scale).round() as i64;
        let step = (top.level_step * scale).round() as i64;
        let slow = top.bucket.div_euclid(8);
        let mut out = Vec::with_capacity(depth);
        for i in 0..depth * 2 {
            let ticks = best + direction * i as i64 * step;
            if ticks <= 0 || out.len() == depth {
                break;
            }
            if i > 0 && self.draw(ticks, salt, slow) < 0.15 {
                continue;
            }
            let epoch = if i < 3 { top.bucket } else { slow };
            let usd = 250.0 * 100f64.powf(self.draw(ticks, salt + 8, epoch)) * (1.0 + i as f64 / 25.0);
            out.push([ticks as f64 / scale, self.amount(usd / base_usd).max(self.market.step)]);
        }
        out
    }

    /// The time of the book, its bids and its asks.
    pub fn order_book(&mut self, now_us: i64, depth: usize) -> (i64, Vec<Level>, Vec<Level>) {
        let depth = depth.clamp(1, MAX_BOOK_DEPTH);
        let top = self.top(now_us.div_euclid(BUCKET));
        let usd = self.prices.base_usd(top.ts_us);
        (top.ts_us, self.levels(&top, Side::Buy, depth, usd), self.levels(&top, Side::Sell, depth, usd))
    }

    /// The trades of one second, oldest first.
    fn slot_trades(&mut self, slot: i64) -> Vec<Trade> {
        let count = (7.0 * self.draw(slot, 4, 0).powf(1.6)).floor() as i64;
        let mut offsets: Vec<i64> = (0..count).map(|j| (self.draw(slot, 16 + j, 0) * SECOND as f64) as i64).collect();
        offsets.sort_unstable();
        let mut out = Vec::with_capacity(offsets.len());
        for (rank, offset) in (0..).zip(offsets) {
            let ts_us = slot * SECOND + offset;
            let top = self.top(ts_us.div_euclid(BUCKET));
            let (side, price) =
                if self.draw(slot, 32 + rank, 0) < 0.5 { (Side::Buy, top.ask) } else { (Side::Sell, top.bid) };
            let usd = 10.0 * 1000f64.powf(self.draw(slot, 48 + rank, 0));
            let base_usd = self.prices.base_usd(ts_us);
            let amount = self.amount(usd / base_usd).max(self.market.step);
            out.push(Trade { id: (slot * 16 + rank).to_string(), ts_us, price, amount, side });
        }
        out
    }

    /// The first trades from a time on, or the last ones. Oldest first.
    pub fn trades(&mut self, now_us: i64, since_us: Option<i64>, limit: usize) -> Vec<Trade> {
        let count = limit.clamp(1, MAX_TRADES);
        let max_slots = count * SLOTS_PER_TRADE;
        let last_slot = now_us.div_euclid(SECOND);
        let mut out = Vec::with_capacity(count);
        if let Some(since) = since_us {
            for slot in (since.div_euclid(SECOND)..=last_slot).take(max_slots) {
                out.extend(self.slot_trades(slot).into_iter().filter(|t| t.ts_us >= since && t.ts_us <= now_us));
                if out.len() >= count {
                    break;
                }
            }
            out.truncate(count);
            return out;
        }
        for slot in (0..=last_slot).rev().take(max_slots) {
            out.extend(self.slot_trades(slot).into_iter().rev().filter(|t| t.ts_us <= now_us));
            if out.len() >= count {
                break;
            }
        }
        out.truncate(count);
        out.reverse();
        out
    }

    /// The first bars from a time on, or the last ones. Oldest first.
    pub fn candles(&mut self, now_us: i64, bar_us: i64, since_us: Option<i64>, limit: usize) -> Vec<Candle> {
        let count = limit.clamp(1, MAX_CANDLES);
        let current = candle_open(now_us, bar_us);
        let first = match since_us {
            None => current - (count as i64 - 1) * bar_us,
            Some(since) => {
                let open = candle_open(since, bar_us);
                if open < since { open + bar_us } else { open }
            }
        };
        let opens = (0..count as i64).map(|i| first + i * bar_us).take_while(|open| *open <= current);
        opens.map(|open| self.candle(open, bar_us, now_us)).collect()
    }

    fn candle(&mut self, open_us: i64, bar_us: i64, now_us: i64) -> Candle {
        let end = (open_us + bar_us).min(now_us.div_euclid(BUCKET) * BUCKET);
        let (open, close) = (self.price_at(open_us), self.price_at(end));
        let (mut high, mut low) = (open.max(close), open.min(close));
        let step = bar_us / CANDLE_SAMPLES;
        for i in 1..CANDLE_SAMPLES {
            let t = open_us + i * step;
            if t >= end {
                break;
            }
            let price = self.price_at(t);
            (high, low) = (high.max(price), low.min(price));
        }
        let busy = 0.4 + 1.2 * self.draw(open_us / MINUTE, bar_us / MINUTE, 5);
        let usd = self.prices.base_usd(open_us);
        let full = self.daily_volume(usd) * (bar_us as f64 / DAY as f64) * busy;
        let done = (end - open_us).max(0) as f64 / bar_us as f64;
        Candle { ts_us: open_us, open, high, low, close, volume: self.amount(full * done) }
    }

    fn daily_notional_usd(&self) -> f64 {
        match self.market.base.as_str() {
            "BTC" => 1.5e9,
            "ETH" => 7e8,
            base => 2e7 * 10f64.powf(1.5 * unit(self.seed, [i64::from(fnv1a(base)), 11, 0, 0])),
        }
    }

    fn daily_volume(&self, base_usd: f64) -> f64 {
        let quote_share = match self.market.quote.as_str() {
            "USDT" => 1.0,
            quote if is_stablecoin(quote) => 0.25,
            _ => 0.05,
        };
        let kind_share = match self.market.kind {
            MarketType::Spot => 1.0,
            MarketType::Swap => 2.0,
            MarketType::Future => 0.1,
        };
        self.daily_notional_usd() * quote_share * kind_share / base_usd
    }

    pub fn ticker(&mut self, now_us: i64) -> TickerData {
        let top = self.top(now_us.div_euclid(BUCKET));
        let t = top.ts_us;
        // Oldest first: the price series is cheapest to read in the order of time.
        let open = self.price_at(t - DAY);
        let (mut high, mut low) = (open, open);
        let mut sample = ((t - DAY).div_euclid(TICKER_SAMPLE) + 1) * TICKER_SAMPLE;
        while sample < t {
            let price = self.price_at(sample);
            (high, low) = (high.max(price), low.min(price));
            sample += TICKER_SAMPLE;
        }
        let last = self.price_at(t);
        (high, low) = (high.max(last), low.min(last));
        let usd = self.prices.base_usd(t);
        let decimals = self.market.price_decimals;
        let drift = 0.8 + 0.4 * self.draw(t.div_euclid(HOUR), 6, 0);
        let base_volume = self.amount(self.daily_volume(usd) * drift);
        let vwap = snap((open + high + low + last) / 4.0, decimals, Rounding::Nearest);
        let change = snap(last - open, decimals, Rounding::Nearest);
        let first = |levels: Vec<Level>| levels.first().map_or(0.0, |level| level[1]);
        TickerData {
            ts_us: t,
            last,
            open,
            high,
            low,
            bid: top.bid,
            ask: top.ask,
            bid_size: first(self.levels(&top, Side::Buy, 1, usd)),
            ask_size: first(self.levels(&top, Side::Sell, 1, usd)),
            base_volume,
            quote_volume: snap(base_volume * vwap, decimals.min(8), Rounding::Nearest),
            change_pct: snap(change / open * 100.0, 4, Rounding::Nearest),
        }
    }

    /// Funding, open interest and the index of a contract.
    pub fn stats(&mut self, now_us: i64) -> StatsData {
        let ticker = self.ticker(now_us);
        let t = ticker.ts_us;
        let usd = self.prices.base_usd(t);
        let key = i64::from(fnv1a(&format!("{}:oi", self.market.symbol)) ^ self.exchange_key);
        let drift = 1.0 + 0.15 * value_noise(self.seed, key, 6 * HOUR, t);
        let open_interest = self.amount(self.daily_notional_usd() * 0.25 / usd * drift);
        let next_us = (t.div_euclid(FUNDING_INTERVAL) + 1) * FUNDING_INTERVAL;
        StatsData {
            index: snap(self.prices.index(t), self.market.price_decimals, Rounding::Nearest),
            funding: (self.market.kind == MarketType::Swap).then(|| Funding {
                rate: self.funding_rate(t),
                next_rate: self.funding_rate(next_us),
                next_us,
                interval_hours: (FUNDING_INTERVAL / HOUR) as f64,
            }),
            open_interest,
            open_interest_value: snap(open_interest * ticker.last, 2, Rounding::Nearest),
            ticker,
        }
    }

    fn funding_rate(&self, t_us: i64) -> f64 {
        let rate = 0.0001 + 0.5 * (self.prices.premium(t_us) - 0.0001);
        snap(rate.clamp(-0.0075, 0.0075), 8, Rounding::Nearest)
    }
}

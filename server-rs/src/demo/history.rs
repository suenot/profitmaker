//! The two weeks behind a new paper account, so that its history, its balances and its positions
//! have something to show.

use super::floor::Floor;
use super::paper::{NewOrder, Paper, Wallet};
use crate::contract::{ApiError, Side};
use crate::time::{DAY, HOUR, MINUTE};

const HISTORY_DAYS: i64 = 14;

const BTC: &str = "BTC/USDT";
const ETH: &str = "ETH/USDT";
const SOL: &str = "SOL/USDT";
const BTC_SWAP: &str = "BTC/USDT:USDT";
const ETH_SWAP: &str = "ETH/USDT:USDT";

/// The account at the time of a step.
struct Desk<'a> {
    paper: &'a mut Paper,
    floor: &'a mut Floor,
    t_us: i64,
}

type Step = fn(&mut Desk<'_>) -> Result<(), ApiError>;

/// Day, hour and minute of what the owner did.
const STEPS: [((i64, i64, i64), Step); 14] = [
    ((0, 9, 0), |desk| desk.deposit("USDT", 20_000.0)),
    ((0, 9, 1), |desk| desk.deposit("BTC", 0.25)),
    ((0, 9, 2), |desk| desk.deposit("ETH", 3.0)),
    ((1, 3, 17), |desk| desk.trade_worth(SOL, Side::Buy, 5_000.0)),
    ((2, 10, 42), |desk| desk.trade(BTC, Side::Sell, 0.05)),
    ((3, 1, 5), |desk| desk.transfer(Wallet::Future, 5_000.0)),
    ((4, 6, 3), |desk| {
        desk.leverage(BTC_SWAP, 5.0)?;
        desk.trade_worth(BTC_SWAP, Side::Buy, 10_000.0)
    }),
    ((6, 14, 9), |desk| {
        desk.leverage(ETH_SWAP, 10.0)?;
        // The prices are invented, so what is left for a second position is not known in advance.
        let free = desk.paper.free(desk.floor, Wallet::Future, "USDT", desk.t_us);
        desk.trade_worth(ETH_SWAP, Side::Sell, (free * 10.0 * 0.8).min(8_000.0))
    }),
    ((9, 2, 31), |desk| {
        let amount = desk.paper.size(ETH_SWAP).abs() / 2.0;
        desk.order(NewOrder { reduce_only: true, ..NewOrder::new(ETH_SWAP, Side::Buy, amount, None) })
    }),
    ((10, 20, 12), |desk| desk.trade(ETH, Side::Buy, 1.0)),
    ((12, 4, 48), |desk| {
        let free = desk.paper.free(desk.floor, Wallet::Spot, "SOL", desk.t_us);
        desk.trade(SOL, Side::Sell, (free / 2.0).floor().min(10.0))
    }),
    ((13, 1, 20), |desk| desk.transfer(Wallet::Funding, 1_000.0)),
    ((13, 9, 30), |desk| desk.rest(ETH, Side::Sell, 1.0, 1.12)),
    ((13, 18, 6), |desk| desk.rest(BTC, Side::Buy, 0.02, 0.92)),
];

impl Desk<'_> {
    fn deposit(&mut self, currency: &str, amount: f64) -> Result<(), ApiError> {
        self.paper.deposit(self.floor, Wallet::Spot, currency, amount, self.t_us);
        Ok(())
    }

    fn transfer(&mut self, to: Wallet, amount: f64) -> Result<(), ApiError> {
        self.paper.transfer(self.floor, (Wallet::Spot, to), "USDT", amount, self.t_us).map(drop)
    }

    fn leverage(&mut self, symbol: &str, leverage: f64) -> Result<(), ApiError> {
        self.paper.set_leverage(self.floor, symbol, leverage, self.t_us).map(drop)
    }

    fn order(&mut self, order: NewOrder<'_>) -> Result<(), ApiError> {
        self.paper.place(self.floor, order, self.t_us).map(drop)
    }

    fn touch(&mut self, symbol: &str, side: Side) -> Result<f64, ApiError> {
        let market = self.floor.market(symbol, self.t_us)?;
        let (bid, ask) = self.floor.best(&market, self.t_us);
        Ok(if side == Side::Buy { ask } else { bid })
    }

    fn trade(&mut self, symbol: &str, side: Side, amount: f64) -> Result<(), ApiError> {
        self.order(NewOrder::new(symbol, side, amount, None))
    }

    fn trade_worth(&mut self, symbol: &str, side: Side, value: f64) -> Result<(), ApiError> {
        let price = self.touch(symbol, side)?;
        self.trade(symbol, side, value / price)
    }

    /// An order that waits at a share of the price.
    fn rest(&mut self, symbol: &str, side: Side, amount: f64, share: f64) -> Result<(), ApiError> {
        let price = Some(self.touch(symbol, side)? * share);
        self.order(NewOrder::new(symbol, side, amount, price))
    }
}

/// An account opened now that was already used for two weeks.
pub fn used_account(floor: &mut Floor, opened_us: i64) -> Paper {
    let start = opened_us - opened_us.rem_euclid(DAY) - HISTORY_DAYS * DAY;
    let mut paper = Paper::default();
    for ((day, hour, minute), step) in STEPS {
        let t_us = start + day * DAY + hour * HOUR + minute * MINUTE;
        if let Err(refused) = step(&mut Desk { paper: &mut paper, floor, t_us }) {
            // An invented price can make a step impossible: the account goes on without it.
            tracing::debug!(day, hour, minute, ?refused, "a paper account skipped a step of its history");
        }
    }
    paper
}

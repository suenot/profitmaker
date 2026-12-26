//! Traded volume by time and price, from which the bars of every footprint timeframe are added up.

use std::collections::{BTreeMap, BTreeSet};

use super::seen::Seen;
use crate::contract::{FOOTPRINT_MAX_BARS, FootprintBar, Side, Timeframe, Trade, TsUs};
use crate::time::{MINUTE, SECOND};

/// The most price cells of one layer.
const MAX_CELLS: usize = 40_000;
/// The height of a level as a part of the price, before it is rounded to a power of ten.
const FINEST: f64 = 1e-5;
/// How far the price may leave the grid before the cells move to another one.
const REGRID: f64 = 3.0;

/// The levels of the bars that changed, by the open of the bar.
pub type Marks = BTreeMap<TsUs, BTreeSet<i64>>;

/// Amounts by price level: what sellers hit and what buyers took.
type Cells = BTreeMap<i64, [f64; 2]>;

/// The trades of a short time.
struct Slice {
    open: f64,
    open_us: TsUs,
    high: f64,
    low: f64,
    close: f64,
    close_us: TsUs,
    trades: u64,
    cells: Cells,
}

/// Slices of one length. Short timeframes are made from the fine layer, long ones from the coarse.
struct Layer {
    slice_us: i64,
    keep_us: i64,
    /// Powers of ten between the grid of the tape and the levels of the layer.
    coarser: i32,
    slices: BTreeMap<TsUs, Slice>,
    cells: usize,
    /// Slices before it are dropped and do not come back.
    floor: TsUs,
}

impl Layer {
    fn new(slice_us: i64, longest: Timeframe, coarser: i32) -> Self {
        let keep_us = (FOOTPRINT_MAX_BARS as i64 + 1) * longest.us();
        Self { slice_us, keep_us, coarser, slices: BTreeMap::new(), cells: 0, floor: 0 }
    }

    fn put(&mut self, trade: &Trade, exp: i32) {
        let start = open_of(trade.ts_us, self.slice_us);
        if start < self.floor {
            return;
        }
        let Trade { ts_us, price, amount, side, .. } = *trade;
        let slice = self.slices.entry(start).or_insert_with(|| Slice {
            open: price,
            open_us: ts_us,
            high: price,
            low: price,
            close: price,
            close_us: ts_us,
            trades: 0,
            cells: Cells::new(),
        });
        if ts_us < slice.open_us {
            (slice.open, slice.open_us) = (price, ts_us);
        }
        if ts_us >= slice.close_us {
            (slice.close, slice.close_us) = (price, ts_us);
        }
        slice.high = slice.high.max(price);
        slice.low = slice.low.min(price);
        slice.trades += 1;
        let cell = slice.cells.entry(level_of(price, exp + self.coarser)).or_insert_with(|| {
            self.cells += 1;
            [0.0; 2]
        });
        cell[usize::from(side == Side::Buy)] += amount;
    }

    /// Drops slices that are too old, and the oldest ones while there are too many cells.
    fn trim(&mut self, last_us: TsUs) {
        let from = open_of(last_us, self.slice_us) - self.keep_us;
        while let Some((&start, oldest)) = self.slices.first_key_value() {
            if start >= from && (self.cells <= MAX_CELLS || self.slices.len() == 1) {
                break;
            }
            self.cells -= oldest.cells.len();
            self.slices.pop_first();
            self.floor = self.floor.max(from).max(start + self.slice_us);
        }
    }

    fn regrid(&mut self, from: i32, to: i32) {
        self.cells = 0;
        for slice in self.slices.values_mut() {
            let mut cells = Cells::new();
            for (level, amounts) in &slice.cells {
                add_to(&mut cells, level_of(price_of(*level, from + self.coarser), to + self.coarser), amounts);
            }
            self.cells += cells.len();
            slice.cells = cells;
        }
    }

    /// Adds the slices of a bar up, with the levels in `only` or with all of them.
    fn bar(&self, start: TsUs, length: i64, exp: i32, only: Option<&BTreeSet<i64>>) -> Option<FootprintBar> {
        let mut slices = self.slices.range(start..start + length).map(|(_, slice)| slice);
        let first = slices.next()?;
        let Slice { open, high, low, close, trades, .. } = *first;
        let mut bar = FootprintBar { ts_us: start, open, high, low, close, trades, levels: Vec::new() };
        let mut cells = Cells::new();
        let mut add = |slice: &Slice| {
            for (level, amounts) in &slice.cells {
                if only.is_none_or(|only| only.contains(level)) {
                    add_to(&mut cells, *level, amounts);
                }
            }
        };
        add(first);
        for slice in slices {
            bar.high = bar.high.max(slice.high);
            bar.low = bar.low.min(slice.low);
            bar.close = slice.close;
            bar.trades += slice.trades;
            add(slice);
        }
        let level = |(level, [bid, ask]): (i64, [f64; 2])| [price_of(level, exp + self.coarser), tidy(bid), tidy(ask)];
        bar.levels = cells.into_iter().map(level).collect();
        Some(bar)
    }
}

pub struct Tape {
    fine: Layer,
    coarse: Layer,
    seen: Seen,
    /// The power of ten of the grid; `None` before the first trade.
    exp: Option<i32>,
    first_us: TsUs,
    last_us: TsUs,
}

impl Tape {
    pub fn new() -> Self {
        Self {
            fine: Layer::new(5 * SECOND, Timeframe::S30, 0),
            coarse: Layer::new(MINUTE, Timeframe::M5, 1),
            seen: Seen::default(),
            exp: None,
            first_us: TsUs::MAX,
            last_us: TsUs::MIN,
        }
    }

    /// The time of the last trade.
    pub fn last_us(&self) -> Option<TsUs> {
        self.exp.map(|_| self.last_us)
    }

    /// Adds trades in any order; gives back the ones it had not seen, and whether every level changed.
    pub fn add<'a>(&mut self, trades: &[&'a Trade]) -> (Vec<&'a Trade>, bool) {
        let mut added = trades.to_vec();
        added.retain(|trade| self.seen.is_new(&trade.id));
        let (Some(first), Some(last)) = (added.first(), added.last()) else { return (added, false) };
        let exp = *self.exp.get_or_insert_with(|| exp_for(first.price));
        for trade in &added {
            self.fine.put(trade, exp);
            self.coarse.put(trade, exp);
            self.first_us = self.first_us.min(trade.ts_us);
            self.last_us = self.last_us.max(trade.ts_us);
        }
        self.fine.trim(self.last_us);
        self.coarse.trim(self.last_us);
        let regridded = self.regrid(exp, last.price);
        (added, regridded)
    }

    /// The height of a level.
    pub fn price_step(&self, timeframe: Timeframe) -> Option<f64> {
        self.exp.map(|exp| price_of(1, exp + self.layer(timeframe).coarser))
    }

    /// The time from which trades are kept.
    pub fn since_us(&self, timeframe: Timeframe) -> Option<TsUs> {
        self.exp.map(|_| self.first_us.max(self.layer(timeframe).floor))
    }

    /// The last bars, oldest first. A bar that lost a part of its trades is left out.
    pub fn bars(&self, timeframe: Timeframe, limit: usize) -> Vec<FootprintBar> {
        let (layer, length) = (self.layer(timeframe), timeframe.us());
        let mut starts: Vec<TsUs> = layer.slices.keys().map(|ts| open_of(*ts, length)).collect();
        starts.dedup();
        starts.retain(|start| *start >= layer.floor);
        let skipped = starts.len().saturating_sub(limit);
        self.make(layer, length, starts[skipped..].iter().map(|start| (*start, None)))
    }

    /// Remembers which levels the trades changed.
    pub fn mark(&self, timeframe: Timeframe, marks: &mut Marks, trades: &[&Trade]) {
        let Some(exp) = self.exp else { return };
        let exp = exp + self.layer(timeframe).coarser;
        for trade in trades {
            marks.entry(open_of(trade.ts_us, timeframe.us())).or_default().insert(level_of(trade.price, exp));
        }
    }

    /// The marked bars, only with their marked levels.
    pub fn changes(&self, timeframe: Timeframe, marks: &Marks) -> Vec<FootprintBar> {
        let layer = self.layer(timeframe);
        let marked = marks.range(layer.floor..).map(|(start, levels)| (*start, Some(levels)));
        self.make(layer, timeframe.us(), marked)
    }

    fn make<'a>(
        &self,
        layer: &Layer,
        length: i64,
        bars: impl Iterator<Item = (TsUs, Option<&'a BTreeSet<i64>>)>,
    ) -> Vec<FootprintBar> {
        let Some(exp) = self.exp else { return Vec::new() };
        bars.filter_map(|(start, only)| layer.bar(start, length, exp, only)).collect()
    }

    fn layer(&self, timeframe: Timeframe) -> &Layer {
        if timeframe.us() < MINUTE { &self.fine } else { &self.coarse }
    }

    /// Moves the cells to another grid when the price has left the range of this one.
    fn regrid(&mut self, exp: i32, price: f64) -> bool {
        let ratio = level_height(price) / 10_f64.powi(exp);
        if (1.0 / REGRID..10.0 * REGRID).contains(&ratio) {
            return false;
        }
        let to = exp_for(price);
        self.fine.regrid(exp, to);
        self.coarse.regrid(exp, to);
        self.exp = Some(to);
        true
    }
}

fn add_to(cells: &mut Cells, level: i64, [bid, ask]: &[f64; 2]) {
    let cell = cells.entry(level).or_default();
    cell[0] += bid;
    cell[1] += ask;
}

fn open_of(ts_us: TsUs, length: i64) -> TsUs {
    ts_us - ts_us % length
}

fn level_height(price: f64) -> f64 {
    FINEST * if price == 0.0 { 1.0 } else { price.abs() }
}

fn exp_for(price: f64) -> i32 {
    level_height(price).log10().floor() as i32
}

/// Whole powers of ten only multiply or divide: 1e-2 is not exact, 1e2 is.
fn level_of(price: f64, exp: i32) -> i64 {
    let scale = 10_f64.powi(exp.abs());
    ((if exp < 0 { price * scale } else { price / scale }) + 0.5).floor() as i64
}

fn price_of(level: i64, exp: i32) -> f64 {
    let scale = 10_f64.powi(exp.abs());
    if exp < 0 { level as f64 / scale } else { level as f64 * scale }
}

/// Without the noise of adding up: 12 digits.
fn tidy(amount: f64) -> f64 {
    format!("{amount:.11e}").parse().unwrap_or(amount)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: TsUs = 1_800_000_000_000_000;

    fn trade(id: usize, at_s: i64, price: f64, amount: f64, side: Side) -> Trade {
        Trade { id: id.to_string(), ts_us: T0 + at_s * SECOND, price, amount, side }
    }

    fn add(tape: &mut Tape, trades: &[Trade]) -> (usize, bool) {
        let (added, regridded) = tape.add(&trades.iter().collect::<Vec<_>>());
        (added.len(), regridded)
    }

    #[test]
    fn adds_trades_up_by_bar_and_price() {
        let mut tape = Tape::new();
        assert_eq!((tape.last_us(), tape.price_step(Timeframe::M1), tape.since_us(Timeframe::M1)), (None, None, None));
        let trades = [
            trade(1, 2, 50_000.0, 0.1, Side::Buy),
            trade(2, 3, 50_000.4, 0.2, Side::Buy),
            trade(3, 1, 49_990.0, 1.0, Side::Sell),
            trade(4, 7, 50_010.0, 2.0, Side::Sell),
        ];
        assert_eq!(add(&mut tape, &trades), (4, false));
        assert_eq!(add(&mut tape, &trades[..2]), (0, false));
        assert_eq!(tape.last_us(), Some(T0 + 7 * SECOND));
        assert_eq!(tape.price_step(Timeframe::S5), Some(0.1));
        assert_eq!(tape.price_step(Timeframe::M1), Some(1.0));
        assert_eq!(tape.since_us(Timeframe::M1), Some(T0 + SECOND));

        let minute = FootprintBar {
            ts_us: T0,
            open: 49_990.0,
            high: 50_010.0,
            low: 49_990.0,
            close: 50_010.0,
            trades: 4,
            levels: vec![[49_990.0, 1.0, 0.0], [50_000.0, 0.0, 0.3], [50_010.0, 2.0, 0.0]],
        };
        assert_eq!(tape.bars(Timeframe::M1, 60), [minute]);
        let short = tape.bars(Timeframe::S5, 60);
        assert_eq!(short.iter().map(|bar| bar.levels.len()).collect::<Vec<_>>(), [3, 1]);
        assert_eq!(tape.bars(Timeframe::S5, 1), short[1..]);
    }

    #[test]
    fn gives_only_the_marked_levels() {
        let mut tape = Tape::new();
        add(&mut tape, &[trade(1, 0, 100.0, 1.0, Side::Buy), trade(2, 1, 101.0, 1.0, Side::Buy)]);
        let next = trade(3, 2, 101.0, 0.5, Side::Sell);
        add(&mut tape, std::slice::from_ref(&next));
        let mut marks = Marks::new();
        tape.mark(Timeframe::S15, &mut marks, &[&next]);
        let bars = tape.changes(Timeframe::S15, &marks);
        assert_eq!((bars.len(), bars[0].trades, bars[0].close), (1, 3, 101.0));
        assert_eq!(bars[0].levels, [[101.0, 0.5, 1.0]]);
    }

    #[test]
    fn drops_what_no_bar_shows() {
        let mut tape = Tape::new();
        add(&mut tape, &[trade(1, 0, 100.0, 1.0, Side::Buy)]);
        add(&mut tape, &[trade(2, 31 * 60, 100.0, 1.0, Side::Buy)]);
        assert_eq!(tape.bars(Timeframe::S30, 60).len(), 1);
        assert_eq!(tape.bars(Timeframe::M1, 60).len(), 2);
        assert_eq!(tape.since_us(Timeframe::S30), Some(T0 + 30 * SECOND));
        // A late trade does not bring back a dropped slice.
        add(&mut tape, &[trade(3, 1, 100.0, 1.0, Side::Buy)]);
        assert_eq!(tape.bars(Timeframe::S30, 60).len(), 1);
        assert_eq!(tape.bars(Timeframe::M1, 60)[0].trades, 2);
    }

    #[test]
    fn keeps_the_number_of_cells_bounded() {
        let mut tape = Tape::new();
        let trades: Vec<_> =
            (0..50_000).map(|n| trade(n, n as i64 / 200, 50_000.0 + (n % 1000) as f64 * 0.1, 1.0, Side::Buy)).collect();
        add(&mut tape, &trades);
        assert!(tape.fine.cells <= MAX_CELLS);
        assert_eq!(tape.fine.cells, tape.fine.slices.values().map(|slice| slice.cells.len()).sum::<usize>());
        assert_eq!(tape.since_us(Timeframe::S5), Some(T0 + 50 * SECOND));
    }

    #[test]
    fn follows_the_price_to_another_grid() {
        let mut tape = Tape::new();
        add(&mut tape, &[trade(1, 0, 100.0, 1.0, Side::Buy), trade(2, 0, 100.01, 1.0, Side::Sell)]);
        assert_eq!(tape.price_step(Timeframe::S5), Some(0.001));
        assert_eq!(add(&mut tape, &[trade(3, 1, 290.0, 1.0, Side::Buy)]), (1, false));
        assert_eq!(add(&mut tape, &[trade(4, 1, 3100.0, 1.0, Side::Buy)]), (1, true));
        assert_eq!(tape.price_step(Timeframe::S5), Some(0.01));
        let bars = tape.bars(Timeframe::S5, 60);
        assert_eq!(bars[0].levels[..2], [[100.0, 0.0, 1.0], [100.01, 1.0, 0.0]]);
        assert_eq!(tape.fine.cells, 4);
    }
}

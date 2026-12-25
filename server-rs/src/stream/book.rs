use std::cmp::Ordering;

use crate::contract::{Level, OrderBook, OrderBookDelta};

const DEPTH: usize = 100;

/// The book as the clients of a topic have it, and its number.
#[derive(Default)]
pub struct BookState {
    last: Option<(u64, OrderBook)>,
}

impl BookState {
    pub fn last(&self) -> Option<(u64, &OrderBook)> {
        self.last.as_ref().map(|(seq, book)| (*seq, book))
    }

    /// Starts over from a whole book.
    pub fn reset(&mut self, book: OrderBook) -> (u64, &OrderBook) {
        let seq = self.last().map_or(0, |(seq, _)| seq + 1);
        let (seq, book) = self.last.insert((seq, trimmed(book)));
        (*seq, book)
    }

    /// What the new book changes; `None` when nothing did or there is no book yet.
    pub fn apply(&mut self, book: OrderBook) -> Option<OrderBookDelta> {
        let (seq, last) = self.last.as_mut()?;
        let book = trimmed(book);
        let bids = changes(&last.bids, &book.bids, highest_first);
        let asks = changes(&last.asks, &book.asks, lowest_first);
        *last = book;
        if bids.is_empty() && asks.is_empty() {
            return None;
        }
        *seq += 1;
        let OrderBook { instrument, ts_us, ts_precision, .. } = last;
        Some(OrderBookDelta {
            instrument: instrument.clone(),
            ts_us: *ts_us,
            ts_precision: *ts_precision,
            seq: *seq,
            bids,
            asks,
        })
    }
}

type Order = fn(&Level, &Level) -> Ordering;

fn highest_first(a: &Level, b: &Level) -> Ordering {
    b[0].total_cmp(&a[0])
}

fn lowest_first(a: &Level, b: &Level) -> Ordering {
    a[0].total_cmp(&b[0])
}

fn trimmed(mut book: OrderBook) -> OrderBook {
    trim(&mut book.bids, highest_first);
    trim(&mut book.asks, lowest_first);
    book
}

fn trim(levels: &mut Vec<Level>, order: Order) {
    levels.retain(|level| level[1] > 0.0);
    if !levels.is_sorted_by(|a, b| order(a, b).is_lt()) {
        levels.sort_by(order);
        levels.dedup_by_key(|level| level[0]);
    }
    levels.truncate(DEPTH);
}

/// Walks both sorted sides at once. A level that is gone gets the amount 0.
fn changes(old: &[Level], new: &[Level], order: Order) -> Vec<Level> {
    let mut changes = Vec::new();
    let mut old = old.iter().peekable();
    for level in new {
        while let Some([price, _]) = old.next_if(|old| order(old, level).is_lt()) {
            changes.push([*price, 0.0]);
        }
        match old.next_if(|old| order(old, level).is_eq()) {
            Some(old) if old[1] == level[1] => {}
            _ => changes.push(*level),
        }
    }
    changes.extend(old.map(|[price, _]| [*price, 0.0]));
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Instrument, Market, TsPrecision};

    fn book(bids: &[Level], asks: &[Level]) -> OrderBook {
        let instrument =
            Instrument { exchange: "bybit".to_owned(), market: Market::Spot, symbol: "BTC/USDT".to_owned() };
        OrderBook { instrument, ts_us: 7, ts_precision: TsPrecision::Us, bids: bids.to_vec(), asks: asks.to_vec() }
    }

    #[test]
    fn numbers_books_and_sends_what_changed() {
        let mut state = BookState::default();
        assert!(state.apply(book(&[], &[])).is_none());
        let (seq, first) = state.reset(book(&[[9.0, 1.0], [8.0, 0.0], [7.0, 3.0]], &[[10.0, 1.0], [11.0, 2.0]]));
        assert_eq!((seq, first.bids.len()), (0, 2));

        let delta = state.apply(book(&[[9.5, 4.0], [9.0, 1.0], [6.0, 5.0]], &[[11.0, 3.0]])).unwrap();
        assert_eq!(delta.seq, 1);
        assert_eq!(delta.bids, [[9.5, 4.0], [7.0, 0.0], [6.0, 5.0]]);
        assert_eq!(delta.asks, [[10.0, 0.0], [11.0, 3.0]]);

        assert!(state.apply(book(&[[9.5, 4.0], [9.0, 1.0], [6.0, 5.0]], &[[11.0, 3.0]])).is_none());
        assert_eq!(state.last().unwrap().0, 1);
        assert_eq!(state.reset(book(&[], &[])).0, 2);
    }

    #[test]
    fn puts_the_best_price_first() {
        let mut state = BookState::default();
        let asks: Vec<Level> = (0..150).rev().map(|price| [f64::from(price), 1.0]).collect();
        let (_, kept) = state.reset(book(&[[1.0, 1.0], [3.0, 1.0], [2.0, 1.0]], &asks));
        assert_eq!(kept.bids, [[3.0, 1.0], [2.0, 1.0], [1.0, 1.0]]);
        assert_eq!((kept.asks.len(), kept.asks[0], kept.asks[99]), (100, [0.0, 1.0], [99.0, 1.0]));
    }
}

//! An exchange that does not exist: repeatable prices, books, trades and candles for any symbol,
//! computed from a seed and a clock. The same market as packages/demo-exchange.

mod data;
mod markets;
mod prices;
mod rng;

pub use data::Feed;
pub use markets::{DemoMarket, MarketType, listed_symbols, market_for};

//! An exchange that does not exist: repeatable prices, books, trades and candles for any symbol,
//! computed from a seed and a clock. The same market as packages/demo-exchange.

mod data;
mod floor;
mod history;
mod markets;
mod paper;
mod prices;
mod rng;
mod venue;

pub use data::Feed;
pub use markets::{DemoMarket, MarketType, listed_symbols, market_for};
pub use paper::{Asked, NewOrder, Wallet, Window};
pub use venue::{PaperAt, Venue};

//! Where market data comes from: providers, their health, and which one answers.

mod account;
mod health;
mod provider;
mod registry;

pub use account::{AccountReader, HistoryQuery, OpenAccount};
pub use provider::{Answer, MarketProvider, StreamRequest, Update};
pub use registry::{Pick, Registry};

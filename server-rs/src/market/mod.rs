//! Where market data comes from: providers, their health, and which one answers.

mod health;
mod provider;
mod registry;

pub use provider::{Answer, MarketProvider};
pub use registry::{Pick, Registry};

//! Where market data comes from: providers, their health, and which one answers.

mod account;
mod health;
mod leverage;
mod provider;
mod registry;
mod trade;

pub use account::{AccountReader, HistoryQuery, OpenAccount, OrderKey, OrderSignal, OrdersNow};
pub use leverage::{carries_leverage, check_leverage};
pub use provider::{Answer, MarketProvider, StreamRequest, Update};
pub use registry::{Lineup, Pick, Registry};
pub use trade::{OrderRequest, Trader, TransferRequest, find_listed, refuse_margin_orders};

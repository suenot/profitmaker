//! The market data providers of this server.

mod ccxt;
mod demo;
mod demo_accounts;
mod tradersdk;

pub use ccxt::CcxtProvider;
pub use demo::DemoProvider;
pub use tradersdk::{KucoinPartners, TradersdkProvider};

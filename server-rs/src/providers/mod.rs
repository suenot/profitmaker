//! The market data providers of this server.

mod ccxt;
mod demo;
mod demo_accounts;
mod tradersdk;

pub use ccxt::{CcxtProvider, unsupported_credentials};
pub use demo::DemoProvider;
pub use tradersdk::{KucoinPartners, TradersdkProvider};

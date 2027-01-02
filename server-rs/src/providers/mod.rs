//! The market data providers of this server.

mod ccxt;
mod demo;
mod demo_accounts;
mod hosted;
mod tradersdk;

pub use ccxt::{ccxt, unsupported_credentials};
pub use demo::DemoProvider;
pub use hosted::HostedProvider;
pub use tradersdk::{KucoinPartners, TradersdkProvider};

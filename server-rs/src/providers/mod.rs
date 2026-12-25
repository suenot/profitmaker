//! The market data providers of this server.

mod demo;
mod demo_accounts;
mod tradersdk;

pub use demo::DemoProvider;
pub use tradersdk::{KucoinPartners, TradersdkProvider};

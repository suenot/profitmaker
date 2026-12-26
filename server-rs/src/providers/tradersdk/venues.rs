//! The exchanges of the tradersdk library and how to reach each of them.

use std::sync::Arc;

use tradersdk_providers as sdk;
use tradersdk_providers::Credentials;
use tradersdk_providers::exchange::{Exchange, ExchangeConfig, ExchangeResult, MarketType};
use tradersdk_providers::tradersdk_core::traits::MarketDataStream;

use super::partners::KucoinPartners;
use crate::exchange_ids::ALIASES;
use crate::keys::ExchangeKeys;

/// Sorted: this is the order `exchanges` answers in.
pub const VENUES: [&str; 24] = [
    "binance",
    "bingx",
    "bitfinex",
    "bitflyer",
    "bitget",
    "bithumb",
    "bybit",
    "cryptocom",
    "deribit",
    "gate",
    "gemini",
    "htx",
    "hyperliquid",
    "kraken",
    "kucoin",
    "lbank",
    "mexc",
    "okx",
    "ourbit",
    "phemex",
    "upbit",
    "weex",
    "whitebit",
    "xt",
];

/// The library's id of an exchange, if it has this market.
pub fn find(exchange: &str, market: MarketType) -> Option<&'static str> {
    let exchange = exchange.to_lowercase();
    if let Some((_, id, only_futures)) = ALIASES.into_iter().find(|(alias, ..)| *alias == exchange) {
        return (!only_futures || market == MarketType::Swap).then_some(id);
    }
    VENUES.into_iter().find(|id| *id == exchange)
}

/// Levels of a side to ask a live book for. Hyperliquid sends its best five
/// twice a second and a deeper book only every several seconds.
pub fn live_depth(id: &str) -> u32 {
    if id == "hyperliquid" { 5 } else { 100 }
}

/// Makes the connections of the provider. The tests have their own.
pub trait Connector: Send + Sync {
    /// Without keys it reads public data only.
    fn exchange(
        &self,
        id: &'static str,
        market: MarketType,
        keys: Option<&ExchangeKeys>,
    ) -> ExchangeResult<Arc<dyn Exchange>>;
    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Arc<dyn MarketDataStream>>;
}

/// The exchanges themselves. All that is made for a market comes from clones of
/// one config, because they share the lists of instruments.
pub struct Real {
    spot: ExchangeConfig,
    swap: ExchangeConfig,
    partners: KucoinPartners,
}

impl Real {
    pub fn new(partners: KucoinPartners) -> Self {
        let [spot, swap] = [MarketType::Spot, MarketType::Swap].map(ExchangeConfig::new);
        Self { spot, swap, partners }
    }

    fn config(&self, id: &str, market: MarketType) -> ExchangeConfig {
        let mut config = match market {
            MarketType::Spot => self.spot.clone(),
            MarketType::Swap => self.swap.clone(),
        };
        config.partner = self.partners.of(id, market).cloned();
        config
    }
}

fn credentials(keys: &ExchangeKeys) -> Credentials {
    let pair = Credentials::new(keys.api_key.expose(), keys.secret.expose());
    match &keys.password {
        Some(password) => pair.with_passphrase(password.expose()),
        None => pair,
    }
}

impl Connector for Real {
    fn exchange(
        &self,
        id: &'static str,
        market: MarketType,
        keys: Option<&ExchangeKeys>,
    ) -> ExchangeResult<Arc<dyn Exchange>> {
        let mut config = self.config(id, market);
        config.credentials = keys.map(credentials);
        sdk::create_exchange(id, config)
    }

    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Arc<dyn MarketDataStream>> {
        sdk::create_market_stream(id, self.config(id, market))
    }
}

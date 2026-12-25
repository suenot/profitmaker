//! The exchanges of the tradersdk library and how to reach each of them.

use std::sync::Arc;

use tradersdk_providers as sdk;
use tradersdk_providers::Credentials;
use tradersdk_providers::exchange::{Exchange, ExchangeConfig, ExchangeResult, MarketType};
use tradersdk_providers::tradersdk_core::traits::MarketDataStream;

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

/// Other ids that saved accounts and widgets use for the same exchanges. The
/// last three name only the futures of an exchange.
pub const ALIASES: [(&str, &str, Option<MarketType>); 5] = [
    ("gateio", "gate", None),
    ("huobi", "htx", None),
    ("binanceusdm", "binance", Some(MarketType::Swap)),
    ("krakenfutures", "kraken", Some(MarketType::Swap)),
    ("kucoinfutures", "kucoin", Some(MarketType::Swap)),
];

/// The library's id of an exchange, if it has this market.
pub fn find(exchange: &str, market: MarketType) -> Option<&'static str> {
    let exchange = exchange.to_lowercase();
    if let Some((_, id, only)) = ALIASES.iter().find(|(alias, ..)| *alias == exchange) {
        return only.is_none_or(|only| only == market).then_some(*id);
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
}

impl Real {
    pub fn new() -> Self {
        Self { spot: ExchangeConfig::new(MarketType::Spot), swap: ExchangeConfig::new(MarketType::Swap) }
    }

    fn config(&self, market: MarketType) -> ExchangeConfig {
        match market {
            MarketType::Spot => self.spot.clone(),
            MarketType::Swap => self.swap.clone(),
        }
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
        let config = self.config(market);
        sdk::create_exchange(
            id,
            match keys {
                Some(keys) => config.credentials(credentials(keys)),
                None => config,
            },
        )
    }

    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Arc<dyn MarketDataStream>> {
        sdk::create_market_stream(id, self.config(market))
    }
}

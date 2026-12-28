//! The exchanges of the tradersdk library and how to reach each of them.

use std::sync::Arc;

use tradersdk_providers as sdk;
use tradersdk_providers::Credentials;
use tradersdk_providers::exchange::{Exchange, ExchangeConfig, ExchangeError, ExchangeResult, MarketType};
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

/// How a key of the trading sandbox (sandbox.marketmaker.cc) starts. It is a marketmaker.cc key, which no
/// exchange issues, so the key alone says where an account belongs.
const SANDBOX_KEY: &str = "mk_live_";

/// The exchanges the sandbox answers as.
const SANDBOXED: [&str; 3] = ["binance", "bybit", "okx"];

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

    /// The config that signs with these keys. A sandbox key goes to the sandbox or nowhere.
    fn signing(
        &self,
        id: &'static str,
        market: MarketType,
        keys: Option<&ExchangeKeys>,
    ) -> ExchangeResult<ExchangeConfig> {
        let mut config = self.config(id, market);
        config.credentials = keys.map(credentials);
        if !keys.is_some_and(|keys| keys.api_key.expose().starts_with(SANDBOX_KEY)) {
            return Ok(config);
        }
        if !SANDBOXED.contains(&id) {
            let what = "the sandbox, a sandbox key works with binance, bybit and okx";
            return Err(ExchangeError::unsupported(id, what));
        }
        Ok(config.sandbox())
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
        sdk::create_exchange(id, self.signing(id, market, keys)?)
    }

    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Arc<dyn MarketDataStream>> {
        sdk::create_market_stream(id, self.config(id, market))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(api_key: &str) -> ExchangeKeys {
        ExchangeKeys::new(api_key.to_owned().into(), "secret".to_owned().into(), None).unwrap()
    }

    #[test]
    fn a_sandbox_key_goes_to_the_sandbox_and_nowhere_else() {
        let real = Real::new(KucoinPartners::default());
        let host =
            |id, api_key| real.signing(id, MarketType::Spot, Some(&keys(api_key))).map(|config| config.http_host);
        for id in SANDBOXED {
            assert!(host(id, "mk_live_abc").unwrap().unwrap().contains("sandbox-api.marketmaker.cc"));
            assert_eq!(host(id, "a key of the exchange").unwrap(), None);
        }
        assert!(host("kraken", "mk_live_abc").is_err());
        assert_eq!(host("kraken", "a key of the exchange").unwrap(), None);
    }
}

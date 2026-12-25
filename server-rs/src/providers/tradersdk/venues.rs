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
    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Box<dyn MarketDataStream>>;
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

    fn stream(&self, id: &'static str, market: MarketType) -> ExchangeResult<Box<dyn MarketDataStream>> {
        let config = self.config(market);
        Ok(match id {
            "binance" => Box::new(sdk::binance::MarketStreamService::with_config(config)?),
            "bingx" => Box::new(sdk::bingx::MarketStreamService::new(false, market)),
            "bitfinex" => Box::new(sdk::bitfinex::MarketStreamService::new(false, market)),
            "bitflyer" => Box::new(sdk::bitflyer::MarketStreamService::with_config(config)?),
            "bitget" => Box::new(sdk::bitget::MarketStreamService::new(false, market)),
            "bithumb" => Box::new(sdk::bithumb::MarketStreamService::with_config(config)?),
            "bybit" => Box::new(sdk::bybit::MarketStreamService::new(false, market)),
            "cryptocom" => Box::new(sdk::cryptocom::MarketStreamService::new(false, market)),
            "deribit" => Box::new(sdk::deribit::MarketStreamService::new(false, market)),
            "gate" => Box::new(sdk::gate::MarketStreamService::with_config(config)),
            "gemini" => Box::new(sdk::gemini::MarketStreamService::new(false, market)),
            "htx" => Box::new(sdk::htx::MarketStreamService::with_config(config)),
            "hyperliquid" => Box::new(sdk::hyperliquid::MarketStreamService::with_config(config)),
            "kraken" => Box::new(sdk::kraken::MarketStreamService::new(false, market)),
            "kucoin" => Box::new(sdk::kucoin::MarketStreamService::with_config(config)),
            "lbank" => Box::new(sdk::lbank::MarketStreamService::new(false, market)),
            "mexc" => Box::new(sdk::mexc::MarketStreamService::with_config(config)?),
            "okx" => Box::new(sdk::okx::MarketStreamService::with_config(config)?),
            "ourbit" => Box::new(sdk::ourbit::MarketStreamService::with_config(config)?),
            "phemex" => Box::new(sdk::phemex::MarketStreamService::with_config(config)?),
            "upbit" => Box::new(sdk::upbit::MarketStreamService::with_config(config)?),
            "weex" => Box::new(sdk::weex::MarketStreamService::new(false, market)),
            "whitebit" => Box::new(sdk::whitebit::MarketStreamService::new(market)),
            "xt" => Box::new(sdk::xt::MarketStreamService::with_config(config)?),
            other => return Err(sdk::ExchangeError::unsupported(other, "market_stream")),
        })
    }
}

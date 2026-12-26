//! KuCoin counts the orders of an account for a broker, and gives the broker
//! one id for the spot market and another one for futures.

use tradersdk_providers::exchange::{MarketType, Partner};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KucoinPartners {
    spot: Option<Partner>,
    futures: Option<Partner>,
}

impl KucoinPartners {
    /// From `KUCOIN_BROKER_{SPOT,FUTURES}_{PARTNER,KEY,NAME}`.
    pub fn read(text: &impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        Ok(Self { spot: partner("SPOT", text)?, futures: partner("FUTURES", text)? })
    }

    /// The partner to name on this exchange.
    pub fn of(&self, id: &str, market: MarketType) -> Option<&Partner> {
        match market {
            _ if id != "kucoin" => None,
            MarketType::Spot => self.spot.as_ref(),
            MarketType::Swap => self.futures.as_ref(),
        }
    }
}

fn partner(market: &str, text: &impl Fn(&str) -> Option<String>) -> Result<Option<Partner>, String> {
    let names = ["PARTNER", "KEY", "NAME"].map(|what| format!("KUCOIN_BROKER_{market}_{what}"));
    match names.each_ref().map(|name| text(name)) {
        [Some(id), Some(key), Some(name)] => Ok(Some(Partner::new(id, name, key))),
        [None, None, None] => Ok(None),
        values => {
            let missing = names.iter().zip(values).filter(|(_, value)| value.is_none()).map(|(name, _)| name.as_str());
            let missing = missing.collect::<Vec<_>>().join(" and ");
            Err(format!("{missing}: not set, and KuCoin knows a broker by all three of its values"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::tests::read;

    const FUTURES: [(&str, &str); 3] = [
        ("KUCOIN_BROKER_FUTURES_PARTNER", "goodbrokerFutures"),
        ("KUCOIN_BROKER_FUTURES_KEY", "key-in-clear"),
        ("KUCOIN_BROKER_FUTURES_NAME", "goodbroker"),
    ];

    #[test]
    fn a_partner_is_named_on_kucoin_in_its_own_market() {
        let partners = read(&FUTURES).unwrap().kucoin_partners;
        let named = partners.of("kucoin", MarketType::Swap).unwrap();
        assert_eq!((named.id.as_str(), named.name.as_str()), ("goodbrokerFutures", "goodbroker"));
        assert_eq!(named.key.expose(), "key-in-clear");
        assert_eq!(partners.of("kucoin", MarketType::Spot), None);
        assert_eq!(partners.of("okx", MarketType::Swap), None);
        assert!(!format!("{partners:?}").contains("in-clear"));
    }

    #[test]
    fn nobody_is_named_without_the_settings_and_half_of_them_stop_the_start() {
        let none = [("KUCOIN_BROKER_SPOT_PARTNER", ""), ("KUCOIN_BROKER_SPOT_KEY", " ")];
        assert_eq!(read(&none).unwrap().kucoin_partners, KucoinPartners::default());

        let refused = read(&FUTURES[..2]).unwrap_err();
        assert!(refused.starts_with("KUCOIN_BROKER_FUTURES_NAME: not set"), "{refused}");
        let refused = read(&FUTURES[1..2]).unwrap_err();
        assert!(refused.starts_with("KUCOIN_BROKER_FUTURES_PARTNER and KUCOIN_BROKER_FUTURES_NAME:"), "{refused}");
        assert!(!refused.contains("in-clear"), "{refused}");
    }
}

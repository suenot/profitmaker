//! Other ids that saved accounts and widgets use for an exchange.

/// The ones requests may come with, and whether one names only the futures of the exchange.
pub const ALIASES: [(&str, &str, bool); 5] = [
    ("gateio", "gate", false),
    ("huobi", "htx", false),
    ("binanceusdm", "binance", true),
    ("krakenfutures", "kraken", true),
    ("kucoinfutures", "kucoin", true),
];

/// Ids of accounts only: nothing here is served under them.
const OF_ACCOUNTS: [(&str, &str); 2] = [("binancecoinm", "binance"), ("coinbaseadvanced", "coinbase")];

/// Legacy CCXT ids removed in 4.5.74 that saved accounts may still carry.
pub fn canonical_exchange_id(exchange: &str) -> String {
    let id = exchange.trim().to_lowercase();
    match id.as_str() {
        "coinbaseadvanced" => "coinbase".to_owned(),
        "gateio" => "gate".to_owned(),
        "huobi" => "htx".to_owned(),
        _ => id,
    }
}

/// Whether two ids name one exchange, whatever the spelling and the market.
pub fn same_exchange(a: &str, b: &str) -> bool {
    let venue = |id: &str| {
        let id = id.trim().to_lowercase();
        let mut names = ALIASES.into_iter().map(|(alias, id, _)| (alias, id)).chain(OF_ACCOUNTS);
        names.find(|(alias, _)| *alias == id).map_or(id, |(_, id)| id.to_owned())
    };
    venue(a) == venue(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_of_one_exchange_are_the_same() {
        for (a, b) in [
            ("binance", "Binance "),
            ("gateio", "gate"),
            ("huobi", "htx"),
            ("coinbase", "coinbaseadvanced"),
            ("binancecoinm", "binanceusdm"),
            ("kraken", "krakenfutures"),
            ("kucoinfutures", "kucoin"),
        ] {
            assert!(same_exchange(a, b), "{a} and {b}");
        }
        for (a, b) in [("binance", "bybit"), ("binance", "binanceus"), ("okx", "okxus"), ("gate", "gemini")] {
            assert!(!same_exchange(a, b), "{a} and {b}");
        }
    }

    #[test]
    fn legacy_ids_resolve_to_canonical_names() {
        for (raw, expected) in [
            ("  HyperLiquid  ", "hyperliquid"),
            ("coinbaseadvanced", "coinbase"),
            ("  GateIO ", "gate"),
            ("HUOBI", "htx"),
            ("binanceusdm", "binanceusdm"),
            ("binance", "binance"),
        ] {
            assert_eq!(canonical_exchange_id(raw), expected, "{raw}");
        }
    }
}

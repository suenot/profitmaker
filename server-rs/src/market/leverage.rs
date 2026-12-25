//! Exchanges whose orders carry their own leverage, instead of the one that the account keeps for a contract.

use crate::contract::{ApiError, ErrorCode};
use crate::exchange_ids::same_exchange;

/// What a contract settles in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Settled {
    /// In the quote currency: a linear contract.
    Quote,
    /// In the base currency: an inverse one.
    Base,
}

const IN_ORDERS: [(&str, &[Settled]); 3] =
    [("bitfinex", &[Settled::Quote]), ("htx", &[Settled::Base]), ("kucoin", &[Settled::Quote, Settled::Base])];

/// `None` for a spot symbol.
fn settled(symbol: &str) -> Option<Settled> {
    let (pair, rest) = symbol.split_once(':')?;
    let (base, quote) = pair.split_once('/')?;
    // The date of a future follows the currency.
    let currency = rest.split('-').next().unwrap_or(rest);
    if currency == quote { Some(Settled::Quote) } else { (currency == base).then_some(Settled::Base) }
}

/// Whether each order of this contract carries its leverage. Without one such
/// an exchange takes a default of its own, often 1.
pub fn carries_leverage(exchange: &str, symbol: &str) -> bool {
    settled(symbol).is_some_and(|kind| {
        IN_ORDERS.iter().any(|(venue, kinds)| kinds.contains(&kind) && same_exchange(venue, exchange))
    })
}

/// Refuses a leverage that the order cannot carry, before anything is sent or kept.
pub fn check_leverage(exchange: &str, symbol: &str, leverage: Option<u32>) -> Result<(), ApiError> {
    if leverage.is_none() || carries_leverage(exchange, symbol) {
        return Ok(());
    }
    let reason = format!(
        "{exchange} takes no leverage with an order of {symbol}; account.setLeverage changes the setting of a contract"
    );
    Err(ApiError::with(ErrorCode::NotSupported, reason))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_contract_decides_whether_its_order_carries_a_leverage() {
        for (exchange, symbol) in [
            ("bitfinex", "BTC/USDT:USDT"),
            ("htx", "BTC/USD:BTC"),
            ("huobi", "BTC/USD:BTC-261225"),
            ("kucoin", "BTC/USDT:USDT"),
            ("kucoinfutures", "BTC/USD:BTC"),
        ] {
            assert!(carries_leverage(exchange, symbol), "{exchange} {symbol}");
            assert!(check_leverage(exchange, symbol, Some(3)).is_ok());
        }
        for (exchange, symbol) in [
            ("kucoin", "BTC/USDT"),
            ("htx", "BTC/USDT:USDT"),
            ("bitfinex", "BTC/USD:BTC"),
            ("binance", "BTC/USDT:USDT"),
            ("kucoin", "BTC/USD:ETH"),
        ] {
            assert!(!carries_leverage(exchange, symbol), "{exchange} {symbol}");
            assert!(check_leverage(exchange, symbol, None).is_ok());
            assert_eq!(check_leverage(exchange, symbol, Some(3)).unwrap_err().code, ErrorCode::NotSupported);
        }
    }
}

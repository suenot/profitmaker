//! The id that its sender gives to an order, in the form each exchange takes.
//!
//! An order that got no answer is found again by this id, so it has to reach
//! the exchange and come back with the order.

use tradersdk_providers::exchange::{ClientIdFormat, ClientIdRule};
use uuid::Uuid;

use crate::hash::{hex, sha256};

/// An id that fits goes as it is. Another one is replaced by a digest of it:
/// never by a slice, because two long ids may start with the same characters.
/// The same id always gives the same result.
pub fn client_id(rule: &ClientIdRule, given: &str) -> String {
    rule.accept(given).unwrap_or_else(|_| made_of(rule, &hex(&sha256(given))))
}

fn made_of(rule: &ClientIdRule, digest: &str) -> String {
    let room = rule.max_len.saturating_sub(rule.prefix.len());
    // The shape of a UUID v4: an exchange may read 32 such characters as one.
    let id = format!("{}4{}8{}", &digest[..12], &digest[13..16], &digest[17..32]);
    let body = match rule.format {
        ClientIdFormat::Alphanumeric | ClientIdFormat::Dashed => id[..room.min(id.len())].to_owned(),
        ClientIdFormat::Digits => {
            let numbers = 10_u64.pow(u32::try_from(room.min(18)).unwrap_or(18)) - 1;
            let number = digest[..16].bytes().fold(0_u64, |number, digit| {
                (number << 4) | u64::from(char::from(digit).to_digit(16).unwrap_or_default())
            });
            (number % numbers + 1).to_string()
        }
        ClientIdFormat::Uuid => Uuid::try_parse(&id).unwrap_or_default().to_string(),
        ClientIdFormat::Hex128 => format!("0x{id}"),
    };
    format!("{}{body}", rule.prefix)
}

/// Exchanges give an id back in other letters, or with dashes.
pub fn is_same(one: &str, other: &str) -> bool {
    let plain = |id: &str| id.replace('-', "").to_lowercase();
    plain(one) == plain(other)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: &str = "a client order id that no exchange takes, because it is long and has spaces";

    fn rule(format: ClientIdFormat, max_len: usize, prefix: &'static str) -> ClientIdRule {
        ClientIdRule { format, max_len, prefix }
    }

    #[test]
    fn an_id_that_fits_stays() {
        assert_eq!(client_id(&rule(ClientIdFormat::Dashed, 36, ""), "my-order_1"), "my-order_1");
        assert_eq!(client_id(&rule(ClientIdFormat::Dashed, 30, "t-"), "mine"), "t-mine");
        assert_eq!(client_id(&rule(ClientIdFormat::Digits, 13, ""), "42"), "42");
    }

    #[test]
    fn another_id_becomes_one_that_the_exchange_takes() {
        let rules = [
            rule(ClientIdFormat::Alphanumeric, 32, ""),
            rule(ClientIdFormat::Alphanumeric, 22, ""),
            rule(ClientIdFormat::Dashed, 30, "t-"),
            rule(ClientIdFormat::Digits, 13, ""),
            rule(ClientIdFormat::Digits, 18, ""),
            rule(ClientIdFormat::Uuid, 36, ""),
            rule(ClientIdFormat::Hex128, 34, ""),
        ];
        for rule in rules {
            for given in [LONG, "", "0", "ann's first", "ann's second"] {
                let id = client_id(&rule, given);
                assert_eq!(rule.accept(&id).as_ref(), Ok(&id), "{rule:?} {given}");
                assert_eq!(client_id(&rule, given), id, "the same every time");
            }
            assert_ne!(client_id(&rule, "ann's first"), client_id(&rule, "ann's second"));
            assert_ne!(client_id(&rule, LONG), client_id(&rule, &format!("{LONG}!")));
        }
    }

    #[test]
    fn the_same_id_in_other_letters() {
        assert!(is_same("0A1B-2c", "0a1b2C"));
        assert!(!is_same("0a1b", "0a1c"));
    }
}

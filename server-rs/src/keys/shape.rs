//! The parts of an account that every key source treats the same.

use serde::Deserialize;
use serde_json::json;

use crate::contract::{ApiError, ErrorCode};
use crate::secret::Secret;

const LABEL_CHARS: usize = 64;

/// What an exchange gave its user.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct ExchangeKeys {
    #[serde(rename = "apiKey")]
    pub api_key: Secret,
    pub secret: Secret,
    pub password: Option<Secret>,
}

impl ExchangeKeys {
    /// An empty password is none.
    pub fn new(api_key: Secret, secret: Secret, password: Option<Secret>) -> Result<Self, ApiError> {
        if api_key.is_empty() || secret.is_empty() {
            return Err(ApiError::with(ErrorCode::BadRequest, "an API key and a secret are needed"));
        }
        Ok(Self { api_key, secret, password: password.filter(|password| !password.is_empty()) })
    }

    /// The text that gets sealed.
    pub fn to_text(&self) -> String {
        let mut text = json!({ "apiKey": self.api_key.expose(), "secret": self.secret.expose() });
        if let Some(password) = &self.password {
            text["password"] = password.expose().into();
        }
        text.to_string()
    }

    pub fn from_text(text: &str) -> Option<Self> {
        serde_json::from_str(text).ok()
    }
}

/// The id of an exchange, in lower case. `None`: it cannot be one.
pub fn exchange_id(text: &str) -> Option<String> {
    let id = text.trim().to_lowercase();
    let plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let fits = (2..=40).contains(&id.len())
        && id.bytes().all(|byte| plain(byte) || b"_.-".contains(&byte))
        && id.bytes().next().is_some_and(plain);
    fits.then_some(id)
}

/// `None`: the account has no name.
pub fn label(text: &str) -> Option<String> {
    let label: String = text.trim().chars().take(LABEL_CHARS).collect();
    (!label.is_empty()).then_some(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_survive_as_text() {
        let keys = ExchangeKeys::new(" key ".into(), "secret".into(), Some(" pass".into())).unwrap();
        assert_eq!(keys.to_text(), r#"{"apiKey":"key","password":"pass","secret":"secret"}"#);
        assert_eq!(ExchangeKeys::from_text(&keys.to_text()), Some(keys));
        let keys = ExchangeKeys::new("key".into(), "secret".into(), Some(" ".into())).unwrap();
        assert_eq!(keys.password, None);
        assert_eq!(ExchangeKeys::from_text(&keys.to_text()), Some(keys));
        assert!(ExchangeKeys::new("key".into(), " ".into(), None).is_err());
        assert!(ExchangeKeys::new("".into(), "secret".into(), None).is_err());
    }

    #[test]
    fn exchange_ids_and_labels() {
        assert_eq!(exchange_id(" Binance ").as_deref(), Some("binance"));
        assert_eq!(exchange_id("gate.io-2_x").as_deref(), Some("gate.io-2_x"));
        for bad in ["", "a", "-binance", "bin ance", "бинанс", &"a".repeat(41)] {
            assert_eq!(exchange_id(bad), None, "{bad}");
        }
        assert_eq!(label("  main "), Some("main".to_owned()));
        assert_eq!(label("  "), None);
        assert_eq!(label(&"я".repeat(70)), Some("я".repeat(64)));
    }
}

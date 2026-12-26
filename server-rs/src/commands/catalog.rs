//! The command catalog, embedded as packages/types exports it.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use crate::contract::{ApiError, ErrorCode};
use crate::schema;

/// The answer of `GET /api/v2/commands`, byte for byte.
pub const JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/commands.json"));

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Read,
    Write,
    Trade,
}

impl Access {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Trade => "trade",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Server,
    /// Runs in the terminal page.
    Ui,
}

#[derive(Debug, Deserialize)]
pub struct Spec {
    name: String,
    pub access: Access,
    pub target: Target,
    input: Value,
}

impl Spec {
    /// Checks the input of a call and fills in what it leaves out.
    pub fn check(&self, input: &mut Value) -> Result<(), ApiError> {
        schema::check(&self.input, input).map_err(|reason| ApiError::with(ErrorCode::BadRequest, reason))
    }

    /// The input field takes a number: a query string has to be converted.
    pub fn is_numeric(&self, field: &str) -> bool {
        let property = self.input.get("properties").and_then(|properties| properties.get(field));
        let kind = property.and_then(|property| schema::resolve(&self.input, property).get("type")?.as_str());
        matches!(kind, Some("integer" | "number"))
    }
}

pub struct Catalog {
    pub contract_version: String,
    /// The widgets that the terminal itself has.
    pub widget_types: Vec<String>,
    commands: HashMap<String, Spec>,
}

impl Catalog {
    pub fn load() -> Self {
        #[derive(Deserialize)]
        struct File {
            contract_version: String,
            commands: Vec<Entry>,
        }
        #[derive(Deserialize)]
        struct Entry {
            #[serde(flatten)]
            spec: Spec,
            output: Value,
        }
        let file: File = serde_json::from_str(JSON).expect("the embedded catalog is valid");
        let types = file.commands.iter().find(|entry| entry.spec.name == "widgets.listTypes");
        let types = types.map(|entry| entry.output["properties"]["builtin"]["items"]["enum"].clone());
        Self {
            contract_version: file.contract_version,
            widget_types: types
                .and_then(|types| serde_json::from_value(types).ok())
                .expect("the catalog names the widget types"),
            commands: file.commands.into_iter().map(|entry| (entry.spec.name.clone(), entry.spec)).collect(),
        }
    }

    pub fn get(&self, name: &str) -> Option<&Spec> {
        self.commands.get(name)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn patterns(value: &Value, out: &mut Vec<String>) {
        match value {
            Value::Object(object) => {
                out.extend(object.get("pattern").and_then(Value::as_str).map(str::to_owned));
                object.values().for_each(|value| patterns(value, out));
            }
            Value::Array(items) => items.iter().for_each(|value| patterns(value, out)),
            _ => {}
        }
    }

    #[test]
    fn every_pattern_compiles() {
        let mut found = Vec::new();
        Catalog::load().commands.values().for_each(|spec| patterns(&spec.input, &mut found));
        assert!(!found.is_empty());
        for pattern in found {
            assert!(regex_lite::Regex::new(&pattern).is_ok(), "{pattern}");
        }
    }

    #[test]
    fn checks_a_command() {
        let catalog = Catalog::load();
        let candles = catalog.get("market.candles").unwrap();
        let mut input = json!({ "exchange": "binance", "symbol": "BTC/USDT" });
        candles.check(&mut input).unwrap();
        assert_eq!(input["timeframe"], "1m");
        assert!(candles.is_numeric("limit") && candles.is_numeric("since_us") && !candles.is_numeric("symbol"));
        let mut bad = json!({ "exchange": "binance", "symbol": "BTC/USDT", "timeframe": "7m" });
        assert!(candles.check(&mut bad).unwrap_err().message.starts_with("timeframe: "));
    }
}

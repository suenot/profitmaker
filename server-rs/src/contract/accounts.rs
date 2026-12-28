use serde::{Deserialize, Serialize};

use super::TsUs;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccessLevel {
    Read,
    Trade,
}

/// An exchange account of the caller. The keys themselves are never part of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Account {
    pub id: String,
    pub exchange: String,
    pub label: Option<String>,
    pub read_only: bool,
    /// What the caller may do with an account of somebody else, or with their own.
    pub access_level: Option<AccessLevel>,
    /// Another person lets the caller use it.
    pub shared: bool,
    /// Absent for accounts of auth.marketmaker.cc.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<&'static str>,
    /// The last characters of the API key.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_suffix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_read_key: Option<bool>,
    /// Absent where only the opened keys would tell, and for accounts that nobody edits here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_sub_account: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_ts_us: Option<TsUs>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Accounts {
    pub accounts: Vec<Account>,
}

/// A place that keeps exchange keys.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct KeySourceInfo {
    pub id: &'static str,
    pub label: &'static str,
    /// Accounts can be added to it here.
    pub writable: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub shareable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct KeySources {
    pub sources: Vec<KeySourceInfo>,
}

/// The access of another person to an account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Grant {
    pub id: String,
    pub email: Option<String>,
    pub access_level: AccessLevel,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_ts_us: Option<TsUs>,
}

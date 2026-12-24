use serde::Serialize;

use crate::config::Mode;

#[derive(Clone, Debug, Serialize)]
pub struct ContractInfo {
    pub version: String,
    pub major: u32,
}

/// What this server can do; the page shows and hides its parts by it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Features {
    pub agent_dock: bool,
    pub local_files: bool,
    pub keychain: bool,
    pub sso: bool,
    pub email_sign_in: bool,
    pub email_sign_up: bool,
    pub stream_v2: bool,
    pub news: bool,
    pub signals: bool,
    pub conditional_steps: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct RuntimeInfo {
    pub mode: Mode,
    pub version: &'static str,
    pub contract: ContractInfo,
    pub demo: bool,
    pub features: Features,
}

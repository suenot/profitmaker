use serde::Serialize;

use super::TsUs;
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
    /// Conditional orders need their person signed in, or a permission that outlives the sign-in.
    pub conditional_needs_sign_in: bool,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Limits {
    /// The longest such permission. 0: this server asks for none.
    pub conditional_without_sign_in_us: TsUs,
}

#[derive(Clone, Debug, Serialize)]
pub struct RuntimeInfo {
    pub mode: Mode,
    pub version: &'static str,
    pub contract: ContractInfo,
    pub demo: bool,
    pub features: Features,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<Limits>,
}

use serde::{Deserialize, Serialize};

/// Error codes of the contract. Clients branch on the code, never on the message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    BadRequest,
    Unauthorized,
    Forbidden,
    NotFound,
    Conflict,
    ModeMismatch,
    NotSupported,
    NoProvider,
    BadSymbol,
    RateLimited,
    Timeout,
    UpstreamUnavailable,
    ExchangeAccessDenied,
    ExchangeIpNotAllowed,
    InsufficientFunds,
    InvalidOrder,
    NoUiClient,
    Internal,
}

impl ErrorCode {
    pub fn status(self) -> u16 {
        match self {
            Self::BadRequest | Self::BadSymbol | Self::InsufficientFunds | Self::InvalidOrder => 400,
            Self::Unauthorized => 401,
            Self::Forbidden | Self::ExchangeAccessDenied | Self::ExchangeIpNotAllowed => 403,
            Self::NotFound => 404,
            Self::Conflict | Self::ModeMismatch => 409,
            Self::RateLimited => 429,
            Self::Internal => 500,
            Self::NotSupported => 501,
            Self::UpstreamUnavailable => 502,
            Self::NoProvider | Self::NoUiClient => 503,
            Self::Timeout => 504,
        }
    }

    /// The same request may work later.
    pub fn retryable(self) -> bool {
        matches!(self, Self::NoProvider | Self::RateLimited | Self::Timeout | Self::UpstreamUnavailable)
    }

    /// The failure says something about the provider, not about the request.
    pub fn counts_against_health(self) -> bool {
        matches!(self, Self::UpstreamUnavailable | Self::Timeout | Self::RateLimited | Self::Internal)
    }

    /// Another provider may answer the same request.
    pub fn allows_failover(self) -> bool {
        self.counts_against_health() || matches!(self, Self::NotSupported | Self::BadSymbol | Self::NoProvider)
    }

    fn message(self) -> &'static str {
        match self {
            Self::BadRequest => "The request is invalid.",
            Self::Unauthorized => "Sign in first.",
            Self::Forbidden => "Not allowed.",
            Self::NotFound => "Not found.",
            Self::Conflict => "Conflicts with the current state.",
            Self::ModeMismatch => "The server restarted in another mode; reload the page.",
            Self::NotSupported => "The provider does not support this request.",
            Self::NoProvider => "No provider serves this request.",
            Self::BadSymbol => "The exchange does not list this symbol.",
            Self::RateLimited => "Exchange rate limit exceeded. Try again later.",
            Self::Timeout => "The exchange did not answer in time. Try again.",
            Self::UpstreamUnavailable => "The exchange is temporarily unavailable.",
            Self::ExchangeAccessDenied => "The exchange rejected the API credentials or permissions.",
            Self::ExchangeIpNotAllowed => "The exchange rejected the API key IP address. Check the key's IP whitelist.",
            Self::InsufficientFunds => "Not enough funds.",
            Self::InvalidOrder => "The exchange rejected the order.",
            Self::NoUiClient => "No terminal page is connected. Open the terminal and try again.",
            Self::Internal => "Internal server error.",
        }
    }
}

/// The error object of the contract.
/// How a command ended, when its error does not say that nothing was done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    /// Perhaps it was done all the same. Whoever sent it has to look before sending it again.
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ApiError {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
}

impl ApiError {
    /// The code with its fixed message.
    pub fn new(code: ErrorCode) -> Self {
        Self::with(code, code.message())
    }

    pub fn with(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: code.retryable(),
            retry_after_ms: None,
            provider: None,
            outcome: None,
        }
    }

    /// An order was sent, and nobody knows whether the exchange has it.
    pub fn unknown_order(code: ErrorCode, what_happened: &str) -> Self {
        let check_first = "The order may still have been placed: check the open orders and positions before you place \
                           it again.";
        Self::unknown(code, what_happened, check_first)
    }

    /// A transfer was sent, and nobody knows whether the funds moved.
    pub fn unknown_transfer(code: ErrorCode, what_happened: &str) -> Self {
        let check_first = "The funds may still have moved: check both wallets before you send the transfer again.";
        Self::unknown(code, what_happened, check_first)
    }

    fn unknown(code: ErrorCode, what_happened: &str, check_first: &str) -> Self {
        let message = format!("{what_happened} {check_first}");
        Self { retryable: false, outcome: Some(Outcome::Unknown), ..Self::with(code, message) }
    }

    /// The fixed message of the code with a reason after it.
    pub fn because(code: ErrorCode, reason: &str) -> Self {
        Self::with(code, format!("{}: {reason}.", code.message().trim_end_matches('.')))
    }

    /// Names the provider that failed, unless the error already names one.
    pub fn answered_by(mut self, id: &str) -> Self {
        self.provider.get_or_insert_with(|| id.to_owned());
        self
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

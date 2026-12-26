//! The messages of `/api/v2/stream`.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use serde_json::{Map, Value};

use super::{
    ApiError, Candles, DataType, ErrorCode, FOOTPRINT_TIMEFRAMES, Footprint, Instrument, Market, OrderBook,
    OrderBookDelta, Orders, StateChanged, StreamMode, Ticker, Timeframe, Trades,
};
use crate::time::MINUTE;

/// What a provider streams.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreamKind {
    Ticker,
    Orderbook,
    Trades,
    Candles(Timeframe),
}

impl StreamKind {
    pub fn data(self) -> DataType {
        match self {
            Self::Ticker => DataType::Ticker,
            Self::Orderbook => DataType::Orderbook,
            Self::Trades => DataType::Trades,
            Self::Candles(_) => DataType::Candles,
        }
    }
}

/// What a client subscribes to: the stream of a provider, or what the server adds up from one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelKind {
    Stream(StreamKind),
    Footprint(Timeframe),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Channel {
    pub at: Instrument,
    pub kind: ChannelKind,
    /// `None`: the server picks a provider and fails over.
    pub provider: Option<String>,
}

impl Channel {
    /// The name of the channel in every message about it.
    pub fn topic(&self) -> String {
        let (kind, timeframe) = match self.kind {
            ChannelKind::Stream(StreamKind::Candles(timeframe)) => ("candles", timeframe.as_str()),
            ChannelKind::Stream(kind) => (kind.data().as_str(), ""),
            ChannelKind::Footprint(timeframe) => ("footprint", timeframe.as_str()),
        };
        let Instrument { exchange, market, symbol } = &self.at;
        let provider = self.provider.as_deref().unwrap_or("auto");
        format!("{provider}:{exchange}:{}:{symbol}:{kind}:{timeframe}", market.as_str())
    }

    /// The provider stream the channel is made from.
    pub fn source(&self) -> StreamKind {
        match self.kind {
            ChannelKind::Stream(kind) => kind,
            ChannelKind::Footprint(_) => StreamKind::Trades,
        }
    }
}

/// The open orders of an account, and how each one ends.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrdersChannel {
    pub account_id: String,
    pub exchange: String,
    pub market: Market,
    /// `None`: the orders of every symbol.
    pub symbol: Option<String>,
}

impl OrdersChannel {
    pub fn topic(&self) -> String {
        let Self { account_id, exchange, market, symbol } = self;
        let symbol = symbol.as_deref().unwrap_or_default();
        format!("account:{account_id}:{exchange}:{}:{symbol}:orders", market.as_str())
    }
}

/// What a client may follow.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(try_from = "ChannelFields")]
pub enum Subscription {
    Market(Channel),
    Orders(OrdersChannel),
}

#[derive(Deserialize)]
struct ChannelFields {
    exchange: String,
    #[serde(default)]
    market: Market,
    symbol: Option<String>,
    r#type: ChannelType,
    timeframe: Option<Timeframe>,
    provider: Option<String>,
    account_id: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ChannelType {
    Ticker,
    Orderbook,
    Trades,
    Candles,
    Footprint,
    Orders,
}

impl TryFrom<ChannelFields> for Subscription {
    type Error = String;

    fn try_from(fields: ChannelFields) -> Result<Self, String> {
        let ChannelFields { exchange, market, symbol, r#type, timeframe, provider, account_id } = fields;
        check_length("exchange", &exchange, 64)?;
        if let Some(symbol) = &symbol {
            check_length("symbol", symbol, 128)?;
        }
        if let Some(provider) = &provider {
            check_length("provider", provider, usize::MAX)?;
        }
        let kind = match r#type {
            ChannelType::Ticker => ChannelKind::Stream(StreamKind::Ticker),
            ChannelType::Orderbook => ChannelKind::Stream(StreamKind::Orderbook),
            ChannelType::Trades => ChannelKind::Stream(StreamKind::Trades),
            ChannelType::Candles => {
                // Bars shorter than a minute exist only as footprints.
                let timeframe = timeframe.filter(|timeframe| timeframe.us() >= MINUTE);
                ChannelKind::Stream(StreamKind::Candles(timeframe.ok_or("timeframe: candles need a timeframe")?))
            }
            ChannelType::Footprint => {
                let known = timeframe.filter(|timeframe| FOOTPRINT_TIMEFRAMES.contains(timeframe));
                ChannelKind::Footprint(known.ok_or_else(|| {
                    let names = FOOTPRINT_TIMEFRAMES.map(Timeframe::as_str).join(", ");
                    format!("timeframe: footprint needs a timeframe: {names}")
                })?)
            }
            ChannelType::Orders => {
                let account_id = account_id.ok_or("account_id: orders need an account")?;
                check_length("account_id", &account_id, usize::MAX)?;
                return Ok(Self::Orders(OrdersChannel { account_id, exchange, market, symbol }));
            }
        };
        let symbol = symbol.ok_or("symbol: name the instrument")?;
        Ok(Self::Market(Channel { at: Instrument { exchange, market, symbol }, kind, provider }))
    }
}

fn check_length(field: &str, text: &str, max: usize) -> Result<(), String> {
    match text.chars().count() {
        0 => Err(format!("{field}: must not be empty")),
        length if length > max => Err(format!("{field}: at most {max} characters")),
        _ => Ok(()),
    }
}

/// A text of 1 to `MAX` characters.
fn text<'de, D: Deserializer<'de>, const MAX: usize>(deserializer: D) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    check_length("text", &text, MAX).map_err(D::Error::custom)?;
    Ok(text)
}

fn optional_text<'de, D: Deserializer<'de>, const MAX: usize>(deserializer: D) -> Result<Option<String>, D::Error> {
    text::<D, MAX>(deserializer).map(Some)
}

/// `id` is chosen by the client and comes back in the answer.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum ClientMessage {
    /// Signs in, or replaces the token of the same person.
    Auth {
        #[serde(deserialize_with = "text::<_, { usize::MAX }>")]
        token: String,
    },
    Subscribe {
        #[serde(deserialize_with = "text::<_, 128>")]
        id: String,
        channel: Subscription,
    },
    Unsubscribe {
        #[serde(deserialize_with = "text::<_, { usize::MAX }>")]
        topic: String,
    },
    /// Asks for a fresh snapshot after a gap in `seq`.
    Resync {
        #[serde(deserialize_with = "text::<_, { usize::MAX }>")]
        topic: String,
    },
    Ping {
        #[serde(default, deserialize_with = "optional_text::<_, 128>")]
        id: Option<String>,
    },
    Command {
        #[serde(deserialize_with = "text::<_, 128>")]
        id: String,
        #[serde(deserialize_with = "text::<_, { usize::MAX }>")]
        name: String,
        #[serde(default)]
        input: Map<String, Value>,
    },
    /// The answer of a terminal page to a `ui:command`.
    #[serde(rename = "ui:result")]
    UiResult {
        #[serde(deserialize_with = "text::<_, { usize::MAX }>")]
        command_id: String,
        ok: bool,
        error: Option<String>,
        data: Option<Value>,
    },
}

impl ClientMessage {
    pub fn parse(text: &str) -> Result<Self, ApiError> {
        let not_an_object = || ApiError::with(ErrorCode::BadRequest, "messages are JSON objects");
        if !text.trim_start().starts_with('{') {
            return Err(not_an_object());
        }
        serde_json::from_str(text).map_err(|error| {
            if error.is_data() { ApiError::with(ErrorCode::BadRequest, error.to_string()) } else { not_an_object() }
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamState {
    Live,
    Retrying,
}

/// Where the data of a topic comes from now.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Status {
    pub state: StreamState,
    /// `None` while no provider answers.
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_in_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ApiError>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerMessage<'a> {
    Hello {
        server_version: &'a str,
        contract_version: &'a str,
        connection_id: &'a str,
    },
    Authenticated {
        user_id: &'a str,
    },
    Subscribed {
        id: &'a str,
        topic: &'a str,
        provider: &'a str,
        transport: StreamMode,
        /// The time between two polls; `None` for a push stream.
        interval_ms: Option<u64>,
    },
    Unsubscribed {
        topic: &'a str,
    },
    Ticker {
        topic: &'a str,
        data: &'a Ticker,
    },
    Trades {
        topic: &'a str,
        data: &'a Trades,
    },
    Candles {
        topic: &'a str,
        data: &'a Candles,
    },
    BookSnapshot {
        topic: &'a str,
        seq: u64,
        data: &'a OrderBook,
    },
    BookDelta {
        topic: &'a str,
        data: &'a OrderBookDelta,
    },
    Footprint {
        topic: &'a str,
        seq: u64,
        /// The whole footprint; otherwise only the bars and levels that changed.
        snapshot: bool,
        data: &'a Footprint,
    },
    Orders {
        topic: &'a str,
        /// Every open order; otherwise only those that changed or ended.
        snapshot: bool,
        data: &'a Orders,
    },
    Status {
        topic: &'a str,
        #[serde(flatten)]
        status: &'a Status,
    },
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        topic: Option<&'a str>,
        error: &'a ApiError,
        /// The topic, or without a topic the connection, is over.
        fatal: bool,
    },
    Pong {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<&'a str>,
    },
    /// A change of the stored state of the person, in every open page.
    #[serde(rename = "state:changed")]
    StateChanged {
        event: StateChanged<'a>,
    },
    /// Asks the terminal page to do something; it answers with `ui:result`.
    #[serde(rename = "ui:command")]
    UiCommand {
        command_id: &'a str,
        #[serde(rename = "type")]
        kind: &'a str,
        payload: &'a Value,
    },
    #[serde(rename = "command:result")]
    CommandResult {
        id: &'a str,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<&'a RawValue>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<&'a ApiError>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refusal(text: &str) -> String {
        ClientMessage::parse(text).expect_err(text).message
    }

    fn channel(fields: &str) -> Result<Subscription, serde_json::Error> {
        serde_json::from_str(&format!(r#"{{"exchange":"bybit","symbol":"BTC/USDT",{fields}}}"#))
    }

    fn topic(subscription: Subscription) -> String {
        match subscription {
            Subscription::Market(channel) => channel.topic(),
            Subscription::Orders(channel) => channel.topic(),
        }
    }

    #[test]
    fn names_topics() {
        let topic = |fields| topic(channel(fields).unwrap());
        assert_eq!(topic(r#""type":"ticker""#), "auto:bybit:spot:BTC/USDT:ticker:");
        assert_eq!(topic(r#""type":"trades","timeframe":"1h""#), "auto:bybit:spot:BTC/USDT:trades:");
        assert_eq!(
            topic(r#""type":"candles","timeframe":"1M","market":"futures","provider":"demo""#),
            "demo:bybit:futures:BTC/USDT:candles:1M"
        );
        assert_eq!(topic(r#""type":"footprint","timeframe":"5s""#), "auto:bybit:spot:BTC/USDT:footprint:5s");
        assert_eq!(topic(r#""type":"orders","account_id":"a1""#), "account:a1:bybit:spot:BTC/USDT:orders");
    }

    #[test]
    fn follows_the_orders_of_one_symbol_or_all() {
        let read = |fields: &str| {
            serde_json::from_str::<Subscription>(&format!(r#"{{"exchange":"bybit","market":"futures"{fields}}}"#))
        };
        let all = read(r#","type":"orders","account_id":"a1""#).unwrap();
        assert_eq!(topic(all), "account:a1:bybit:futures::orders");
        let refusal = |fields| read(fields).unwrap_err().to_string();
        assert!(refusal(r#","type":"orders""#).contains("account_id"));
        assert!(refusal(r#","type":"orders","account_id":"""#).contains("must not be empty"));
        assert!(refusal(r#","type":"orders","account_id":"a1","symbol":"""#).contains("must not be empty"));
        assert!(refusal(r#","type":"ticker","account_id":"a1""#).contains("symbol"));
    }

    #[test]
    fn names_timeframes_like_the_contract() {
        for name in
            ["5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "1w", "1M"]
        {
            let timeframe: Timeframe = serde_json::from_value(name.into()).unwrap();
            assert_eq!(timeframe.as_str(), name);
        }
        let candles = |timeframe| channel(&format!(r#""type":"candles","timeframe":"{timeframe}""#));
        assert!(candles("1m").is_ok());
        assert!(candles("30s").is_err());
    }

    #[test]
    fn says_what_is_wrong_with_a_message() {
        for text in [r#"{"op":"#, "[]", r#"["ping"]"#, "", "1"] {
            assert_eq!(refusal(text), "messages are JSON objects", "{text}");
        }
        assert!(refusal(r#"{"op":"dance"}"#).contains("dance"));
        assert!(refusal(r#"{"op":"subscribe","id":"x"}"#).contains("channel"));
        assert!(refusal(r#"{"op":"ping","id":""}"#).contains("must not be empty"));
        let candles = r#"{"op":"subscribe","id":"x","channel":{"exchange":"a","symbol":"b","type":"candles"}}"#;
        assert!(refusal(candles).contains("timeframe: candles need a timeframe"));
        let hours = candles.replace("candles\"", "footprint\",\"timeframe\":\"1h\"");
        assert!(refusal(&hours).contains("footprint needs a timeframe: 5s, 15s, 30s, 1m, 5m"));
        let long = candles.replace("\"x\"", &format!("\"{}\"", "x".repeat(129)));
        assert!(refusal(&long).contains("at most 128 characters"));
    }

    #[test]
    fn reads_messages() {
        assert!(matches!(ClientMessage::parse(r#"{"op":"ping"}"#), Ok(ClientMessage::Ping { id: None })));
        let result = r#"{"op":"ui:result","command_id":"1","ok":true}"#;
        assert!(matches!(ClientMessage::parse(result), Ok(ClientMessage::UiResult { ok: true, .. })));
        let command = r#" {"op":"command","id":"1","name":"runtime.info"}"#;
        assert!(matches!(ClientMessage::parse(command), Ok(ClientMessage::Command { input, .. }) if input.is_empty()));
    }
}

//! Requests to the process of a provider: `POST …/<method>`, JSON both ways.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{Method, StatusCode};
use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use reqwest::{RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::time::timeout;

use crate::contract::{ApiError, Candles, ErrorCode, OrderBook, Ticker, Trades};
use crate::host::{Host, Lease, Process, ProviderDescription};
use crate::market::{Answer, Update};
use crate::modules::Modules;

/// ccxt gives up on one request after 30 seconds, but the first question about an exchange also loads its markets.
const READING: Duration = Duration::from_secs(60);
/// An order whose answer was lost is looked up before the process answers.
const SENDING: Duration = Duration::from_secs(120);
/// Far more than a whole order book.
const LONGEST_LINE: usize = 8 * 1024 * 1024;

/// Why there is no result.
#[derive(Debug)]
pub enum Failure {
    /// Nothing happened, or the process tells itself what did.
    Refused(ApiError),
    /// The process got the request. Nobody knows what it did with it.
    Lost(ErrorCode, String),
}

impl Failure {
    /// Of a question, which does no harm when it is asked again.
    fn of_a_question(self) -> ApiError {
        match self {
            Self::Refused(error) => error,
            Self::Lost(code, what_happened) => ApiError::with(code, what_happened),
        }
    }
}

/// Which process, and who is meant there.
pub enum Calls {
    /// ccxt has a process for itself.
    Ccxt(Host),
    /// The modules share one.
    Module { modules: Arc<Modules>, provider: Arc<ProviderDescription> },
}

impl Calls {
    /// Asks for something that changes nothing.
    pub async fn ask<T: DeserializeOwned>(&self, method: &str, request: &impl Serialize) -> Answer<T> {
        self.call(method, request, READING).await.map_err(Failure::of_a_question)
    }

    /// Asks for something that must not happen twice. The caller says what a lost answer means.
    pub async fn send<T: DeserializeOwned>(&self, method: &str, request: &impl Serialize) -> Result<T, Failure> {
        self.call(method, request, SENDING).await
    }

    async fn call<T: DeserializeOwned>(
        &self,
        method: &str,
        request: &impl Serialize,
        patience: Duration,
    ) -> Result<T, Failure> {
        let process = self.lease().await.map_err(Failure::Refused)?;
        let asked = self.request(&process, method, request).timeout(patience);
        let answer = self.whole(asked.send().await.map_err(|error| self.lost(&error))?).await?;
        serde_json::from_slice(&answer).map_err(|error| {
            tracing::error!("{} answered {method} with something else: {error}", self.name());
            Failure::Lost(ErrorCode::Internal, format!("The answer of {} cannot be read.", self.name()))
        })
    }

    /// The updates of one topic. The process keeps the stream open for as long as somebody reads it.
    pub async fn stream(&self, request: &impl Serialize) -> Answer<BoxStream<'static, Answer<Update>>> {
        let process = self.lease().await?;
        let asked = self.request(&process, "stream", request).send();
        let answer = timeout(READING, asked).await.map_err(|_| ApiError::new(ErrorCode::Timeout))?;
        let answer = answer.map_err(|error| self.lost(&error).of_a_question())?;
        if answer.status() != StatusCode::OK {
            let refused = self.whole(answer).await.err();
            return Err(refused.map_or_else(|| ApiError::new(ErrorCode::Internal), Failure::of_a_question));
        }
        let name = self.name().to_owned();
        let lines = Lines { name, parts: answer.bytes_stream().boxed(), waiting: Vec::new(), _process: process };
        let updates = stream::unfold(lines, |mut lines| async { Some((lines.next().await?, lines)) });
        Ok(updates.boxed())
    }

    /// The process of the modules ends with them, not with one provider.
    pub async fn close(&self) {
        if let Self::Ccxt(host) = self {
            host.close().await;
        }
    }

    async fn lease(&self) -> Answer<Lease> {
        let lease = match self {
            Self::Ccxt(host) => host.lease().await,
            Self::Module { modules, .. } => modules.lease().await,
        };
        lease.map_err(|why| ApiError::with(ErrorCode::UpstreamUnavailable, why.to_string()))
    }

    fn request(&self, process: &Process, method: &str, request: &impl Serialize) -> RequestBuilder {
        #[derive(Serialize)]
        struct Addressed<'a, T> {
            provider: &'a str,
            /// Another module may have taken the id since. It must not get the keys of this request.
            module: Option<&'a str>,
            #[serde(flatten)]
            request: &'a T,
        }
        match self {
            Self::Ccxt(_) => process.request(Method::POST, &format!("/exchanges/{method}")).json(request),
            // Not a route of a module: a caller of the API must not reach it.
            Self::Module { provider, .. } => process
                .own_request(Method::POST, &format!("/providers/{method}"))
                .json(&Addressed { provider: &provider.id, module: provider.module_id.as_deref(), request }),
        }
    }

    /// For what a person reads.
    fn name(&self) -> &str {
        match self {
            Self::Ccxt(_) => "ccxt",
            Self::Module { provider, .. } => &provider.display_name,
        }
    }

    /// The body of a good answer, or the error that the process tells.
    async fn whole(&self, answer: Response) -> Result<Bytes, Failure> {
        #[derive(Deserialize)]
        struct Refusal {
            error: ApiError,
        }
        let status = answer.status();
        let body = answer.bytes().await.map_err(|error| self.lost(&error))?;
        if status == StatusCode::OK {
            return Ok(body);
        }
        Err(match serde_json::from_slice::<Refusal>(&body) {
            Ok(refusal) => Failure::Refused(refusal.error),
            Err(_) => {
                Failure::Lost(ErrorCode::Internal, format!("The process of {} answered with {status}.", self.name()))
            }
        })
    }

    fn lost(&self, error: &reqwest::Error) -> Failure {
        let name = self.name();
        if error.is_connect() {
            let nothing_sent = format!("the process of {name} takes no connection");
            Failure::Refused(ApiError::with(ErrorCode::UpstreamUnavailable, nothing_sent))
        } else if error.is_timeout() {
            Failure::Lost(ErrorCode::Timeout, format!("{name} did not answer in time."))
        } else {
            let ended = format!("The process of {name} ended before it answered.");
            Failure::Lost(ErrorCode::UpstreamUnavailable, ended)
        }
    }
}

/// The answer of a stream: one JSON object a line.
struct Lines {
    /// Whose they are.
    name: String,
    parts: BoxStream<'static, reqwest::Result<Bytes>>,
    waiting: Vec<u8>,
    /// Stays while this is read.
    _process: Lease,
}

impl Lines {
    async fn next(&mut self) -> Option<Answer<Update>> {
        loop {
            if let Some(end) = self.waiting.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = self.waiting.drain(..=end).collect();
                return Some(self.update(&line));
            }
            if self.waiting.len() > LONGEST_LINE {
                let endless = format!("{} sent an update without an end", self.name);
                return Some(Err(ApiError::with(ErrorCode::Internal, endless)));
            }
            // However it ends, the last line has told what there was to tell.
            self.waiting.extend_from_slice(&self.parts.next().await?.ok()?);
        }
    }

    fn update(&self, line: &[u8]) -> Answer<Update> {
        #[derive(Deserialize)]
        #[serde(tag = "type", content = "data", rename_all = "lowercase")]
        enum Line {
            Ticker(Ticker),
            Orderbook(OrderBook),
            Trades(Trades),
            Candles(Candles),
            Error(ApiError),
        }
        match serde_json::from_slice(line) {
            Ok(Line::Ticker(ticker)) => Ok(Update::Ticker(ticker)),
            Ok(Line::Orderbook(book)) => Ok(Update::Book(book)),
            Ok(Line::Trades(trades)) => Ok(Update::Trades(trades)),
            Ok(Line::Candles(candles)) => Ok(Update::Candles(candles)),
            Ok(Line::Error(error)) => Err(error),
            Err(error) => {
                tracing::error!("{} sent an update that cannot be read: {error}", self.name);
                Err(ApiError::with(ErrorCode::Internal, format!("an update of {} cannot be read", self.name)))
            }
        }
    }
}

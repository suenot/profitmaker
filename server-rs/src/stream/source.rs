use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream::{self, BoxStream};
use tokio::time::sleep;

use super::topic::Live;
use crate::contract::{ApiError, ErrorCode, StreamKind, StreamMode};
use crate::market::{Answer, MarketProvider, StreamRequest, Update};

/// The updates of one provider: pushed by it, or asked for on a timer.
pub struct Source<'a> {
    provider: &'a dyn MarketProvider,
    request: &'a StreamRequest,
    live: Live,
    updates: BoxStream<'a, Answer<Update>>,
    delivered: bool,
}

impl<'a> Source<'a> {
    pub fn open(provider: &'a dyn MarketProvider, request: &'a StreamRequest) -> Self {
        let pushed = provider.stream(request);
        let interval = pushed.is_none().then(|| poll_every(request.kind));
        Self {
            provider,
            request,
            live: Live::new(provider.id(), interval),
            updates: pushed.unwrap_or_else(|| polled(provider, request)),
            delivered: false,
        }
    }

    pub fn id(&self) -> &'a str {
        self.provider.id()
    }

    pub fn live(&self) -> &Live {
        &self.live
    }

    /// The next update. After an error the source is over. Safe to drop half way.
    pub async fn next(&mut self) -> Answer<Update> {
        loop {
            let error = match self.updates.next().await {
                Some(Ok(update)) => {
                    self.delivered = true;
                    return Ok(update);
                }
                Some(Err(error)) => error,
                None => ApiError::with(ErrorCode::UpstreamUnavailable, "the stream ended"),
            };
            if !self.can_poll_instead(&error) {
                return Err(error.answered_by(self.id()));
            }
            self.live = Live::new(self.id(), Some(poll_every(self.request.kind)));
            self.updates = polled(self.provider, self.request);
        }
    }

    /// A provider may learn only when it is asked that the exchange does not push this data.
    fn can_poll_instead(&self, error: &ApiError) -> bool {
        self.live.transport == StreamMode::Push
            && !self.delivered
            && error.code == ErrorCode::NotSupported
            && self.provider.capabilities().data.get(&self.request.kind.data()).is_some_and(|support| support.fetch)
    }
}

fn poll_every(kind: StreamKind) -> Duration {
    match kind {
        StreamKind::Orderbook => Duration::from_millis(500),
        StreamKind::Trades => Duration::from_secs(1),
        StreamKind::Candles(_) => Duration::from_secs(5),
        StreamKind::Ticker => Duration::from_secs(600),
    }
}

/// Asks at once, then every time the interval has passed since the last answer.
fn polled<'a>(provider: &'a dyn MarketProvider, request: &'a StreamRequest) -> BoxStream<'a, Answer<Update>> {
    let asks = stream::unfold(false, move |asked| async move {
        if asked {
            sleep(poll_every(request.kind)).await;
        }
        Some((ask(provider, request).await, true))
    });
    asks.boxed()
}

async fn ask(provider: &dyn MarketProvider, request: &StreamRequest) -> Answer<Update> {
    let at = &request.at;
    Ok(match request.kind {
        StreamKind::Ticker => Update::Ticker(provider.ticker(at).await?),
        StreamKind::Orderbook => Update::Book(provider.order_book(at, None).await?),
        StreamKind::Trades => Update::Trades(provider.trades(at, None, None).await?),
        // The bar that runs and the one that may have closed since.
        StreamKind::Candles(timeframe) => Update::Candles(provider.candles(at, timeframe, None, Some(2)).await?),
    })
}

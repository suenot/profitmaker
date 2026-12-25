use std::sync::Arc;
use std::time::Duration;

use tokio::time::{Instant, interval_at, sleep};

use super::hub::{Hub, nobody_streams, pick};
use super::source::Source;
use super::topic::{Event, Topic};
use crate::contract::{ApiError, ChannelKind, Status, StreamState, Timeframe};
use crate::market::{Lineup, MarketProvider, Pick, Registry, StreamRequest, Update};

const RETRY_BASE_MS: u64 = 1000;
const RETRY_MAX_MS: u64 = 60_000;
/// How often a topic looks whether a better provider is back.
const LOOK_FOR_BETTER: Duration = Duration::from_secs(60);
const FOLLOW_AGAIN: Duration = Duration::from_secs(1);

/// Keeps a topic supplied until nobody can serve it.
pub async fn follow(hub: Arc<Hub>, topic: Arc<Topic>) {
    let error = match topic.channel.kind {
        ChannelKind::Stream(kind) => {
            let request = StreamRequest { at: topic.channel.at.clone(), kind };
            let pick = pick(&topic.channel);
            let refused = Vec::new();
            Upstream { registry: &hub.registry, topic: &topic, request: &request, pick, refused, attempt: 0 }
                .run()
                .await
        }
        ChannelKind::Footprint(timeframe) => footprint(&hub, &topic, timeframe).await,
    };
    hub.fail(&topic, &error);
}

/// The providers of one topic, one after another.
struct Upstream<'a> {
    registry: &'a Registry,
    topic: &'a Topic,
    request: &'a StreamRequest,
    pick: Pick<'a>,
    /// They said that they do not have the data: no use to go back to them.
    refused: Vec<String>,
    /// Rounds in a row in which nobody sent anything.
    attempt: u32,
}

impl Upstream<'_> {
    /// Returns why nobody can serve the topic.
    async fn run(&mut self) -> ApiError {
        loop {
            let lineup = self.registry.now();
            let candidates = match lineup.candidates(&self.pick) {
                Ok(candidates) => candidates,
                Err(error) => return error,
            };
            let mut tried = Vec::new();
            let mut reason: Option<ApiError> = None;
            while let Some(provider) = candidates.iter().find(|provider| !tried.contains(&provider.id())) {
                let (id, error) = self.serve(&lineup, *provider).await;
                if !error.code.allows_failover() {
                    return error;
                }
                tried.push(id);
                // One provider that may come back is enough to try again.
                if !reason.as_ref().is_some_and(|reason| reason.code.counts_against_health()) {
                    reason = Some(error);
                }
            }
            let Some(error) = reason else { return nobody_streams(&self.topic.channel) };
            if !error.code.counts_against_health() {
                return error;
            }
            let usual_ms = RETRY_BASE_MS.saturating_mul(1 << self.attempt.min(16)).min(RETRY_MAX_MS);
            // An exchange that says when to come back is not asked before.
            let wait_ms = error.retry_after_ms.map_or(usual_ms, |asked_ms| usual_ms.max(asked_ms));
            self.attempt += 1;
            let state = StreamState::Retrying;
            self.topic.retry(Status { state, provider: None, retry_in_ms: Some(wait_ms), error: Some(error) });
            sleep(Duration::from_millis(wait_ms)).await;
        }
    }

    /// Follows the provider, and moves to a better one as soon as that sends data.
    /// Returns who failed in the end, and why.
    async fn serve<'l>(&mut self, lineup: &'l Lineup, provider: &'l dyn MarketProvider) -> (&'l str, ApiError)
    where
        Self: 'l,
    {
        let mut current = Source::open(provider, self.request);
        let mut better = None;
        let mut look = interval_at(Instant::now() + LOOK_FOR_BETTER, LOOK_FOR_BETTER);
        loop {
            tokio::select! {
                update = current.next() => match update {
                    Ok(update) => self.deliver(lineup, &current, update),
                    Err(error) => {
                        self.failed(lineup, current.id(), &error);
                        return (current.id(), error);
                    }
                },
                Some((source, update)) = first_of(&mut better) => match update {
                    Ok(update) => {
                        self.deliver(lineup, &source, update);
                        current = source;
                    }
                    Err(error) => self.failed(lineup, source.id(), &error),
                },
                _ = look.tick() => if better.is_none() {
                    better = self.better_than(lineup, current.id());
                },
            }
        }
    }

    fn better_than<'l>(&self, lineup: &'l Lineup, id: &str) -> Option<Source<'l>>
    where
        Self: 'l,
    {
        let mut better = lineup.better(&self.pick, id).into_iter();
        let provider = better.find(|provider| !self.refused.iter().any(|refused| refused == provider.id()))?;
        Some(Source::open(provider, self.request))
    }

    fn deliver(&mut self, lineup: &Lineup, source: &Source<'_>, update: Update) {
        self.attempt = 0;
        lineup.health().success(source.id(), self.pick.exchange);
        self.topic.deliver(source.live(), update);
    }

    fn failed(&mut self, lineup: &Lineup, id: &str, error: &ApiError) {
        if error.code.counts_against_health() {
            lineup.health().failure(id, self.pick.exchange, error.code);
        } else {
            self.refused.push(id.to_owned());
        }
    }
}

/// Takes the source out with its first update or error; waits for ever without a source.
async fn first_of<'a>(source: &mut Option<Source<'a>>) -> Option<(Source<'a>, Result<Update, ApiError>)> {
    let update = match source {
        Some(source) => source.next().await,
        None => std::future::pending().await,
    };
    source.take().map(|source| (source, update))
}

/// Passes on what the footprints of the server make of the trades.
async fn footprint(hub: &Arc<Hub>, topic: &Topic, timeframe: Timeframe) -> ApiError {
    loop {
        let mut events = match hub.footprints.follow(hub, &topic.channel, timeframe) {
            Ok(events) => events,
            Err(error) => return error,
        };
        while let Some(event) = events.recv().await {
            match event {
                Event::Live(live) => topic.go_live(&live),
                Event::Retrying(status) => topic.retry(status),
                Event::Footprint { data, snapshot } => topic.footprint(data, snapshot),
                Event::Failed(error) => return error,
                Event::Trades(_) | Event::Price(_) => {}
            }
        }
        // The trades were let go at the moment they were asked for.
        sleep(FOLLOW_AGAIN).await;
    }
}

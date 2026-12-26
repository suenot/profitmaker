use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::mpsc::UnboundedSender;

use super::book::BookState;
use super::outbox::{Frame, Outbox, encode};
use super::seen::Seen;
use crate::contract::{
    ApiError, Candle, Candles, Channel, ChannelKind, FOOTPRINT_MAX_BARS, Footprint, FootprintBar, FootprintLevel,
    ServerMessage, Status, StreamKind, StreamMode, StreamState, Ticker, Trades,
};
use crate::market::Update;

/// Bars a new follower of a candle topic gets at once.
const KEPT_CANDLES: usize = 10;

/// A connection or a part of the server that follows topics.
pub type ClientId = u64;

/// Who sends the data now, and how.
#[derive(Clone, Debug, PartialEq)]
pub struct Live {
    pub provider: String,
    pub transport: StreamMode,
    pub interval_ms: Option<u64>,
}

impl Live {
    /// With an interval the provider is asked on a timer, without one it pushes.
    pub fn new(provider: &str, interval: Option<Duration>) -> Self {
        let transport = if interval.is_some() { StreamMode::Pull } else { StreamMode::Push };
        let interval_ms = interval.map(|every| u64::try_from(every.as_millis()).unwrap_or(u64::MAX));
        Self { provider: provider.to_owned(), transport, interval_ms }
    }
}

/// What a follower inside the server hears.
#[derive(Debug)]
pub enum Event {
    /// This provider sends the data from now on.
    Live(Live),
    /// Nobody answers; the topic tries again.
    Retrying(Status),
    Trades(Arc<Trades>),
    /// The price of the last trade, from a ticker.
    Price(f64),
    /// A whole footprint, or the bars and levels that changed.
    Footprint {
        data: Footprint,
        snapshot: bool,
    },
    /// The topic is over.
    Failed(ApiError),
}

/// Where the messages of a follower go.
pub enum Sink {
    Socket {
        out: Outbox,
        /// The id of the subscribe message.
        request: String,
    },
    Watcher(UnboundedSender<Event>),
}

struct Subscriber {
    client: ClientId,
    sink: Sink,
    /// Nobody has sent data since it came.
    waiting: bool,
}

/// What a new follower starts from.
enum Latest {
    Ticker(Option<Ticker>),
    Book(BookState),
    Trades(Seen),
    Candles(Option<Candles>),
    Footprint { seq: u64, data: Option<Footprint> },
}

struct State {
    subscribers: Vec<Subscriber>,
    live: Option<Live>,
    retrying: Option<Status>,
    latest: Latest,
}

/// The followers of one channel and what they were told.
pub struct Topic {
    pub key: String,
    pub channel: Channel,
    state: Mutex<State>,
}

impl Topic {
    pub fn new(key: String, channel: Channel) -> Self {
        let latest = match channel.kind {
            ChannelKind::Stream(StreamKind::Ticker) => Latest::Ticker(None),
            ChannelKind::Stream(StreamKind::Orderbook) => Latest::Book(BookState::default()),
            ChannelKind::Stream(StreamKind::Trades) => Latest::Trades(Seen::default()),
            ChannelKind::Stream(StreamKind::Candles(_)) => Latest::Candles(None),
            ChannelKind::Footprint(_) => Latest::Footprint { seq: 0, data: None },
        };
        let state = State { subscribers: Vec::new(), live: None, retrying: None, latest };
        Self { key, channel, state: Mutex::new(state) }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds a follower and tells it where the topic stands.
    pub fn join(&self, client: ClientId, sink: Sink) {
        let mut state = self.lock();
        match &sink {
            Sink::Socket { out, request } => {
                if let Some(live) = &state.live {
                    out.send(&subscribed(&self.key, request, live));
                    state.latest.send(&self.key, out);
                }
                if let Some(status) = &state.retrying {
                    out.send(&ServerMessage::Status { topic: &self.key, status });
                }
            }
            Sink::Watcher(events) => {
                let live = state.live.clone().map(Event::Live);
                let retrying = state.retrying.clone().map(Event::Retrying);
                let price = match &state.latest {
                    Latest::Ticker(Some(ticker)) if retrying.is_none() => ticker.last.map(Event::Price),
                    _ => None,
                };
                for event in live.into_iter().chain(retrying).chain(price) {
                    let _ = events.send(event);
                }
            }
        }
        let waiting = state.live.is_none();
        state.subscribers.push(Subscriber { client, sink, waiting });
    }

    /// Says whether nobody follows the topic any more.
    pub fn leave(&self, client: ClientId) -> bool {
        let mut state = self.lock();
        state.subscribers.retain(|subscriber| subscriber.client != client);
        state.subscribers.is_empty()
    }

    /// Someone serves the topic, without data yet.
    pub fn go_live(&self, live: &Live) {
        self.lock().go_live(&self.key, live);
    }

    /// Passes an update on, without what the followers know already.
    pub fn deliver(&self, live: &Live, update: Update) {
        let topic = self.key.as_str();
        let mut state = self.lock();
        let moved = state.go_live(topic, live);
        let State { subscribers, latest, .. } = &mut *state;
        match (latest, update) {
            (Latest::Ticker(last), Update::Ticker(ticker)) => {
                publish(subscribers, &ServerMessage::Ticker { topic, data: &ticker });
                if let Some(price) = ticker.last {
                    tell(subscribers, || Event::Price(price));
                }
                *last = Some(ticker);
            }
            // Deltas of one source cannot go on from the book of another.
            (Latest::Book(book), Update::Book(next)) if moved || book.last().is_none() => {
                let (seq, data) = book.reset(next);
                publish(subscribers, &ServerMessage::BookSnapshot { topic, seq, data });
            }
            (Latest::Book(book), Update::Book(next)) => {
                if let Some(data) = book.apply(next) {
                    publish(subscribers, &ServerMessage::BookDelta { topic, data: &data });
                }
            }
            (Latest::Trades(seen), Update::Trades(mut trades)) => {
                trades.trades.retain(|trade| seen.is_new(&trade.id));
                if trades.trades.is_empty() {
                    return;
                }
                publish(subscribers, &ServerMessage::Trades { topic, data: &trades });
                let trades = Arc::new(trades);
                tell(subscribers, || Event::Trades(Arc::clone(&trades)));
            }
            (Latest::Candles(kept), Update::Candles(mut candles)) => {
                let kept = kept.get_or_insert_with(|| Candles { candles: Vec::new(), ..candles.clone() });
                kept.ts_precision = candles.ts_precision;
                keep_changed(&mut kept.candles, &mut candles.candles);
                if !candles.candles.is_empty() {
                    publish(subscribers, &ServerMessage::Candles { topic, data: &candles });
                }
            }
            _ => tracing::warn!("{} sent data that {topic} is not about", live.provider),
        }
    }

    /// Passes a footprint on; without `snapshot` it holds only what changed.
    pub fn footprint(&self, footprint: Footprint, snapshot: bool) {
        let mut state = self.lock();
        let State { subscribers, latest: Latest::Footprint { seq, data }, .. } = &mut *state else { return };
        *seq += 1;
        let snapshot = snapshot || data.is_none();
        publish(subscribers, &ServerMessage::Footprint { topic: &self.key, seq: *seq, snapshot, data: &footprint });
        match data {
            Some(kept) if !snapshot => merge(kept, footprint),
            _ => *data = Some(footprint),
        }
    }

    /// Nobody answers for now.
    pub fn retry(&self, status: Status) {
        let mut state = self.lock();
        publish(&state.subscribers, &ServerMessage::Status { topic: &self.key, status: &status });
        tell(&state.subscribers, || Event::Retrying(status.clone()));
        state.retrying = Some(status);
    }

    /// Nobody can serve the topic. Its followers are told and let go.
    pub fn fail(&self, error: &ApiError) -> Vec<ClientId> {
        let gone = std::mem::take(&mut self.lock().subscribers);
        for Subscriber { sink, waiting, .. } in &gone {
            match sink {
                Sink::Socket { out, request } => {
                    let id = waiting.then_some(request.as_str());
                    out.send(&ServerMessage::Error { id, topic: Some(&self.key), error, fatal: true });
                }
                Sink::Watcher(events) => {
                    let _ = events.send(Event::Failed(error.clone()));
                }
            }
        }
        gone.into_iter().map(|subscriber| subscriber.client).collect()
    }

    /// Sends the whole book or footprint again. `false`: there is none.
    pub fn resync(&self, out: &Outbox) -> bool {
        let state = self.lock();
        match &state.latest {
            Latest::Book(_) | Latest::Footprint { .. } => state.latest.send(&self.key, out),
            _ => false,
        }
    }
}

impl State {
    /// Says whether the source is another one than before.
    fn go_live(&mut self, topic: &str, live: &Live) -> bool {
        let moved = self.live.as_ref() != Some(live);
        if !moved && self.retrying.is_none() {
            return false;
        }
        let announce = self.live.is_some() || self.retrying.is_some();
        self.live = Some(live.clone());
        self.retrying = None;
        for subscriber in &mut self.subscribers {
            if let (Sink::Socket { out, request }, true) = (&subscriber.sink, subscriber.waiting) {
                out.send(&subscribed(topic, request, live));
            }
            subscriber.waiting = false;
        }
        tell(&self.subscribers, || Event::Live(live.clone()));
        if announce {
            let provider = Some(live.provider.clone());
            let status = Status { state: StreamState::Live, provider, retry_in_ms: None, error: None };
            publish(&self.subscribers, &ServerMessage::Status { topic, status: &status });
        }
        moved
    }
}

impl Latest {
    /// Says whether there was something to send.
    fn send(&self, topic: &str, out: &Outbox) -> bool {
        match self {
            Self::Ticker(Some(data)) => out.send(&ServerMessage::Ticker { topic, data }),
            Self::Candles(Some(data)) => out.send(&ServerMessage::Candles { topic, data }),
            Self::Footprint { seq, data: Some(data) } => {
                out.send(&ServerMessage::Footprint { topic, seq: *seq, snapshot: true, data });
            }
            Self::Book(book) => {
                let Some((seq, data)) = book.last() else { return false };
                out.send(&ServerMessage::BookSnapshot { topic, seq, data });
            }
            _ => return false,
        }
        true
    }
}

fn subscribed<'a>(topic: &'a str, id: &'a str, live: &'a Live) -> ServerMessage<'a> {
    let Live { provider, transport, interval_ms } = live;
    ServerMessage::Subscribed { id, topic, provider, transport: *transport, interval_ms: *interval_ms }
}

/// Writes the message once for all connections, and not at all when there are none.
fn publish(subscribers: &[Subscriber], message: &ServerMessage<'_>) {
    let mut sockets = subscribers.iter().filter_map(|subscriber| match &subscriber.sink {
        Sink::Socket { out, .. } => Some(out),
        Sink::Watcher(_) => None,
    });
    let Some(first) = sockets.next() else { return };
    let Some(text) = encode(message) else { return };
    for out in sockets {
        out.push(Frame::Text(text.clone()));
    }
    first.push(Frame::Text(text));
}

fn tell(subscribers: &[Subscriber], event: impl Fn() -> Event) {
    for subscriber in subscribers {
        if let Sink::Watcher(events) = &subscriber.sink {
            let _ = events.send(event());
        }
    }
}

/// Merges the new bars into the kept ones; leaves in `next` only those that say something new.
fn keep_changed(kept: &mut Vec<Candle>, next: &mut Vec<Candle>) {
    let full = kept.len() >= KEPT_CANDLES;
    next.retain(|candle| match kept.binary_search_by_key(&candle.ts_us, |kept| kept.ts_us) {
        Ok(at) if kept[at] == *candle => false,
        Ok(at) => {
            kept[at] = *candle;
            true
        }
        // Older than all that is kept: it was sent and forgotten.
        Err(0) if full => false,
        Err(at) => {
            kept.insert(at, *candle);
            true
        }
    });
    kept.drain(..kept.len().saturating_sub(KEPT_CANDLES));
}

fn merge(kept: &mut Footprint, change: Footprint) {
    for mut bar in change.bars {
        match kept.bars.binary_search_by_key(&bar.ts_us, |kept| kept.ts_us) {
            Ok(at) => {
                let changed = std::mem::take(&mut bar.levels);
                let mut levels = std::mem::take(&mut kept.bars[at].levels);
                changed.into_iter().for_each(|level| put(&mut levels, level));
                kept.bars[at] = FootprintBar { levels, ..bar };
            }
            Err(at) => kept.bars.insert(at, bar),
        }
    }
    kept.bars.drain(..kept.bars.len().saturating_sub(FOOTPRINT_MAX_BARS));
    kept.ts_precision = change.ts_precision;
    kept.price_step = change.price_step;
    kept.since_us = change.since_us;
}

fn put(levels: &mut Vec<FootprintLevel>, level: FootprintLevel) {
    match levels.binary_search_by(|kept| kept[0].total_cmp(&level[0])) {
        Ok(at) => levels[at] = level,
        Err(at) => levels.insert(at, level),
    }
}

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
use tokio::task::JoinHandle;

use super::follow::follow;
use super::footprints::Footprints;
use super::outbox::Outbox;
use super::topic::{ClientId, Event, Sink, Topic};
use crate::contract::{ApiError, Channel, ErrorCode, Footprint, ServerMessage, Timeframe};
use crate::market::{Answer, Pick, Registry};

const MAX_TOPICS_PER_CLIENT: usize = 50;

/// All live topics. A topic runs while somebody follows it.
pub struct Hub {
    pub(super) registry: Arc<Registry>,
    pub(super) footprints: Footprints,
    /// Locked before the state of a topic, never after it.
    state: Mutex<State>,
    ids: AtomicU64,
}

#[derive(Default)]
struct State {
    topics: HashMap<String, Entry>,
    clients: HashMap<ClientId, HashSet<String>>,
}

struct Entry {
    topic: Arc<Topic>,
    _task: Task,
}

/// Work that stops when its handle is dropped.
pub struct Task(pub JoinHandle<()>);

impl Drop for Task {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl Hub {
    pub fn new(registry: Arc<Registry>) -> Arc<Self> {
        Arc::new(Self { registry, footprints: Footprints::default(), state: Mutex::default(), ids: AtomicU64::new(0) })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn next_id(&self) -> ClientId {
        self.ids.fetch_add(1, Ordering::Relaxed)
    }

    /// A connection; it leaves its topics when it is dropped.
    pub fn connect(self: &Arc<Self>, out: Outbox) -> Client {
        Client { hub: Arc::clone(self), id: self.next_id(), out }
    }

    /// Follows a topic from inside the server.
    pub fn watch(self: &Arc<Self>, channel: Channel) -> Answer<Watch> {
        let (sender, events) = unbounded_channel();
        let watch = Watch { hub: Arc::clone(self), id: self.next_id(), events };
        self.join(watch.id, channel, Sink::Watcher(sender))?;
        Ok(watch)
    }

    /// The footprint of the last bars, and the provider of its trades.
    pub async fn footprint(
        self: &Arc<Self>,
        channel: &Channel,
        timeframe: Timeframe,
        limit: usize,
    ) -> Answer<(Footprint, String)> {
        self.footprints.read(self, channel, timeframe, limit).await
    }

    fn join(self: &Arc<Self>, client: ClientId, channel: Channel, sink: Sink) -> Answer<()> {
        let key = channel.topic();
        let mut state = self.lock();
        state.admit(client, &key)?;
        if let Some(entry) = state.topics.get(&key) {
            entry.topic.join(client, sink);
        } else {
            if self.registry.now().candidates(&pick(&channel))?.is_empty() {
                return Err(nobody_streams(&channel));
            }
            let topic = Arc::new(Topic::new(key.clone(), channel));
            // It joins before the topic runs: the first trades are sent only once.
            topic.join(client, sink);
            let task = Task(tokio::spawn(follow(Arc::clone(self), Arc::clone(&topic))));
            state.topics.insert(key.clone(), Entry { topic, _task: task });
        }
        state.clients.entry(client).or_default().insert(key);
        Ok(())
    }

    /// `false`: the client does not follow the topic.
    fn leave(&self, client: ClientId, key: &str) -> bool {
        let mut state = self.lock();
        let follows = state.clients.get_mut(&client).is_some_and(|own| own.remove(key));
        if follows {
            state.leave(client, key);
        }
        follows
    }

    fn leave_all(&self, client: ClientId) {
        let mut state = self.lock();
        for key in state.clients.remove(&client).unwrap_or_default() {
            state.leave(client, &key);
        }
    }

    fn topic_of(&self, client: ClientId, key: &str) -> Option<Arc<Topic>> {
        let state = self.lock();
        let follows = state.clients.get(&client).is_some_and(|own| own.contains(key));
        state.topics.get(key).filter(|_| follows).map(|entry| Arc::clone(&entry.topic))
    }

    /// Ends a topic that nobody can serve.
    pub(super) fn fail(&self, topic: &Arc<Topic>, error: &ApiError) {
        let mut state = self.lock();
        // The key may belong to a newer topic already.
        if !state.topics.get(&topic.key).is_some_and(|entry| Arc::ptr_eq(&entry.topic, topic)) {
            return;
        }
        state.topics.remove(&topic.key);
        for client in topic.fail(error) {
            if let Some(own) = state.clients.get_mut(&client) {
                own.remove(&topic.key);
            }
        }
    }

    #[cfg(test)]
    pub(super) fn running(&self) -> usize {
        self.lock().topics.len()
    }
}

impl State {
    /// A client follows a topic once, and no more than so many.
    fn admit(&self, client: ClientId, key: &str) -> Answer<()> {
        let Some(own) = self.clients.get(&client) else { return Ok(()) };
        if own.contains(key) {
            return Err(ApiError::with(ErrorCode::Conflict, "already subscribed to this topic"));
        }
        if own.len() >= MAX_TOPICS_PER_CLIENT {
            let message = format!("subscription limit reached (max {MAX_TOPICS_PER_CLIENT} per connection)");
            return Err(ApiError::with(ErrorCode::RateLimited, message));
        }
        Ok(())
    }

    fn leave(&mut self, client: ClientId, key: &str) {
        if self.topics.get(key).is_some_and(|entry| entry.topic.leave(client)) {
            self.topics.remove(key);
        }
    }
}

/// Who may serve the channel.
pub(super) fn pick(channel: &Channel) -> Pick<'_> {
    Pick {
        exchange: &channel.at.exchange,
        market: channel.at.market,
        data: Some(channel.source().data()),
        pinned: channel.provider.as_deref(),
        live: true,
    }
}

pub(super) fn nobody_streams(channel: &Channel) -> ApiError {
    let (data, market) = (channel.source().data().as_str(), channel.at.market.as_str());
    let message = format!("no provider streams {data} for {} {market}", channel.at.exchange);
    ApiError::with(ErrorCode::NoProvider, message)
}

/// The topics of one connection.
pub struct Client {
    hub: Arc<Hub>,
    id: ClientId,
    out: Outbox,
}

impl Client {
    pub fn subscribe(&self, id: String, channel: Channel) {
        let sink = Sink::Socket { out: self.out.clone(), request: id.clone() };
        let topic = channel.topic();
        if let Err(error) = self.hub.join(self.id, channel, sink) {
            let (id, topic) = (Some(id.as_str()), Some(topic.as_str()));
            self.out.send(&ServerMessage::Error { id, topic, error: &error, fatal: true });
        }
    }

    pub fn unsubscribe(&self, topic: &str) {
        if self.hub.leave(self.id, topic) {
            self.out.send(&ServerMessage::Unsubscribed { topic });
        } else {
            self.refuse(topic, ErrorCode::NotFound, "not subscribed to this topic");
        }
    }

    /// Counts a topic that belongs to this connection alone and is not served from here.
    pub fn reserve(&self, topic: &str) -> Answer<()> {
        let mut state = self.hub.lock();
        state.admit(self.id, topic)?;
        state.clients.entry(self.id).or_default().insert(topic.to_owned());
        Ok(())
    }

    /// Such a topic has ended by itself.
    pub fn release(&self, topic: &str) {
        self.hub.leave(self.id, topic);
    }

    /// Sends the whole state of an order book or a footprint again.
    pub fn resync(&self, topic: &str) {
        if !self.hub.topic_of(self.id, topic).is_some_and(|topic| topic.resync(&self.out)) {
            self.refuse(topic, ErrorCode::BadRequest, "no order book or footprint on this topic yet");
        }
    }

    fn refuse(&self, topic: &str, code: ErrorCode, message: &str) {
        let error = ApiError::with(code, message);
        self.out.send(&ServerMessage::Error { id: None, topic: Some(topic), error: &error, fatal: false });
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        self.hub.leave_all(self.id);
    }
}

/// A part of the server that follows one topic until it is dropped.
pub struct Watch {
    hub: Arc<Hub>,
    id: ClientId,
    pub events: UnboundedReceiver<Event>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.hub.leave_all(self.id);
    }
}

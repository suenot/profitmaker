use std::sync::Arc;

use axum::extract::ws::Utf8Bytes;
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{Notify, mpsc};

use crate::contract::ServerMessage;

/// Messages that may wait for one connection.
const QUEUE: usize = 1024;

/// What the writer of a connection sends next.
#[derive(Debug)]
pub enum Frame {
    Text(Utf8Bytes),
    /// The last one, with its code and reason.
    Close(u16, &'static str),
}

/// The way to one connection. Nobody waits for a slow reader: a full queue ends its connection.
#[derive(Clone)]
pub struct Outbox {
    queue: mpsc::Sender<Frame>,
    full: Arc<Notify>,
}

impl Outbox {
    pub fn new() -> (Self, mpsc::Receiver<Frame>) {
        let (queue, frames) = mpsc::channel(QUEUE);
        (Self { queue, full: Arc::default() }, frames)
    }

    pub fn send(&self, message: &ServerMessage<'_>) {
        if let Some(text) = encode(message) {
            self.push(Frame::Text(text));
        }
    }

    pub fn push(&self, frame: Frame) {
        if let Err(TrySendError::Full(_)) = self.queue.try_send(frame) {
            self.full.notify_one();
        }
    }

    /// Resolves when a message did not fit.
    pub async fn overflowed(&self) {
        self.full.notified().await;
    }
}

/// The text of a message; one text goes to every connection of a topic.
pub fn encode(message: &ServerMessage<'_>) -> Option<Utf8Bytes> {
    match serde_json::to_string(message) {
        Ok(text) => Some(text.into()),
        Err(error) => {
            tracing::error!("cannot write a stream message: {error}");
            None
        }
    }
}

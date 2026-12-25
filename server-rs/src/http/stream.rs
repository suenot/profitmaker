//! The live side of the API: one WebSocket for each client, with many topics on it.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::http::header::ORIGIN;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::stream::{FuturesUnordered, SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Map, Value};
use tokio::sync::mpsc::Receiver;
use tokio::time::{Instant, interval_at, timeout};
use uuid::Uuid;

use crate::app::{App, Caller, VERSION};
use crate::commands::{self, Page};
use crate::contract::{ApiError, ClientMessage, ErrorCode, ServerMessage};
use crate::stream::{Client, Frame, OpenPage, Outbox, UiAnswer};

pub const PATH: &str = "/api/v2/stream";

const MAX_MESSAGE_BYTES: usize = 64 * 1024;
/// Most messages are small: large buffers for every connection would only cost memory.
const BUFFER_BYTES: usize = 4 * 1024;
/// A connection that is silent for this long is dead. The pings make a live one answer.
const IDLE: Duration = Duration::from_secs(120);
const PING: Duration = Duration::from_secs(50);
/// How long a closing connection may take to read what is left for it.
const LAST_WORDS: Duration = Duration::from_secs(1);
/// Messages written before the connection is flushed.
const BATCH: usize = 64;
/// Commands of one connection that run at the same time.
const MAX_COMMANDS: usize = 32;

const GOING_AWAY: u16 = 1001;
const INVALID_TOKEN: u16 = 4401;

/// A browser cannot set headers on a WebSocket, so a client signs in with a message.
/// Public market data needs no sign-in.
pub async fn open(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    socket: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let known = |origin: &[u8]| app.config.allowed_origins.iter().any(|allowed| allowed.as_bytes() == origin);
    if headers.get(ORIGIN).is_some_and(|origin| !origin.is_empty() && !known(origin.as_bytes())) {
        return (StatusCode::FORBIDDEN, "Origin not allowed").into_response();
    }
    let Ok(socket) = socket else {
        return (StatusCode::UPGRADE_REQUIRED, "Expected a WebSocket upgrade").into_response();
    };
    socket
        .max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .read_buffer_size(BUFFER_BYTES)
        .write_buffer_size(BUFFER_BYTES)
        .on_upgrade(move |socket| serve(app, socket))
}

async fn serve(app: Arc<App>, socket: WebSocket) {
    let mut stopping = app.stopping();
    let (out, frames) = Outbox::new();
    let (sink, mut messages) = socket.split();
    let mut writing = Box::pin(write(sink, frames));
    let mut session = Session::new(app, out.clone());
    tokio::select! {
        () = &mut writing => return,
        // Too slow for what it follows. It may come back and start from fresh snapshots.
        () = out.overflowed() => return,
        () = session.read(&mut messages) => {}
        _ = stopping.wait_for(|stop| *stop) => out.push(Frame::Close(GOING_AWAY, "the server is stopping")),
    }
    // With the last way to the connection gone, the writer ends after what is queued.
    drop((session, out));
    let goodbye = async {
        writing.await;
        while let Some(Ok(_)) = messages.next().await {}
    };
    let _ = timeout(LAST_WORDS, goodbye).await;
}

async fn write(mut sink: SplitSink<WebSocket, Message>, mut queue: Receiver<Frame>) {
    let mut frames = Vec::new();
    let mut ping = interval_at(Instant::now() + PING, PING);
    loop {
        let sent = tokio::select! {
            count = queue.recv_many(&mut frames, BATCH) => {
                if count == 0 {
                    break;
                }
                for frame in frames.drain(..) {
                    let message = match frame {
                        Frame::Text(text) => Message::Text(text),
                        Frame::Close(code, reason) => {
                            let _ = sink.send(Message::Close(Some(CloseFrame { code, reason: reason.into() }))).await;
                            return;
                        }
                    };
                    if sink.feed(message).await.is_err() {
                        return;
                    }
                }
                sink.flush().await
            }
            _ = ping.tick() => sink.send(Message::Ping(Bytes::new())).await,
        };
        if sent.is_err() {
            return;
        }
    }
    let _ = sink.close().await;
}

/// What the server knows about a connection.
struct Session {
    /// Also names the changes that this client makes.
    connection_id: String,
    app: Arc<App>,
    out: Outbox,
    topics: Client,
    signed_in: Option<SignedIn>,
}

struct SignedIn {
    /// The newest one: every command is checked with it.
    token: String,
    caller: Caller,
    /// Until the connection ends it hears what changes for the person.
    _page: OpenPage,
}

impl Session {
    fn new(app: Arc<App>, out: Outbox) -> Self {
        let contract_version = &app.catalog.contract_version;
        let connection_id = Uuid::new_v4().to_string();
        out.send(&ServerMessage::Hello { server_version: VERSION, contract_version, connection_id: &connection_id });
        Self { connection_id, topics: app.hub.connect(out.clone()), signed_in: None, app, out }
    }

    /// Answers the client until it leaves or has to.
    async fn read(&mut self, messages: &mut SplitStream<WebSocket>) {
        let mut commands = FuturesUnordered::new();
        loop {
            let message = tokio::select! {
                Some(()) = commands.next() => continue,
                message = timeout(IDLE, messages.next()), if commands.len() < MAX_COMMANDS => message,
            };
            let Ok(Some(Ok(message))) = message else { return };
            let message = match &message {
                Message::Text(text) => ClientMessage::parse(text),
                Message::Binary(bytes) => ClientMessage::parse(&String::from_utf8_lossy(bytes)),
                Message::Ping(_) | Message::Pong(_) => continue,
                Message::Close(_) => return,
            };
            match message {
                Ok(ClientMessage::Auth { token }) => {
                    if !self.sign_in(token).await {
                        return;
                    }
                }
                Ok(ClientMessage::Subscribe { id, channel }) => self.topics.subscribe(id, channel),
                Ok(ClientMessage::Unsubscribe { topic }) => self.topics.unsubscribe(&topic),
                Ok(ClientMessage::Resync { topic }) => self.topics.resync(&topic),
                Ok(ClientMessage::Ping { id }) => self.out.send(&ServerMessage::Pong { id: id.as_deref() }),
                Ok(ClientMessage::Command { id, name, input }) => {
                    let token = self.signed_in.as_ref().map(|person| person.token.clone());
                    let (app, out, client) = (Arc::clone(&self.app), self.out.clone(), self.connection_id.clone());
                    commands.push(answer(app, out, client, token, id, name, input));
                }
                Ok(ClientMessage::UiResult { command_id, ok, error, data }) => {
                    if let Some(person) = &self.signed_in {
                        let answer = UiAnswer { ok, error, data };
                        self.app.pages.answer(person.caller.user_id(), &command_id, answer);
                    }
                }
                Err(error) => self.refuse(&error, false),
            }
        }
    }

    /// `false`: the connection is over.
    async fn sign_in(&mut self, token: String) -> bool {
        let caller = self.app.authenticate(&token).await;
        match (&mut self.signed_in, caller) {
            (None, None) => {
                self.refuse(&invalid_token(), true);
                self.out.push(Frame::Close(INVALID_TOKEN, "invalid token"));
                return false;
            }
            (Some(_), None) => self.refuse(&invalid_token(), false),
            (Some(person), Some(caller)) if person.caller != caller => {
                let message = "signed in as another user: open a new connection";
                self.refuse(&ApiError::with(ErrorCode::Conflict, message), false);
            }
            (Some(person), Some(_)) => {
                person.token = token;
                self.out.send(&ServerMessage::Authenticated { user_id: person.caller.user_id() });
            }
            (None, Some(caller)) => {
                // First the page, then the message: from then on nothing passes it by.
                let page = self.app.pages.join(caller.user_id(), &self.connection_id, self.out.clone());
                self.out.send(&ServerMessage::Authenticated { user_id: caller.user_id() });
                self.signed_in = Some(SignedIn { token, caller, _page: page });
            }
        }
        true
    }

    fn refuse(&self, error: &ApiError, fatal: bool) {
        self.out.send(&ServerMessage::Error { id: None, topic: None, error, fatal });
    }
}

fn invalid_token() -> ApiError {
    ApiError::with(ErrorCode::Unauthorized, "invalid token")
}

/// Runs a command as the HTTP routes do. The token may have ended since the sign-in.
async fn answer(
    app: Arc<App>,
    out: Outbox,
    client: String,
    token: Option<String>,
    id: String,
    name: String,
    input: Map<String, Value>,
) {
    let result = match &token {
        None => Err(ApiError::with(ErrorCode::Unauthorized, "sign in with an auth message first")),
        Some(token) => match app.authenticate(token).await {
            None => Err(invalid_token()),
            Some(caller) => {
                let page = Page { client: Some(&client), expected_mode: None };
                commands::run(&app, &caller, page, &name, Value::Object(input)).await
            }
        },
    };
    let (result, error) = match &result {
        Ok(answered) => (Some(&*answered.body), None),
        Err(error) => (None, Some(error)),
    };
    out.send(&ServerMessage::CommandResult { id: &id, ok: error.is_none(), result, error });
}

//! The open terminal pages of every signed-in person: what they hear, and what they are asked.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::Value;
use serde_json::value::RawValue;
use tokio::sync::oneshot;
use tokio::time::timeout;
use uuid::Uuid;

use super::Outbox;
use super::outbox::{Frame, encode};
use crate::contract::{Action, ApiError, Domain, ErrorCode, ServerMessage, StateChanged, UiDone};

/// A page answers at once, or it is not there.
const PATIENCE: Duration = Duration::from_secs(5);

/// One change of the stored state.
#[derive(Debug)]
pub struct Change {
    pub domain: Domain,
    pub action: Action,
    pub id: String,
    pub data: Box<RawValue>,
}

/// What a page says to a `ui:command`.
#[derive(Debug)]
pub struct UiAnswer {
    pub ok: bool,
    pub error: Option<String>,
    pub data: Option<Value>,
}

#[derive(Default)]
pub struct Pages(Mutex<Open>);

#[derive(Default)]
struct Open {
    /// Connections by person.
    people: HashMap<String, Vec<Page>>,
    /// Counts the changes of all people: it only has to grow.
    rev: u64,
    /// Questions without an answer yet, by command id.
    asked: HashMap<String, Asked>,
}

struct Page {
    connection: String,
    out: Outbox,
}

struct Asked {
    user: String,
    answer: oneshot::Sender<UiAnswer>,
}

/// A page is open until this is dropped.
pub struct OpenPage {
    pages: Arc<Pages>,
    user: String,
    connection: String,
}

impl Drop for OpenPage {
    fn drop(&mut self) {
        let mut open = self.pages.open();
        let Some(pages) = open.people.get_mut(&self.user) else { return };
        pages.retain(|page| page.connection != self.connection);
        if pages.is_empty() {
            open.people.remove(&self.user);
        }
    }
}

/// A question is over with its answer, and also when nobody waits for one.
struct Question<'a> {
    pages: &'a Pages,
    id: String,
}

impl Drop for Question<'_> {
    fn drop(&mut self) {
        self.pages.open().asked.remove(&self.id);
    }
}

impl Pages {
    fn open(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn join(self: &Arc<Self>, user: &str, connection: &str, out: Outbox) -> OpenPage {
        let page = Page { connection: connection.to_owned(), out };
        self.open().people.entry(user.to_owned()).or_default().push(page);
        OpenPage { pages: Arc::clone(self), user: user.to_owned(), connection: connection.to_owned() }
    }

    /// Tells every page of the person. Call it in the order of the commits.
    pub fn publish(&self, user: &str, origin: Option<&str>, changes: &[Change]) {
        let mut open = self.open();
        for Change { domain, action, id, data } in changes {
            open.rev += 1;
            let event = StateChanged { domain: *domain, action: *action, id, data, origin, rev: open.rev };
            open.tell(user, &ServerMessage::StateChanged { event });
        }
    }

    /// Asks the pages of the person; the first one that answers decides.
    pub async fn ask(&self, user: &str, kind: &str, payload: &Value) -> Result<UiDone, ApiError> {
        let id = Uuid::new_v4().to_string();
        let (answer, answered) = oneshot::channel();
        // Made before the lock is taken: it takes the same one when it ends.
        let question = Question { pages: self, id: id.clone() };
        {
            let mut open = self.open();
            if !open.people.contains_key(user) {
                drop(open);
                return Err(ApiError::new(ErrorCode::NoUiClient));
            }
            open.asked.insert(id.clone(), Asked { user: user.to_owned(), answer });
            open.tell(user, &ServerMessage::UiCommand { command_id: &id, kind, payload });
        }
        let answer = timeout(PATIENCE, answered).await;
        drop(question);
        match answer {
            Ok(Ok(UiAnswer { ok: true, data, .. })) => Ok(UiDone { ok: true, command_id: id, data }),
            Ok(Ok(UiAnswer { error, .. })) => {
                let reason = error.filter(|text| !text.is_empty());
                let reason = reason.unwrap_or_else(|| "The terminal page refused the command.".to_owned());
                Err(ApiError::with(ErrorCode::BadRequest, reason))
            }
            Ok(Err(_)) | Err(_) => Err(ApiError::with(ErrorCode::Timeout, "The terminal page did not answer in time.")),
        }
    }

    /// Sends a command to the pages of the person. Nobody waits for an answer.
    pub fn tell(&self, user: &str, kind: &str, payload: &Value) {
        let id = Uuid::new_v4().to_string();
        self.open().tell(user, &ServerMessage::UiCommand { command_id: &id, kind, payload });
    }

    /// Takes the answer of a page. Only the person who was asked can give one.
    pub fn answer(&self, user: &str, command_id: &str, answer: UiAnswer) {
        let mut open = self.open();
        if open.asked.get(command_id).is_some_and(|asked| asked.user == user)
            && let Some(asked) = open.asked.remove(command_id)
        {
            let _ = asked.answer.send(answer);
        }
    }
}

impl Open {
    fn tell(&self, user: &str, message: &ServerMessage<'_>) {
        let Some(pages) = self.people.get(user) else { return };
        let Some(text) = encode(message) else { return };
        for page in pages {
            page.out.push(Frame::Text(text.clone()));
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use serde_json::value::to_raw_value;
    use tokio::sync::mpsc::Receiver;

    use super::*;

    fn read(frames: &mut Receiver<Frame>) -> Option<Value> {
        match frames.try_recv().ok()? {
            Frame::Text(text) => Some(serde_json::from_str(&text).unwrap()),
            Frame::Close(..) => None,
        }
    }

    fn change(id: &str) -> Change {
        let data = to_raw_value(&json!({ "id": id })).unwrap();
        Change { domain: Domain::Group, action: Action::Created, id: id.to_owned(), data }
    }

    #[tokio::test]
    async fn a_change_reaches_the_pages_of_its_person_only() {
        let pages = Arc::new(Pages::default());
        let (first, mut first_frames) = Outbox::new();
        let (second, mut second_frames) = Outbox::new();
        let (other, mut other_frames) = Outbox::new();
        let _first = pages.join("alice", "1", first);
        let second = pages.join("alice", "2", second);
        let _other = pages.join("bob", "3", other);

        pages.publish("alice", Some("1"), &[change("a"), change("b")]);
        let seen = read(&mut first_frames).unwrap();
        assert_eq!(
            seen,
            json!({ "op": "state:changed", "event": {
                "domain": "group", "action": "created", "id": "a", "data": { "id": "a" }, "origin": "1", "rev": 1,
            } })
        );
        assert_eq!(read(&mut first_frames).unwrap()["event"]["rev"], 2);
        assert_eq!(read(&mut second_frames), Some(seen));
        assert_eq!(read(&mut other_frames), None);

        drop(second);
        while read(&mut second_frames).is_some() {}
        pages.publish("alice", None, &[change("c")]);
        assert!(read(&mut first_frames).unwrap()["event"].get("origin").is_none());
        assert_eq!(read(&mut second_frames), None);
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_answer_of_the_person_decides() {
        let pages = Arc::new(Pages::default());
        let payload = json!({ "widgetId": "w" });
        let refused = pages.ask("alice", "collapse_widget", &payload).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::NoUiClient);

        let (out, mut frames) = Outbox::new();
        let _page = pages.join("alice", "1", out);
        let reply = |ok: bool, error: Option<&str>| UiAnswer { ok, error: error.map(str::to_owned), data: None };
        let mut page = async |answers: Vec<(&str, UiAnswer)>| {
            let Some(Frame::Text(text)) = frames.recv().await else { panic!("no command") };
            let command: Value = serde_json::from_str(&text).unwrap();
            assert_eq!((&command["op"], &command["type"]), (&json!("ui:command"), &json!("collapse_widget")));
            assert_eq!(command["payload"], payload);
            for (user, answer) in answers {
                pages.answer(user, command["command_id"].as_str().unwrap(), answer);
            }
        };

        let answers = vec![("bob", reply(false, None)), ("alice", reply(true, None)), ("alice", reply(false, None))];
        let (done, ()) = tokio::join!(pages.ask("alice", "collapse_widget", &payload), page(answers));
        assert!(done.unwrap().ok);

        let answers = vec![("alice", reply(false, Some("no such widget")))];
        let (done, ()) = tokio::join!(pages.ask("alice", "collapse_widget", &payload), page(answers));
        let error = done.unwrap_err();
        assert_eq!((error.code, error.message.as_ref()), (ErrorCode::BadRequest, "no such widget"));

        let (done, ()) = tokio::join!(pages.ask("alice", "collapse_widget", &payload), page(Vec::new()));
        assert_eq!(done.unwrap_err().code, ErrorCode::Timeout);
        assert!(pages.open().asked.is_empty());
    }
}

//! What the process of the modules does for the server: finds packages, installs and changes modules.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use reqwest::{Method, RequestBuilder};
use serde_json::{Value, json};

use super::Modules;

/// The package manager alone may take two minutes.
const CHANGE_TIMEOUT: Duration = Duration::from_secs(180);
const SEARCH_TIMEOUT: Duration = Duration::from_secs(30);

/// A status and a JSON body, as the HTTP route sends them.
#[derive(Debug)]
pub struct Answer {
    pub status: StatusCode,
    pub body: Value,
}

impl Answer {
    pub fn failed(status: u16, error: &str, details: &str) -> Self {
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        Self { status, body: json!({ "error": error, "details": details }) }
    }

    /// The reason of a failure inside the server stays in the log.
    pub fn internal() -> Self {
        Self { status: StatusCode::INTERNAL_SERVER_ERROR, body: json!({ "error": "Internal server error" }) }
    }

    pub fn no_process(reason: &str) -> Self {
        Self::failed(503, "modules are not available", reason)
    }
}

/// A change of one installed module.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Enable,
    Disable,
    Upgrade,
    Uninstall,
}

impl Change {
    fn name(self) -> &'static str {
        match self {
            Self::Enable => "enable",
            Self::Disable => "disable",
            Self::Upgrade => "upgrade",
            Self::Uninstall => "uninstall",
        }
    }

    fn unknown(self, id: &str) -> Answer {
        let status = if self == Self::Upgrade { 400 } else { 404 };
        Answer::failed(status, &format!("{} failed", self.name()), &format!("unknown module {id}"))
    }
}

impl Modules {
    /// Packages that match, as the package registry and the own catalog know them.
    pub async fn search(&self, query: &str) -> Answer {
        match self.lease().await {
            Ok(process) => {
                let request = process.request(Method::GET, "/api/modules/search").query(&[("q", query)]);
                ask(request.timeout(SEARCH_TIMEOUT)).await
            }
            Err(reason) => Answer::no_process(&reason.to_string()),
        }
    }

    pub async fn install(self: &Arc<Self>, package: Value) -> Answer {
        self.finish(Method::POST, "/api/modules/install".to_owned(), Some(package)).await
    }

    pub async fn change(self: &Arc<Self>, change: Change, id: &str) -> Answer {
        // Known ids are plain words, so the path needs no escapes.
        if self.find(id).await.is_none() {
            return change.unknown(id);
        }
        match change {
            Change::Uninstall => self.finish(Method::DELETE, format!("/api/modules/{id}"), None).await,
            _ => self.finish(Method::POST, format!("/api/modules/{id}/{}", change.name()), None).await,
        }
    }

    /// Runs to its end even when the caller has gone: a change without its restart would leave the old code running.
    async fn finish(self: &Arc<Self>, method: Method, path: String, body: Option<Value>) -> Answer {
        let modules = Arc::clone(self);
        let run = tokio::spawn(async move { modules.make(method, &path, body).await });
        run.await.unwrap_or_else(|_| Answer::internal())
    }

    async fn make(&self, method: Method, path: &str, body: Option<Value>) -> Answer {
        let _one_at_a_time = self.changing.lock().await;
        let mut answer = {
            let process = match self.lease().await {
                Ok(process) => process,
                Err(reason) => return Answer::no_process(&reason.to_string()),
            };
            let request = process.own_request(method, path).timeout(CHANGE_TIMEOUT);
            let answer = ask(body.iter().fold(request, RequestBuilder::json)).await;
            self.told.refresh(&process).await;
            answer
        };
        if wants_restart(&answer.body) && self.restart().await {
            self.after_restart(&mut answer.body);
        }
        answer
    }

    /// A process cannot forget the code that it has run, so other code needs another process.
    async fn restart(&self) -> bool {
        match self.host.restart().await {
            Ok(process) => {
                self.meet(&process).await;
                true
            }
            Err(reason) => {
                tracing::warn!("the process of the modules did not start again: {reason}");
                false
            }
        }
    }

    fn after_restart(&self, body: &mut Value) {
        if let Some(pending) = body.get_mut("pendingRestart") {
            *pending = Value::Bool(false);
        }
        if let Some(shown) = body.get_mut("module")
            && let Some(module) = self.known().iter().find(|module| shown["id"] == module.id.as_str())
        {
            *shown = Value::Object(module.shown.clone());
        }
    }
}

fn wants_restart(body: &Value) -> bool {
    [body.get("pendingRestart"), body.pointer("/module/pendingRestart")].contains(&Some(&Value::Bool(true)))
}

async fn ask(request: RequestBuilder) -> Answer {
    let lost = |error: reqwest::Error| {
        tracing::warn!("the process of the modules did not answer: {}", error.without_url());
        Answer::failed(502, "modules are not available", "the process that runs them did not answer")
    };
    let response = match request.send().await {
        Ok(response) => response,
        Err(error) => return lost(error),
    };
    let status = response.status();
    match response.json().await {
        Ok(body) if status == StatusCode::INTERNAL_SERVER_ERROR => {
            tracing::error!(target: "modules", "{body}");
            Answer::internal()
        }
        Ok(body) => Answer { status, body },
        Err(error) => lost(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_shapes_of_an_answer_ask_for_a_restart() {
        assert!(wants_restart(&json!({ "id": "a", "pendingRestart": true })));
        assert!(wants_restart(&json!({ "module": { "id": "a", "pendingRestart": true } })));
        assert!(!wants_restart(&json!({ "id": "a", "pendingRestart": false })));
        assert!(!wants_restart(&json!({ "module": { "id": "a" } })));
        assert!(!wants_restart(&json!({ "error": "upgrade failed" })));
    }
}

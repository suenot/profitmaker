use std::ffi::OsString;
use std::fmt;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use axum::http::{HeaderValue, Method};
use reqwest::RequestBuilder;
use serde::Deserialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, watch};
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use super::Environment;
use crate::contract::ProviderCapabilities;

/// Installed modules start before the first request is answered.
const STARTING: Duration = Duration::from_secs(60);
/// The helper gives its modules 4 seconds to close.
const STOPPING: Duration = Duration::from_secs(5);
const STATE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_LINE: usize = 4096;

const NOTICE_MARK: &str = "@profitmaker-host ";
const TOKEN_HEADER: &str = "x-pm-host-token";
const OPERATOR_HEADER: &str = "x-pm-host-operator";

/// What a helper is for. Each role runs in a process of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// Third-party modules.
    Modules,
    /// Exchanges through ccxt.
    Exchanges,
}

impl Role {
    /// Names the role to `host.ts`.
    pub fn argument(self) -> &'static str {
        match self {
            Self::Modules => "modules",
            Self::Exchanges => "exchanges",
        }
    }

    fn log(self, line: &str) {
        match self {
            Self::Modules => tracing::info!(target: "modules", "{line}"),
            Self::Exchanges => tracing::info!(target: "exchanges", "{line}"),
        }
    }
}

impl fmt::Display for Role {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Modules => "the module host",
            Self::Exchanges => "the exchange host",
        })
    }
}

/// What to run.
#[derive(Clone, Debug)]
pub struct Program {
    pub role: Role,
    pub path: OsString,
    pub args: Vec<OsString>,
    pub environment: Environment,
}

/// What the helper tells about itself.
#[derive(Debug, Default, Deserialize)]
pub struct State {
    #[serde(default)]
    pub modules: Vec<Value>,
    /// What modules have registered: a [`ProviderDescription`] each.
    #[serde(default)]
    pub providers: Vec<Value>,
    /// Work of modules that goes on without a request.
    #[serde(default)]
    pub jobs: u64,
}

/// A provider of market data in a helper.
#[derive(Clone, Debug, Deserialize)]
pub struct ProviderDescription {
    pub id: String,
    pub display_name: String,
    /// The module that has registered it.
    pub module_id: Option<String>,
    pub priority: u32,
    pub capabilities: ProviderCapabilities,
}

/// A running helper.
pub struct Process {
    /// Another start, another number.
    pub id: u64,
    pub started: Instant,
    address: String,
    token: HeaderValue,
    http: reqwest::Client,
    usage: Mutex<Usage>,
    stop: watch::Sender<bool>,
    changes: watch::Receiver<()>,
    /// When it ended.
    ended: watch::Receiver<Option<Instant>>,
}

struct Usage {
    leases: usize,
    last: Instant,
}

impl Process {
    pub async fn start(program: &Program) -> Result<Self, String> {
        static STARTS: AtomicU64 = AtomicU64::new(1);
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| error.to_string())?;
        // Other programs of this machine reach the address too. They do not know the token.
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let mut child = Command::new(&program.path)
            .args(&program.args)
            .env_clear()
            .envs(program.environment.iter())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("cannot run {}: {error}", program.path.display()))?;
        let (Some(mut stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err("its pipes are missing".to_owned());
        };
        let (ready, port) = oneshot::channel();
        let (changed, changes) = watch::channel(());
        tokio::spawn(log_output(program.role, stdout, Some(Notices { ready: Some(ready), changed })));
        tokio::spawn(log_output(program.role, stderr, None));
        // A failure here means that it has ended, which shows below.
        let _ = stdin.write_all(format!("{token}\n").as_bytes()).await;
        let (stop, asked) = watch::channel(false);
        let (end, mut ended) = watch::channel(None);
        tokio::spawn(keep(program.role, child, stdin, asked, end));
        // An early return drops `stop`, and that stops the process as well.
        let port = tokio::select! {
            Ok(port) = port => port,
            _ = ended.wait_for(Option::is_some) => return Err("it ended while it was starting".to_owned()),
            () = sleep(STARTING) => return Err(format!("it was not ready after {} s", STARTING.as_secs())),
        };
        let now = Instant::now();
        Ok(Self {
            id: STARTS.fetch_add(1, Ordering::Relaxed),
            started: now,
            address: format!("http://127.0.0.1:{port}"),
            token: HeaderValue::from_str(&token).map_err(|error| error.to_string())?,
            http,
            usage: Mutex::new(Usage { leases: 0, last: now }),
            stop,
            changes,
            ended,
        })
    }

    /// A request that the server makes itself. Only these may change the modules: what a caller sends is passed on
    /// through [`Self::request`], whatever its path turns into on the way.
    pub fn own_request(&self, method: Method, path: &str) -> RequestBuilder {
        self.request(method, path).header(OPERATOR_HEADER, "1")
    }

    pub fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http.request(method, format!("{}{path}", self.address)).header(TOKEN_HEADER, self.token.clone())
    }

    pub async fn state(&self) -> Result<State, reqwest::Error> {
        self.own_request(Method::GET, "/host/state")
            .timeout(STATE_TIMEOUT)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await
    }

    /// Marks each time when the state is another one since the start. Ends with the process.
    pub fn changes(&self) -> watch::Receiver<()> {
        self.changes.clone()
    }

    pub fn ended_at(&self) -> Option<Instant> {
        *self.ended.borrow()
    }

    pub async fn ended(&self) {
        // The other end is gone only after the process.
        let _ = self.ended.clone().wait_for(Option::is_some).await;
    }

    /// Lets the modules close; resolves when the process is gone.
    pub async fn stop(&self) {
        self.stop.send_replace(true);
        self.ended().await;
    }

    /// How long nobody has used it. `None`: somebody does now.
    pub fn unused_for(&self) -> Option<Duration> {
        let usage = self.usage();
        (usage.leases == 0).then(|| usage.last.elapsed())
    }

    fn usage(&self) -> MutexGuard<'_, Usage> {
        self.usage.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The helper does not stop for want of work while somebody holds one of these.
pub struct Lease(Arc<Process>);

impl Lease {
    pub fn new(process: Arc<Process>) -> Self {
        process.usage().leases += 1;
        Self(process)
    }

    /// To look at the process now and then without keeping it.
    pub fn downgrade(&self) -> Weak<Process> {
        Arc::downgrade(&self.0)
    }
}

impl std::ops::Deref for Lease {
    type Target = Process;

    fn deref(&self) -> &Process {
        &self.0
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut usage = self.0.usage();
        usage.leases -= 1;
        usage.last = Instant::now();
    }
}

/// Holds the process until it ends. The end of its stdin asks it to stop.
async fn keep(
    role: Role,
    mut child: Child,
    stdin: ChildStdin,
    mut stop: watch::Receiver<bool>,
    end: watch::Sender<Option<Instant>>,
) {
    let ended = tokio::select! {
        ended = child.wait() => Some(ended),
        _ = stop.wait_for(|stop| *stop) => None,
    };
    if let Some(ended) = ended {
        let how = ended.map_or_else(|error| error.to_string(), |status| status.to_string());
        tracing::warn!("{role} ended by itself: {how}");
    } else {
        drop(stdin);
        if timeout(STOPPING, child.wait()).await.is_err() {
            tracing::warn!("{role} did not stop in {} s, so it was killed", STOPPING.as_secs());
            let _ = child.kill().await;
        }
    }
    end.send_replace(Some(Instant::now()));
}

/// Who waits for what the helper says to this server between the lines of its log.
struct Notices {
    ready: Option<oneshot::Sender<u16>>,
    changed: watch::Sender<()>,
}

impl Notices {
    fn take(&mut self, notice: &Notice) {
        match notice {
            Notice::Ready { port } => {
                if let Some(ready) = self.ready.take() {
                    // Nobody listens any more when the start took too long.
                    let _ = ready.send(*port);
                }
            }
            Notice::Changed { changed: _ } => {
                self.changed.send_replace(());
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
enum Notice {
    /// It listens there.
    Ready { port: u16 },
    /// Its state is another one now.
    Changed { changed: bool },
}

/// Passes the output on to the log, without the notices.
async fn log_output(role: Role, output: impl AsyncRead + Unpin, mut notices: Option<Notices>) {
    each_line(output, |line| {
        if let Some(notices) = &mut notices
            && let Some(notice) = notice_in(line)
        {
            notices.take(&notice);
        } else if !line.is_empty() {
            role.log(line);
        }
    })
    .await;
}

fn notice_in(line: &str) -> Option<Notice> {
    serde_json::from_str(line.strip_prefix(NOTICE_MARK)?).ok()
}

/// Lines of any length do no harm: only the start of a long one is kept.
async fn each_line(output: impl AsyncRead + Unpin, mut see: impl FnMut(&str)) {
    let mut output = BufReader::new(output);
    let mut line = Vec::new();
    loop {
        let (used, complete) = match output.fill_buf().await {
            Ok([]) | Err(_) => break,
            Ok(chunk) => {
                let end = chunk.iter().position(|byte| *byte == b'\n');
                let part = &chunk[..end.unwrap_or(chunk.len())];
                line.extend_from_slice(&part[..part.len().min(MAX_LINE - line.len())]);
                (end.map_or(chunk.len(), |at| at + 1), end.is_some())
            }
        };
        output.consume(used);
        if complete {
            see(String::from_utf8_lossy(&line).trim_end());
            line.clear();
        }
    }
    if !line.is_empty() {
        see(String::from_utf8_lossy(&line).trim_end());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn output_becomes_lines_of_bounded_length() {
        let long = "x".repeat(MAX_LINE + 10);
        let mut lines = Vec::new();
        each_line(format!("one\r\n\n{long}\nlast").as_bytes(), |line| lines.push(line.to_owned())).await;
        assert_eq!(lines, ["one", "", &long[..MAX_LINE], "last"]);
    }

    #[test]
    fn only_a_marked_line_is_a_notice() {
        assert_eq!(notice_in("@profitmaker-host {\"port\":4123}"), Some(Notice::Ready { port: 4123 }));
        assert_eq!(notice_in("@profitmaker-host {\"changed\":true}"), Some(Notice::Changed { changed: true }));
        assert_eq!(notice_in("{\"port\":4123}"), None);
        assert_eq!(notice_in("@profitmaker-host soon"), None);
    }

    #[tokio::test]
    async fn a_change_is_marked_for_those_who_wait() {
        let (ready, port) = oneshot::channel();
        let (changed, mut changes) = watch::channel(());
        let output = "@profitmaker-host {\"port\":4123}\nloaded\n@profitmaker-host {\"changed\":true}\n";
        log_output(Role::Modules, output.as_bytes(), Some(Notices { ready: Some(ready), changed })).await;
        assert_eq!(port.await, Ok(4123));
        assert!(changes.changed().await.is_ok(), "the change came before the end");
        assert!(changes.changed().await.is_err(), "nothing more comes");
    }
}

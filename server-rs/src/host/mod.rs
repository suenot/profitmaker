//! The helper process in Bun, for what only runs in JavaScript. It starts when somebody needs it and
//! stops when nobody does.
//!
//! The first line of its stdin is a token that every request must carry. The end of its stdin asks it
//! to stop, so it does not outlive the server, however that ends.

mod environment;
mod process;
mod settings;

use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio::time::sleep;

pub use environment::Environment;
pub use process::{Lease, Process, Program, ProviderDescription, Role};
pub use settings::HostSettings;

/// A process that ran this long was well: its end starts a new count.
const STEADY: Duration = Duration::from_secs(60);
const LONGEST_PAUSE: Duration = Duration::from_secs(60);

/// Why there is no helper to ask, in words for the caller.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unavailable(String);

impl fmt::Display for Unavailable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

pub struct Host {
    shared: Arc<Shared>,
}

struct Shared {
    program: Program,
    /// How long the helper stays without anybody using it.
    idle: Duration,
    /// Held while the helper starts or stops: two of them never run at once.
    slot: Arc<Mutex<Slot>>,
}

#[derive(Default)]
struct Slot {
    running: Option<Arc<Process>>,
    failures: Failures,
    closed: bool,
}

/// Starts that failed and processes that ended by themselves, in a row.
#[derive(Default)]
struct Failures {
    count: u32,
    retry_at: Option<Instant>,
}

impl Failures {
    /// The first one may be chance, so the next request tries again at once.
    fn add(&mut self, at: Instant) {
        let pause = match self.count {
            0 => Duration::ZERO,
            n => Duration::from_secs(1 << (n - 1).min(6)).min(LONGEST_PAUSE),
        };
        self.count += 1;
        self.retry_at = Some(at + pause);
    }

    fn pause(&self, now: Instant) -> Option<Duration> {
        self.retry_at.map(|at| at.saturating_duration_since(now)).filter(|pause| !pause.is_zero())
    }
}

impl Host {
    pub fn new(program: Program, idle: Duration) -> Self {
        Self { shared: Arc::new(Shared { program, idle, slot: Arc::default() }) }
    }

    /// The running helper, or a new one.
    pub async fn lease(&self) -> Result<Lease, Unavailable> {
        let slot = Arc::clone(&self.shared.slot).lock_owned().await;
        if let Some(process) = slot.running.as_ref().filter(|process| process.ended_at().is_none()) {
            return Ok(Lease::new(Arc::clone(process)));
        }
        // A caller who leaves does not end a start that others wait for.
        let start = Arc::clone(&self.shared).start(slot);
        tokio::spawn(start).await.unwrap_or_else(|error| Err(Unavailable(error.to_string())))
    }

    /// The helper, only when it runs already. This does not count as use.
    pub fn peek(&self) -> Option<Arc<Process>> {
        let slot = self.shared.slot.try_lock().ok()?;
        slot.running.clone().filter(|process| process.ended_at().is_none())
    }

    /// A new process in place of the old one: code that is loaded stays loaded.
    pub async fn restart(&self) -> Result<Lease, Unavailable> {
        let mut slot = Arc::clone(&self.shared.slot).lock_owned().await;
        slot.stop().await;
        Arc::clone(&self.shared).start(slot).await
    }

    /// Stops the helper for good.
    pub async fn close(&self) {
        let mut slot = self.shared.slot.lock().await;
        slot.closed = true;
        slot.stop().await;
    }
}

impl Slot {
    async fn stop(&mut self) {
        if let Some(process) = self.running.take() {
            process.stop().await;
        }
        self.failures = Failures::default();
    }
}

impl Shared {
    async fn start(self: Arc<Self>, mut slot: OwnedMutexGuard<Slot>) -> Result<Lease, Unavailable> {
        if slot.closed {
            return Err(Unavailable("the server is stopping".to_owned()));
        }
        if let Some(process) = slot.running.take() {
            let ended = process.ended_at().unwrap_or_else(Instant::now);
            if ended - process.started >= STEADY {
                slot.failures = Failures::default();
            }
            slot.failures.add(ended);
        }
        if let Some(pause) = slot.failures.pause(Instant::now()) {
            let reason = format!(
                "{} failed {} times in a row; it may start again in {} s",
                self.program.role,
                slot.failures.count,
                pause.as_secs() + 1
            );
            return Err(Unavailable(reason));
        }
        let asked = Instant::now();
        match Process::start(&self.program).await {
            Ok(process) => {
                tracing::info!("{} started in {} ms", self.program.role, asked.elapsed().as_millis());
                let process = Arc::new(process);
                slot.running = Some(Arc::clone(&process));
                let lease = Lease::new(Arc::clone(&process));
                tokio::spawn(Arc::clone(&self).stop_when_unused(process));
                Ok(lease)
            }
            Err(reason) => {
                let reason = format!("{} did not start: {reason}", self.program.role);
                tracing::error!("{reason}");
                slot.failures.add(Instant::now());
                Err(Unavailable(reason))
            }
        }
    }

    async fn stop_when_unused(self: Arc<Self>, process: Arc<Process>) {
        let is_unused = || process.unused_for().is_some_and(|time| time >= self.idle);
        loop {
            let rest = self.idle.saturating_sub(process.unused_for().unwrap_or_default());
            // Not a question of time: there was a job or somebody using it. Look again later.
            let rest = if rest.is_zero() { self.idle } else { rest };
            tokio::select! {
                () = sleep(rest) => {}
                () = process.ended() => return,
            }
            if !is_unused() || process.state().await.is_ok_and(|state| state.jobs > 0) {
                continue;
            }
            let mut slot = self.slot.lock().await;
            if !slot.running.as_ref().is_some_and(|running| running.id == process.id) {
                return;
            }
            if is_unused() {
                slot.stop().await;
                tracing::info!("{} stopped: nobody needs it", self.program.role);
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A shell stands in for Bun. It answers no requests.
    fn host(script: &str, idle: Duration) -> Host {
        let mut environment = Environment::default();
        environment.set("PATH", std::env::var("PATH").unwrap());
        let program =
            Program { role: Role::Modules, path: "sh".into(), args: vec!["-c".into(), script.into()], environment };
        Host::new(program, idle)
    }

    const READY: &str = "read token; echo '@profitmaker-host {\"port\":9}';";
    const LONG: Duration = Duration::from_secs(600);

    #[tokio::test]
    async fn callers_share_one_process_until_it_ends() {
        let host = host(&format!("{READY} read end"), LONG);
        assert!(host.peek().is_none());
        let (a, b) = tokio::join!(host.lease(), host.lease());
        let first = a.unwrap().id;
        assert_eq!(b.unwrap().id, first);
        assert_eq!(host.peek().unwrap().id, first);
        assert_ne!(host.restart().await.unwrap().id, first);
        host.close().await;
        assert!(host.peek().is_none());
        assert_eq!(host.lease().await.err().unwrap().to_string(), "the server is stopping");
    }

    #[tokio::test]
    async fn an_unused_process_stops_and_a_used_one_stays() {
        let host = host(&format!("{READY} read end"), Duration::from_millis(50));
        let lease = host.lease().await.unwrap();
        sleep(Duration::from_millis(200)).await;
        assert!(lease.ended_at().is_none());
        let process = host.peek().unwrap();
        drop(lease);
        tokio::time::timeout(Duration::from_secs(5), process.ended()).await.unwrap();
        assert!(host.peek().is_none());
        assert_ne!(host.lease().await.unwrap().id, process.id);
    }

    #[tokio::test]
    async fn a_process_that_keeps_failing_starts_less_and_less_often() {
        let host = host("exit 3", LONG);
        for _ in 0..2 {
            let reason = host.lease().await.err().unwrap().to_string();
            assert_eq!(reason, "the module host did not start: it ended while it was starting");
        }
        let reason = host.lease().await.err().unwrap().to_string();
        assert_eq!(reason, "the module host failed 2 times in a row; it may start again in 1 s");
    }

    #[test]
    fn the_pause_after_a_failure_grows_up_to_a_minute() {
        let now = Instant::now();
        let mut failures = Failures::default();
        let pauses: Vec<u64> = (0..9)
            .map(|_| {
                failures.add(now);
                failures.pause(now).unwrap_or_default().as_secs()
            })
            .collect();
        assert_eq!(pauses, [0, 1, 2, 4, 8, 16, 32, 60, 60]);
    }
}

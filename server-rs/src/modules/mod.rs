//! Modules: packages that add widgets to the page and routes to the server.
//!
//! They are JavaScript, so a separate Bun process runs them (`host`). It is also the only one that installs and
//! changes them. This side answers what a page needs to load from the disk, so a page alone starts no process. It
//! also remembers which providers of market data they have registered, so that a list of those starts none either.

mod change;
mod installed;
mod settings;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::Value;
use tokio::time::timeout;

use crate::hash::same_secret;
use crate::host::{Host, Lease, Process, ProviderDescription, Unavailable};

pub use change::{Answer, Change};
pub use installed::{Module, PageFile};
pub use settings::ModuleSettings;

/// The version of what the terminal gives to a module.
pub const TERMINAL_API: &str = env!("PROFITMAKER_TERMINAL_API");

/// How long the start of the server waits for the providers of its modules.
const FIRST_PROVIDERS: Duration = Duration::from_secs(10);

type Listed = Arc<[Arc<Module>]>;
type Providers = Arc<[Arc<ProviderDescription>]>;

pub struct Modules {
    settings: ModuleSettings,
    host: Host,
    told: Arc<Told>,
    /// One change at a time.
    changing: tokio::sync::Mutex<()>,
}

/// What the process has told, also after it stopped.
struct Told {
    known: Mutex<Known>,
    /// Numbers the questions to the process: the answer to an earlier one must not replace a later one.
    asked: AtomicU64,
    /// The latest process whose changes are followed.
    followed: AtomicU64,
}

struct Known {
    modules: Listed,
    providers: Providers,
    /// The process that told it. `None`: read from the disk.
    told_by: Option<u64>,
    asked: u64,
}

impl Modules {
    pub fn new(settings: ModuleSettings) -> Self {
        let modules = installed::recorded(&settings.dir).into_iter().map(Arc::new).collect();
        Self {
            host: Host::new(settings.program.clone(), settings.idle),
            told: Arc::new(Told {
                known: Mutex::new(Known { modules, providers: Arc::default(), told_by: None, asked: 0 }),
                asked: AtomicU64::new(0),
                followed: AtomicU64::new(0),
            }),
            changing: tokio::sync::Mutex::new(()),
            settings,
        }
    }

    /// Starts the modules that work without being asked. The process stops again when none does. Returns when the
    /// providers of the modules are known, so that the first answer of the server has them.
    pub async fn start(self: &Arc<Self>) {
        let (known, dev) = (self.known(), self.settings.has_dev_modules);
        if !dev && !known.iter().any(|module| module.has_routes()) {
            return;
        }
        let modules = Arc::clone(self);
        let started = tokio::spawn(async move {
            // A failure is in the log already, and the next request tries again.
            let _ = modules.lease().await;
        });
        let brings_providers = dev || known.iter().any(|module| module.may_register_providers());
        if brings_providers && timeout(FIRST_PROVIDERS, started).await.is_err() {
            let waited = FIRST_PROVIDERS.as_secs();
            tracing::warn!("the providers of the modules are not known after {waited} s: they come later");
        }
    }

    /// Lets the modules save what they hold and ends their process. Nothing starts it again.
    pub async fn close(&self) {
        self.host.close().await;
    }

    /// Every module, by id.
    pub async fn list(&self) -> Listed {
        match self.host.peek() {
            // A module may have failed since the last time.
            Some(process) => self.told.refresh(&process).await,
            None => self.learn_dev_modules().await,
        }
        self.known()
    }

    pub async fn find(&self, id: &str) -> Option<Arc<Module>> {
        let known = |modules: Listed| modules.iter().find(|module| module.id == id).cloned();
        if let Some(module) = known(self.known()) {
            return Some(module);
        }
        self.learn_dev_modules().await;
        known(self.known())
    }

    /// The running process, started if need be.
    pub async fn lease(&self) -> Result<Lease, Unavailable> {
        let lease = self.host.lease().await?;
        if self.told.known().told_by != Some(lease.id) {
            self.meet(&lease).await;
        }
        Ok(lease)
    }

    /// The providers that the modules have registered, as far as this side knows without a question.
    pub fn providers(&self) -> Providers {
        Arc::clone(&self.told.known().providers)
    }

    /// Learns what a new process has to tell, now and whenever it changes.
    async fn meet(&self, process: &Lease) {
        if self.told.followed.fetch_max(process.id, Ordering::Relaxed) < process.id {
            // Neither holds the other: a process may stop while its changes are followed.
            let (told, mut changes, process) = (Arc::clone(&self.told), process.changes(), process.downgrade());
            tokio::spawn(async move {
                while changes.changed().await.is_ok()
                    && let Some(process) = process.upgrade()
                {
                    told.refresh(&process).await;
                }
            });
        }
        self.told.refresh(process).await;
    }

    /// Why this caller may not change the modules, or `None`.
    pub fn refusal(&self, has_role: bool, given: Option<&str>) -> Option<Answer> {
        if has_role {
            return None;
        }
        let Some(expected) = &self.settings.admin_token else {
            let needs = format!(
                "module management requires an admin/superuser role for service {} or a configured MODULES_ADMIN_TOKEN",
                self.settings.admin_service
            );
            return Some(Answer::failed(503, "module management disabled", &needs));
        };
        if given.is_some_and(|given| same_secret(expected.expose(), given)) {
            return None;
        }
        Some(Answer::failed(
            403,
            "operator credential required",
            "module install/upgrade/uninstall requires a valid x-modules-admin-token header or an admin role",
        ))
    }

    /// No file names these modules, so the process has to tell them once.
    async fn learn_dev_modules(&self) {
        if self.settings.has_dev_modules && self.told.known().told_by.is_none() {
            let _ = self.lease().await;
        }
    }

    fn known(&self) -> Listed {
        Arc::clone(&self.told.known().modules)
    }
}

impl Told {
    async fn refresh(&self, process: &Process) {
        let asked = self.asked.fetch_add(1, Ordering::Relaxed) + 1;
        let state = match process.state().await {
            Ok(state) => state,
            Err(error) => {
                tracing::warn!("the process of the modules does not tell its state: {}", error.without_url());
                return;
            }
        };
        let modules = state.modules.into_iter().filter_map(Module::told).map(Arc::new).collect();
        let providers = state.providers.into_iter().filter_map(described).map(Arc::new).collect();
        let mut known = self.known();
        if asked > known.asked {
            *known = Known { modules, providers, told_by: Some(process.id), asked };
        }
    }

    fn known(&self) -> MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One provider that makes no sense here must not hide the others.
fn described(provider: Value) -> Option<ProviderDescription> {
    let id = provider["id"].to_string();
    serde_json::from_value(provider)
        .inspect_err(|error| tracing::warn!("the provider {id} of a module is left out: {error}"))
        .ok()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::host::HostSettings;

    fn modules(vars: &[(&str, &str)]) -> Modules {
        let vars: HashMap<_, _> = vars.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        Modules::new(ModuleSettings::read(&vars, &HostSettings::read(&vars).unwrap()).unwrap())
    }

    #[test]
    fn a_role_or_the_token_opens_the_changes() {
        let modules = modules(&[("MODULES_ADMIN_TOKEN", "open")]);
        assert!(modules.refusal(true, None).is_none());
        assert!(modules.refusal(false, Some("open")).is_none());
        assert_eq!(modules.refusal(false, Some("other")).unwrap().status, 403);
        assert_eq!(modules.refusal(false, None).unwrap().status, 403);
    }

    #[test]
    fn without_a_token_only_a_role_opens_them() {
        let modules = modules(&[("MODULES_ADMIN_SERVICE", "desk")]);
        assert!(modules.refusal(true, None).is_none());
        let refused = modules.refusal(false, Some("")).unwrap();
        assert_eq!(refused.status, 503);
        assert!(refused.body["details"].as_str().unwrap().contains("for service desk or"));
    }
}

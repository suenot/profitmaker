//! Modules: packages that add widgets to the page and routes to the server.
//!
//! They are JavaScript, so a separate Bun process runs them (`host`). It is also the only one that installs and
//! changes them. This side answers what a page needs to load from the disk, so a page alone starts no process.

mod change;
mod installed;
mod settings;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::hash::same_secret;
use crate::host::{Host, Lease, Process, Unavailable};

pub use change::{Answer, Change};
pub use installed::{Module, PageFile};
pub use settings::ModuleSettings;

/// The version of what the terminal gives to a module.
pub const TERMINAL_API: &str = env!("PROFITMAKER_TERMINAL_API");

type Listed = Arc<[Arc<Module>]>;

pub struct Modules {
    settings: ModuleSettings,
    host: Host,
    known: Mutex<Known>,
    /// Numbers the questions to the process: the answer to an earlier one must not replace a later one.
    asked: AtomicU64,
    /// One change at a time.
    changing: tokio::sync::Mutex<()>,
}

struct Known {
    modules: Listed,
    /// The process that told it. `None`: read from the disk.
    told_by: Option<u64>,
    asked: u64,
}

impl Modules {
    pub fn new(settings: ModuleSettings) -> Self {
        let modules = installed::recorded(&settings.dir).into_iter().map(Arc::new).collect();
        Self {
            host: Host::new(settings.program.clone(), settings.idle),
            known: Mutex::new(Known { modules, told_by: None, asked: 0 }),
            asked: AtomicU64::new(0),
            changing: tokio::sync::Mutex::new(()),
            settings,
        }
    }

    /// Starts the modules that work without being asked. The process stops again when none does.
    pub fn start(self: &Arc<Self>) {
        if self.settings.has_dev_modules || self.known().iter().any(|module| module.has_routes()) {
            let modules = Arc::clone(self);
            tokio::spawn(async move {
                // A failure is in the log already, and the next request tries again.
                let _ = modules.lease().await;
            });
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
            Some(process) => self.refresh(&process).await,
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
        if self.told_by() != Some(lease.id) {
            self.refresh(&lease).await;
        }
        Ok(lease)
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
        if self.settings.has_dev_modules && self.told_by().is_none() {
            let _ = self.lease().await;
        }
    }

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
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        if asked > known.asked {
            *known = Known { modules, told_by: Some(process.id), asked };
        }
    }

    fn known(&self) -> Listed {
        Arc::clone(&self.known.lock().unwrap_or_else(PoisonError::into_inner).modules)
    }

    fn told_by(&self) -> Option<u64> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner).told_by
    }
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

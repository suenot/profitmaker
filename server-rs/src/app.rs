//! What every request shares, and who may ask.

use std::collections::HashMap;
use std::mem::discriminant;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use tokio::sync::{OnceCell, watch};

use crate::commands::{Access, Catalog};
use crate::conditional::{self, Conditional};
use crate::config::{Config, Mode};
use crate::contract::{ContractInfo, Features, Limits, RuntimeInfo};
use crate::db::{Db, sessions, users};
use crate::hash::same_secret;
use crate::keys::{Keys, Owner, SsoSignIn};
use crate::market::{MarketProvider, Registry};
use crate::modules::Modules;
use crate::proposals::Proposals;
use crate::providers::{DemoProvider, HostedProvider, TradersdkProvider, ccxt};
use crate::secret::Secret;
use crate::sign_in::{Attempts, Passwords};
use crate::sso::{Claims, Sso};
use crate::stream::{Hub, Pages};
use crate::time::now_us;

/// The release of the whole product, not of this package.
pub const VERSION: &str = env!("PROFITMAKER_VERSION");

/// Who sent a request.
#[derive(Clone, Debug)]
pub enum Caller {
    /// The access token of the server. It acts as an account of its own, given by its local id.
    ApiToken(String),
    /// A signed-in person.
    User(Owner),
}

/// The same person stays the same when their token is renewed.
impl PartialEq for Caller {
    fn eq(&self, other: &Self) -> bool {
        discriminant(self) == discriminant(other) && self.user_id() == other.user_id()
    }
}

impl Caller {
    /// Only a person trades.
    pub fn may(&self, access: Access) -> bool {
        access != Access::Trade || matches!(self, Self::User(_))
    }

    /// The id that clients see.
    pub fn user_id(&self) -> &str {
        let (Self::ApiToken(id) | Self::User(Owner { id, .. })) = self;
        id
    }

    /// Whose exchange accounts the caller uses. The access token of the server has none.
    pub fn owner(&self) -> Option<&Owner> {
        match self {
            Self::ApiToken(_) => None,
            Self::User(owner) => Some(owner),
        }
    }

    /// Whether a role of the person covers the modules of this server.
    pub fn manages_modules(&self) -> bool {
        self.owner().and_then(|owner| owner.sso.as_ref()).is_some_and(|sign_in| sign_in.manages_modules)
    }
}

pub struct App {
    pub config: Config,
    pub catalog: Catalog,
    pub registry: Arc<Registry>,
    pub hub: Arc<Hub>,
    pub db: Db,
    pub keys: Keys,
    pub pages: Arc<Pages>,
    pub attempts: Attempts,
    pub passwords: Passwords,
    pub proposals: Proposals,
    pub conditional: Conditional,
    pub modules: Arc<Modules>,
    pub started: Instant,
    sso: Sso,
    /// Local ids of the people who signed in, by their SSO id.
    people: Mutex<HashMap<String, String>>,
    /// The local id of the account behind the access token.
    bootstrap: OnceCell<String>,
    /// Tells the open connections to close.
    stopping: watch::Sender<bool>,
}

impl App {
    pub async fn new(config: Config) -> Result<Self, String> {
        let modules = Arc::new(Modules::new(config.modules.clone()));
        let registry = Arc::new(match config.demo {
            // Modules bring none: all data is invented there.
            Some(settings) => Registry::new(vec![Arc::new(DemoProvider::new(settings))]),
            None => {
                let (program, idle) = config.exchange_host.clone();
                let (ccxt, ccxt_accounts) = ccxt(program, idle);
                let typed = TradersdkProvider::new(config.kucoin_partners.clone());
                let own: Vec<Arc<dyn MarketProvider>> = vec![Arc::new(ccxt_accounts), Arc::new(typed), Arc::new(ccxt)];
                let modules = Arc::clone(&modules);
                Registry::with_guests(own, move || HostedProvider::all_of(&modules))
            }
        });
        let db = Db::open(&config.database)?;
        Ok(Self {
            catalog: Catalog::load(),
            hub: Hub::new(Arc::clone(&registry)),
            registry,
            keys: Keys::open(&config.keys, &config.sso.auth_url, &db).await?,
            db,
            pages: Arc::default(),
            attempts: Attempts::default(),
            passwords: Passwords::default(),
            proposals: Proposals::default(),
            conditional: Conditional::default(),
            modules,
            started: Instant::now(),
            sso: Sso::new(config.sso.clone())?,
            people: Mutex::default(),
            bootstrap: OnceCell::new(),
            stopping: watch::Sender::new(false),
            config,
        })
    }

    /// `None`: the token is not known here.
    pub async fn authenticate(&self, token: &str) -> Option<Caller> {
        if self.config.api_token.as_ref().is_some_and(|expected| same_secret(expected.expose(), token)) {
            let id = self.bootstrap.get_or_try_init(|| self.db.run(users::bootstrap)).await.ok()?;
            return Some(Caller::ApiToken(id.clone()));
        }
        if sessions::is_token(token) {
            let token = token.to_owned();
            let person = self.db.run(move |db| sessions::person(db, &token)).await.ok()??;
            return Some(Caller::User(Owner { id: person.id, sso: None }));
        }
        let claims = self.sso.verify(token).await?;
        let user_id = claims.user_id.clone();
        let manages_modules = claims.manages_modules;
        let id = self.person(claims).await?;
        let token = Secret::from(token);
        self.keys.held.offer(&user_id, &token);
        Some(Caller::User(Owner { id, sso: Some(SsoSignIn { manages_modules, ..SsoSignIn::new(user_id, token) }) }))
    }

    async fn person(&self, claims: Claims) -> Option<String> {
        let people = || self.people.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(id) = people().get(&claims.user_id) {
            return Some(id.clone());
        }
        let sso_id = claims.user_id.clone();
        let Some(id) = self.db.run(move |db| users::resolve_sso(db, &claims)).await.ok()? else {
            tracing::warn!("sign-in refused: the email belongs to another SSO identity");
            return None;
        };
        people().insert(sso_id, id.clone());
        Some(id)
    }

    pub fn runtime_info(&self) -> RuntimeInfo {
        let version = self.catalog.contract_version.clone();
        let major = version.split('.').next().and_then(|major| major.parse().ok()).unwrap_or_default();
        let by_email = self.config.mode == Mode::Selfhost;
        let needs_sign_in = self.keys.need_sign_in();
        RuntimeInfo {
            mode: self.config.mode,
            version: VERSION,
            contract: ContractInfo { version, major },
            demo: self.config.demo.is_some(),
            features: Features {
                sso: true,
                email_sign_in: by_email,
                email_sign_up: by_email && self.config.registration_open,
                stream_v2: true,
                conditional_steps: true,
                conditional_needs_sign_in: needs_sign_in,
                ..Features::default()
            },
            limits: needs_sign_in.then_some(Limits { conditional_without_sign_in_us: self.config.without_sign_in_us }),
        }
    }

    /// Drops what is of no use any more: keys that nobody uses now, old sessions and counts of failed sign-ins.
    pub async fn sweep(&self) {
        self.attempts.sweep();
        self.keys.sweep();
        self.registry.sweep();
        self.proposals.sweep(now_us());
        // The database logs its own failures; the next sweep tries again.
        let _ = self.db.run(|db| sessions::delete_expired(db)).await;
        conditional::sweep(self).await;
    }

    /// Becomes `true` when open connections have to close.
    pub fn stopping(&self) -> watch::Receiver<bool> {
        self.stopping.subscribe()
    }

    pub fn stop(&self) {
        self.stopping.send_replace(true);
    }

    /// Resolves when the last connection has closed.
    pub async fn connections_closed(&self) {
        self.stopping.closed().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_stays_the_same_with_a_new_token() {
        let person = |id: &str, token: Option<&str>| {
            Caller::User(Owner { id: id.to_owned(), sso: token.map(|token| SsoSignIn::new("person", token.into())) })
        };
        assert_eq!(person("a", Some("old-token")), person("a", Some("new-token")));
        assert_eq!(person("a", Some("old-token")), person("a", None));
        assert_ne!(person("a", None), person("b", None));
        assert_ne!(person("a", None), Caller::ApiToken("a".to_owned()));
        assert!(!format!("{:?}", person("a", Some("old-token"))).contains("old-token"));
    }
}

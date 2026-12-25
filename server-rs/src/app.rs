//! What every request shares, and who may ask.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use ring::digest::{SHA256, digest};
use subtle::ConstantTimeEq;
use tokio::sync::{OnceCell, watch};

use crate::commands::{Access, Catalog};
use crate::config::Config;
use crate::contract::{ContractInfo, Features, RuntimeInfo};
use crate::db::{Db, users};
use crate::market::{MarketProvider, Registry};
use crate::providers::{DemoProvider, TradersdkProvider};
use crate::sso::{Claims, Sso};
use crate::stream::{Hub, Pages};

/// The release of the whole product, not of this package.
pub const VERSION: &str = env!("PROFITMAKER_VERSION");

/// Who sent a request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Caller {
    /// The access token of the server. It acts as an account of its own, given by its local id.
    ApiToken(String),
    /// A signed-in person, by their local id.
    User(String),
}

impl Caller {
    /// Only a person trades.
    pub fn may(&self, access: Access) -> bool {
        access != Access::Trade || matches!(self, Self::User(_))
    }

    /// The id that clients see.
    pub fn user_id(&self) -> &str {
        let (Self::ApiToken(id) | Self::User(id)) = self;
        id
    }
}

pub struct App {
    pub config: Config,
    pub catalog: Catalog,
    pub registry: Arc<Registry>,
    pub hub: Arc<Hub>,
    pub db: Db,
    pub pages: Arc<Pages>,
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
    pub fn new(config: Config) -> Result<Self, String> {
        let provider: Box<dyn MarketProvider> = match config.demo {
            Some(settings) => Box::new(DemoProvider::new(settings)),
            None => Box::new(TradersdkProvider::new()),
        };
        let registry = Arc::new(Registry::new(vec![provider]));
        Ok(Self {
            catalog: Catalog::load(),
            hub: Hub::new(Arc::clone(&registry)),
            registry,
            db: Db::open(&config.database)?,
            pages: Arc::default(),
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
        if self.config.api_token.as_deref().is_some_and(|expected| same_secret(expected, token)) {
            let id = self.bootstrap.get_or_try_init(|| self.db.run(users::bootstrap)).await.ok()?;
            return Some(Caller::ApiToken(id.clone()));
        }
        let claims = self.sso.verify(token).await?;
        self.person(claims).await.map(Caller::User)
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
        RuntimeInfo {
            mode: self.config.mode,
            version: VERSION,
            contract: ContractInfo { version, major },
            demo: self.config.demo.is_some(),
            features: Features { sso: true, stream_v2: true, ..Features::default() },
        }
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

/// Compares digests in constant time: neither the length nor a common start shows.
fn same_secret(expected: &str, given: &str) -> bool {
    let hash = |text: &str| digest(&SHA256, text.as_bytes());
    hash(expected).as_ref().ct_eq(hash(given).as_ref()).into()
}

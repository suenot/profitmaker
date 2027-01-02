//! Against a stand-in for the process of the modules: a shell that names the port of a server in this process.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::IntoResponse;
use axum::{Json, Router};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

use super::*;
use crate::contract::{ErrorCode, ProviderKind};
use crate::host::HostSettings;
use crate::market::{Pick, Registry};
use crate::modules::ModuleSettings;
use crate::providers::{KucoinPartners, TradersdkProvider};

struct ModuleHost {
    modules: Arc<Modules>,
    /// What it says about its providers.
    providers: Arc<Mutex<Value>>,
    /// The path, the operator mark and the body of each question to a provider.
    asked: Arc<Mutex<Vec<(String, bool, Value)>>>,
    /// So many of the next questions about its state get no answer.
    silent: Arc<AtomicU32>,
    /// The process says that something changed as soon as this file exists.
    changed: PathBuf,
    /// The process ends while it starts as long as this file exists. It takes the file away.
    broken: PathBuf,
}

impl ModuleHost {
    async fn with(providers: Value) -> Self {
        let providers = Arc::new(Mutex::new(providers));
        let asked: Arc<Mutex<Vec<(String, bool, Value)>>> = Arc::default();
        let silent: Arc<AtomicU32> = Arc::default();
        let (told, log, quiet) = (Arc::clone(&providers), Arc::clone(&asked), Arc::clone(&silent));
        let router = Router::new().fallback(async move |uri: Uri, headers: HeaderMap, body: String| {
            if uri.path() == "/host/state" {
                if quiet.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |left| left.checked_sub(1)).is_ok() {
                    return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                }
                let providers = told.lock().unwrap().clone();
                return Json(json!({ "modules": [], "providers": providers, "jobs": 0 })).into_response();
            }
            let by_operator = headers.get("x-pm-host-operator").is_some_and(|mark| mark == "1");
            log.lock().unwrap().push((uri.path().to_owned(), by_operator, serde_json::from_str(&body).unwrap()));
            Json(json!(["BTC/MOCK"])).into_response()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, router).await });

        let file = |what: &str| std::env::temp_dir().join(format!("pm-{what}-{}", uuid::Uuid::new_v4()));
        let (changed, broken) = (file("changed"), file("broken"));
        let (file, fault) = (changed.display(), broken.display());
        let script = format!(
            "if [ -e '{fault}' ]; then rm '{fault}'; exit 3; fi; read token; echo '@profitmaker-host {{\"port\":{port}}}'; until [ -e '{file}' ]; do sleep 0.02; done; \
             rm '{file}'; echo '@profitmaker-host {{\"changed\":true}}'; read end"
        );
        let vars = [("PROFITMAKER_DEV_MODULES", "here"), ("PATH", &std::env::var("PATH").unwrap())];
        let vars: HashMap<_, _> = vars.map(|(name, value)| (name.to_owned(), value.to_owned())).into();
        let mut settings = ModuleSettings::read(&vars, &HostSettings::read(&vars).unwrap()).unwrap();
        settings.program.path = "sh".into();
        settings.program.args = vec!["-c".into(), script.into()];
        Self { modules: Arc::new(Modules::new(settings)), providers, asked, silent, changed, broken }
    }

    /// Waits until the server knows so many providers, without a question from anybody.
    async fn knows(&self, count: usize) {
        let known = async {
            while self.modules.providers().len() != count {
                sleep(Duration::from_millis(10)).await;
            }
        };
        timeout(Duration::from_secs(10), known).await.expect("the server learns what the modules have registered");
    }

    fn registry(&self) -> Registry {
        let modules = Arc::clone(&self.modules);
        let own = TradersdkProvider::new(KucoinPartners::default());
        Registry::with_guests(vec![Arc::new(own)], move || HostedProvider::all_of(&modules))
    }
}

fn prices(id: &str) -> Value {
    let fetched = json!({ "fetch": true, "stream": "push" });
    json!({
        "id": id, "display_name": "Prices", "module_id": "prices", "priority": 150,
        "capabilities": {
            "exchanges": ["mockex"], "markets": ["spot"], "data": { "ticker": fetched }, "trading": false,
        },
    })
}

fn at(exchange: &str) -> Pick<'_> {
    Pick { exchange, market: Market::Spot, data: None, pinned: None, live: false }
}

#[tokio::test]
async fn a_provider_of_a_module_answers_like_any_other() {
    let host = ModuleHost::with(json!([prices("prices"), { "id": "half" }])).await;
    let registry = host.registry();
    assert!(registry.now().candidates(&at("mockex")).unwrap().is_empty(), "nothing is known before the start");

    host.modules.start().await;
    let lineup = registry.now();
    let info = lineup.info().providers;
    let told: Vec<_> = info.iter().map(|info| (info.id.as_str(), info.kind, info.module_id.as_deref())).collect();
    assert_eq!(told, [("tradersdk", ProviderKind::Builtin, None), ("prices", ProviderKind::Module, Some("prices"))]);

    let candidates = lineup.candidates(&at("mockex")).unwrap();
    assert_eq!(candidates[0].symbols("mockex", Market::Spot).await.unwrap(), ["BTC/MOCK"]);
    let asked = json!({ "provider": "prices", "module": "prices", "exchange": "mockex", "market": "spot" });
    assert_eq!(*host.asked.lock().unwrap(), [("/providers/symbols".to_owned(), true, asked)]);
}

#[tokio::test]
async fn a_module_cannot_take_the_place_of_the_server() {
    let host = ModuleHost::with(json!([prices("tradersdk")])).await;
    host.modules.start().await;
    assert_eq!(host.modules.providers().len(), 1);
    let registry = host.registry();
    let info = registry.now().info().providers;
    let kinds: Vec<_> = info.iter().map(|info| (info.id.as_str(), info.kind)).collect();
    assert_eq!(kinds, [("tradersdk", ProviderKind::Builtin)]);
    let mut pick = at("mockex");
    pick.pinned = Some("tradersdk");
    assert_eq!(registry.now().candidates(&pick).err().map(|error| error.code), Some(ErrorCode::NoProvider));
}

#[tokio::test]
async fn a_change_in_the_process_is_known_without_a_question() {
    let host = ModuleHost::with(json!([prices("prices")])).await;
    host.modules.start().await;
    assert_eq!(host.modules.providers().len(), 1);

    *host.providers.lock().unwrap() = json!([]);
    std::fs::write(&host.changed, "").unwrap();
    host.knows(0).await;
}

#[tokio::test]
async fn a_process_that_did_not_start_is_started_again() {
    let host = ModuleHost::with(json!([prices("prices")])).await;
    std::fs::write(&host.broken, "").unwrap();
    host.modules.start().await;
    assert!(host.modules.providers().is_empty());
    host.knows(1).await;
}

#[tokio::test]
async fn a_process_that_did_not_tell_its_providers_is_asked_again() {
    let host = ModuleHost::with(json!([prices("prices")])).await;
    host.silent.store(1, Ordering::Relaxed);
    host.modules.start().await;
    assert!(host.modules.providers().is_empty());
    host.knows(1).await;

    host.silent.store(1, Ordering::Relaxed);
    *host.providers.lock().unwrap() = json!([prices("prices"), prices("more")]);
    std::fs::write(&host.changed, "").unwrap();
    host.knows(2).await;
}

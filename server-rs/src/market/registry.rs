use std::pin::Pin;

use futures_util::future::join_all;

use super::health::HealthTracker;
use super::provider::{Answer, MarketProvider};
use super::trade::Trader;
use crate::contract::{
    ApiError, DataSupport, DataType, ErrorCode, Market, ProviderInfo, ProviderKind, Providers, StreamMode,
};

/// What a request needs from the provider that answers it.
#[derive(Clone, Copy, Debug)]
pub struct Pick<'a> {
    pub exchange: &'a str,
    pub market: Market,
    /// `None`: any provider that answers requests for this market.
    pub data: Option<DataType>,
    /// The only provider to ask.
    pub pinned: Option<&'a str>,
    /// A live topic: a provider that only streams the data serves it too.
    pub live: bool,
}

impl Pick<'_> {
    fn is_met_by(&self, support: &DataSupport) -> bool {
        support.fetch || (self.live && support.stream.is_some())
    }

    fn is_served_by(&self, provider: &dyn MarketProvider) -> bool {
        let can = provider.capabilities();
        can.exchanges.includes(self.exchange)
            && can.markets.contains(&self.market)
            && match self.data {
                None => can.data.iter().any(|(data, support)| data.is_public() && self.is_met_by(support)),
                Some(data) => can.data.get(&data).is_some_and(|support| self.is_met_by(support)),
            }
    }

    pub fn describe(&self) -> String {
        format!("{} for {} {}", self.data.map_or("data", DataType::as_str), self.exchange, self.market.as_str())
    }
}

type Asked<'a, T> = Pin<Box<dyn Future<Output = Answer<T>> + Send + 'a>>;

/// The providers in the order they are asked, and their health.
pub struct Registry {
    providers: Vec<Box<dyn MarketProvider>>,
    health: HealthTracker,
}

impl Registry {
    pub fn new(mut providers: Vec<Box<dyn MarketProvider>>) -> Self {
        providers.sort_by(|a, b| (a.priority(), a.id()).cmp(&(b.priority(), b.id())));
        Self { providers, health: HealthTracker::default() }
    }

    /// Who may answer: healthy providers first, each group by priority.
    pub fn candidates(&self, pick: &Pick<'_>) -> Answer<Vec<&dyn MarketProvider>> {
        let all = self.providers.iter().map(AsRef::as_ref);
        if let Some(id) = pick.pinned {
            let Some(provider) = all.into_iter().find(|provider| provider.id() == id) else {
                return Err(ApiError::with(ErrorCode::NotFound, format!("provider '{id}' is not registered")));
            };
            if !pick.is_served_by(provider) {
                let message = format!("provider '{id}' does not serve {}", pick.describe());
                return Err(ApiError::with(ErrorCode::NoProvider, message));
            }
            return Ok(vec![provider]);
        }
        let serving = all.filter(|provider| pick.is_served_by(*provider));
        let (down, mut up): (Vec<_>, Vec<_>) =
            serving.partition(|provider| self.health.is_down(provider.id(), pick.exchange));
        up.extend(down);
        Ok(up)
    }

    /// Who trades on an exchange, if anybody does.
    pub fn trader(&self, exchange: &str, market: Market) -> Option<&dyn Trader> {
        let pick = Pick { exchange, market, data: Some(DataType::Orders), pinned: None, live: false };
        self.candidates(&pick).ok()?.into_iter().find_map(MarketProvider::trader)
    }

    pub fn sweep(&self) {
        self.providers.iter().for_each(|provider| provider.sweep());
    }

    pub async fn close(&self) {
        join_all(self.providers.iter().map(|provider| provider.close())).await;
    }

    /// The providers a live topic prefers to the one it follows, the best first, without those that are down.
    pub fn better(&self, pick: &Pick<'_>, than: &str) -> Vec<&dyn MarketProvider> {
        if pick.pinned.is_some() {
            return Vec::new();
        }
        let before = self.providers.iter().map(AsRef::as_ref).take_while(|provider| provider.id() != than);
        before
            .filter(|provider| pick.is_served_by(*provider) && !self.health.is_down(provider.id(), pick.exchange))
            .collect()
    }

    pub fn health(&self) -> &HealthTracker {
        &self.health
    }

    /// How a provider says it streams the data.
    pub fn stream_mode(&self, id: &str, data: DataType) -> Option<StreamMode> {
        let provider = self.providers.iter().find(|provider| provider.id() == id)?;
        provider.capabilities().data.get(&data)?.stream
    }

    /// Asks the providers in turn until one answers; gives the answer and the id of who gave it.
    /// A failure that is the fault of the request ends the search.
    pub async fn call<'a, T>(
        &'a self,
        pick: Pick<'_>,
        ask: impl Fn(&'a dyn MarketProvider) -> Asked<'a, T>,
    ) -> Answer<(T, &'a str)> {
        let mut last = None;
        for provider in self.candidates(&pick)? {
            match self.ask_one(provider, pick.exchange, &ask).await {
                Err(error) if error.code.allows_failover() => last = Some(error),
                answer => return answer,
            }
        }
        Err(last.unwrap_or_else(|| no_provider(&pick)))
    }

    /// Asks only the provider that comes first. For what changes something: after a failure nobody knows whether
    /// it was done, and another provider would do it again.
    pub async fn call_once<'a, T>(
        &'a self,
        pick: Pick<'_>,
        ask: impl Fn(&'a dyn MarketProvider) -> Asked<'a, T>,
    ) -> Answer<(T, &'a str)> {
        match self.candidates(&pick)?.first() {
            Some(provider) => self.ask_one(*provider, pick.exchange, &ask).await,
            None => Err(no_provider(&pick)),
        }
    }

    async fn ask_one<'a, T>(
        &'a self,
        provider: &'a dyn MarketProvider,
        exchange: &str,
        ask: &impl Fn(&'a dyn MarketProvider) -> Asked<'a, T>,
    ) -> Answer<(T, &'a str)> {
        let id = provider.id();
        match ask(provider).await {
            Ok(answer) => {
                self.health.success(id, exchange);
                Ok((answer, id))
            }
            Err(error) => {
                if error.code.counts_against_health() {
                    self.health.failure(id, exchange, error.code);
                }
                Err(error.answered_by(id))
            }
        }
    }

    /// Every exchange any provider reaches. A provider that cannot list its own is left out.
    pub async fn exchanges(&self) -> Vec<String> {
        let mut all = Vec::new();
        for provider in &self.providers {
            all.extend(provider.exchanges().await.unwrap_or_default());
        }
        all.sort_unstable();
        all.dedup();
        all
    }

    pub fn info(&self) -> Providers {
        let info = |provider: &dyn MarketProvider| ProviderInfo {
            id: provider.id().to_owned(),
            display_name: provider.display_name().to_owned(),
            kind: ProviderKind::Builtin,
            priority: provider.priority(),
            capabilities: provider.capabilities().clone(),
            health: self.health.summary(provider.id()),
        };
        Providers { providers: self.providers.iter().map(|provider| info(provider.as_ref())).collect() }
    }
}

fn no_provider(pick: &Pick<'_>) -> ApiError {
    ApiError::with(ErrorCode::NoProvider, format!("no provider serves {}", pick.describe()))
}

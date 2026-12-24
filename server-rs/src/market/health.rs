use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::contract::{ErrorCode, HealthStatus, ProviderHealth, TsUs};
use crate::time::{MINUTE, SECOND, now_us};

const DOWN_AFTER_FAILURES: u32 = 3;
const COOLDOWN_BASE: i64 = 30 * SECOND;
const COOLDOWN_MAX: i64 = 5 * MINUTE;

#[derive(Clone, Copy, Default)]
struct Record {
    failures: u32,
    last_ok_us: Option<TsUs>,
    last_error: Option<(ErrorCode, TsUs)>,
    retry_at_us: Option<TsUs>,
}

impl Record {
    fn retry_at(&self, now_us: TsUs) -> Option<TsUs> {
        self.retry_at_us.filter(|at| *at > now_us)
    }

    fn status(&self, now_us: TsUs) -> HealthStatus {
        match self.failures {
            _ if self.retry_at(now_us).is_some() => HealthStatus::Down,
            0 => HealthStatus::Ok,
            _ => HealthStatus::Degraded,
        }
    }
}

/// Health per provider and exchange: one exchange being away says nothing about the others.
/// After three failures in a row a provider is asked last, until a growing cooldown ends.
#[derive(Default)]
pub struct HealthTracker {
    records: Mutex<HashMap<String, HashMap<String, Record>>>,
}

impl HealthTracker {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, HashMap<String, Record>>> {
        self.records.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn update(&self, provider: &str, exchange: &str, change: impl FnOnce(&mut Record)) {
        let mut records = self.lock();
        change(records.entry(provider.to_owned()).or_default().entry(exchange.to_owned()).or_default());
    }

    pub fn success(&self, provider: &str, exchange: &str) {
        self.success_at(provider, exchange, now_us());
    }

    fn success_at(&self, provider: &str, exchange: &str, now_us: TsUs) {
        self.update(provider, exchange, |record| {
            record.failures = 0;
            record.retry_at_us = None;
            record.last_ok_us = Some(now_us);
        });
    }

    pub fn failure(&self, provider: &str, exchange: &str, code: ErrorCode) {
        self.failure_at(provider, exchange, code, now_us());
    }

    fn failure_at(&self, provider: &str, exchange: &str, code: ErrorCode, now_us: TsUs) {
        self.update(provider, exchange, |record| {
            record.failures = record.failures.saturating_add(1);
            record.last_error = Some((code, now_us));
            if let Some(extra) = record.failures.checked_sub(DOWN_AFTER_FAILURES) {
                record.retry_at_us = Some(now_us + (COOLDOWN_BASE << extra.min(4)).min(COOLDOWN_MAX));
            }
        });
    }

    pub fn is_down(&self, provider: &str, exchange: &str) -> bool {
        let records = self.lock();
        records
            .get(provider)
            .and_then(|all| all.get(exchange))
            .is_some_and(|record| record.retry_at(now_us()).is_some())
    }

    /// One provider across its exchanges: the worst status, the latest error, the soonest retry.
    pub fn summary(&self, provider: &str) -> ProviderHealth {
        self.summary_at(provider, now_us())
    }

    fn summary_at(&self, provider: &str, now_us: TsUs) -> ProviderHealth {
        let records = self.lock();
        let all = || records.get(provider).into_iter().flat_map(HashMap::values);
        let last_error = all().filter_map(|record| record.last_error).max_by_key(|(_, at)| *at);
        ProviderHealth {
            status: all().map(|record| record.status(now_us)).max().unwrap_or_default(),
            consecutive_failures: all().map(|record| record.failures).max().unwrap_or_default(),
            last_ok_ts_us: all().filter_map(|record| record.last_ok_us).max(),
            last_error: last_error.map(|(code, _)| code),
            last_error_ts_us: last_error.map(|(_, at)| at),
            retry_at_ts_us: all().filter_map(|record| record.retry_at(now_us)).min(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goes_down_after_three_failures_and_waits_longer_each_time() {
        let health = HealthTracker::default();
        let retry = |at: i64| {
            health.failure_at("p", "binance", ErrorCode::Timeout, at);
            health.summary_at("p", at).retry_at_ts_us.map(|retry| (retry - at) / SECOND)
        };
        let waits: Vec<_> = (0..9).map(|i| retry(i * SECOND)).collect();
        assert_eq!(waits[..7], [None, None, Some(30), Some(60), Some(120), Some(240), Some(300)]);
        assert_eq!(waits[8], Some(300));
        assert_eq!(health.summary_at("p", 9 * SECOND).status, HealthStatus::Down);
        assert_eq!(health.summary_at("p", 1_000 * SECOND).status, HealthStatus::Degraded);
        health.success_at("p", "binance", 1_001 * SECOND);
        let after = health.summary_at("p", 1_001 * SECOND);
        assert_eq!((after.status, after.consecutive_failures), (HealthStatus::Ok, 0));
        assert_eq!(after.last_error, Some(ErrorCode::Timeout));
    }

    #[test]
    fn sums_up_the_worst_of_the_exchanges() {
        let health = HealthTracker::default();
        assert_eq!(health.summary_at("p", 0), ProviderHealth::default());
        health.success_at("p", "bybit", 5);
        health.failure_at("p", "binance", ErrorCode::RateLimited, 7);
        let summary = health.summary_at("p", 8);
        assert_eq!((summary.status, summary.last_ok_ts_us), (HealthStatus::Degraded, Some(5)));
        assert_eq!((summary.last_error, summary.last_error_ts_us), (Some(ErrorCode::RateLimited), Some(7)));
    }
}

//! Sign-in with an email and a password that this server keeps: the limit on failed attempts and
//! the work on passwords.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::Semaphore;

use crate::contract::{ApiError, ErrorCode};
use crate::hash::{Sha256, sha256};

const WINDOW: Duration = Duration::from_secs(15 * 60);
const LOCK: Duration = Duration::from_secs(15 * 60);
/// A person who mistypes gets a few tries, a list of passwords gets nowhere.
const FAILURES_PER_EMAIL: u32 = 10;
/// Higher: people behind one address share it.
const FAILURES_PER_ADDRESS: u32 = 30;
/// Keeps a flood of made-up emails from filling the memory.
const MAX_TRACKED: usize = 10_000;

const BCRYPT_COST: u32 = 12;

/// A real hash of a thrown-away random password. An unknown email is checked against it, so the
/// time of the answer does not tell whether somebody has an account.
const NOBODY: &str = "$2y$12$MVhb2IJooQ6.zosXk72IgujaGH4KqvsKWIYbOAI7oaChUIoitZ7qm";

#[derive(Clone, Copy)]
struct Tally {
    since: Instant,
    failures: u32,
    locked_until: Option<Instant>,
}

impl Tally {
    fn is_over(&self, now: Instant) -> bool {
        self.locked_until.unwrap_or(self.since + WINDOW) <= now
    }
}

/// Counts the failures of a key in a window of time; too many lock the key.
/// The keys are digests: they have one size, whatever a client sends.
struct Limiter {
    max_failures: u32,
    tallies: HashMap<Sha256, Tally>,
}

impl Limiter {
    fn new(max_failures: u32) -> Self {
        Self { max_failures, tallies: HashMap::new() }
    }

    fn locked_for(&self, key: &Sha256, now: Instant) -> Option<Duration> {
        let left = self.tallies.get(key)?.locked_until?.saturating_duration_since(now);
        (!left.is_zero()).then_some(left)
    }

    fn count(&mut self, key: Sha256, now: Instant) {
        if !self.tallies.contains_key(&key) && self.tallies.len() >= MAX_TRACKED {
            self.make_room(now);
        }
        let fresh = Tally { since: now, failures: 0, locked_until: None };
        let tally = self.tallies.entry(key).or_insert(fresh);
        if tally.is_over(now) {
            *tally = fresh;
        }
        tally.failures += 1;
        if tally.failures >= self.max_failures {
            tally.locked_until = Some(now + LOCK);
        }
    }

    /// Takes one failure back, with the lock it caused.
    fn forgive(&mut self, key: &Sha256) {
        let Some(tally) = self.tallies.get_mut(key) else { return };
        tally.failures -= 1;
        if tally.failures < self.max_failures {
            tally.locked_until = None;
        }
        if tally.failures == 0 {
            self.tallies.remove(key);
        }
    }

    fn sweep(&mut self, now: Instant) {
        self.tallies.retain(|_, tally| !tally.is_over(now));
    }

    fn make_room(&mut self, now: Instant) {
        self.sweep(now);
        if self.tallies.len() >= MAX_TRACKED {
            let oldest = self.tallies.iter().min_by_key(|(_, tally)| tally.since).map(|(key, _)| *key);
            oldest.map(|key| self.tallies.remove(&key));
        }
    }
}

/// Failed sign-ins by email and by client address. It is kept in memory: a restart forgets it.
pub struct Attempts {
    limiters: Mutex<[Limiter; 2]>,
}

impl Default for Attempts {
    fn default() -> Self {
        Self { limiters: Mutex::new([Limiter::new(FAILURES_PER_EMAIL), Limiter::new(FAILURES_PER_ADDRESS)]) }
    }
}

impl Attempts {
    /// Starts an attempt. It counts as failed until `succeeded`: checking a password takes a while,
    /// and attempts sent at the same time must not all pass before the first one counts.
    /// An unknown email counts like a known one, so a lock tells nothing about accounts.
    pub fn start(&self, email: &str, address: &str) -> Result<(), Locked> {
        self.start_at(email, address, Instant::now())
    }

    fn start_at(&self, email: &str, address: &str, now: Instant) -> Result<(), Locked> {
        let keys = [email, address].map(sha256);
        let mut limiters = self.limiters();
        let locked = limiters.iter().zip(&keys).filter_map(|(limiter, key)| limiter.locked_for(key, now)).max();
        if let Some(left) = locked {
            return Err(Locked(left));
        }
        for (limiter, key) in limiters.iter_mut().zip(keys) {
            limiter.count(key, now);
        }
        Ok(())
    }

    /// The password was right: the failures of the email are forgotten, and the address did not fail.
    pub fn succeeded(&self, email: &str, address: &str) {
        let [by_email, by_address] = &mut *self.limiters();
        by_email.tallies.remove(&sha256(email));
        by_address.forgive(&sha256(address));
    }

    pub fn sweep(&self) {
        let now = Instant::now();
        self.limiters().iter_mut().for_each(|limiter| limiter.sweep(now));
    }

    fn limiters(&self) -> MutexGuard<'_, [Limiter; 2]> {
        self.limiters.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Too many attempts: how long to wait before the next one.
#[derive(Debug, PartialEq, Eq)]
pub struct Locked(Duration);

impl Locked {
    /// Rounded up, for `Retry-After`.
    pub fn seconds(&self) -> u64 {
        self.0.as_secs() + u64::from(self.0.subsec_nanos() > 0)
    }
}

/// Hashes and checks passwords, one at a time: each takes a core for a quarter of a second, and
/// a crowd at the door must not take the cores from market data.
pub struct Passwords {
    turn: Arc<Semaphore>,
}

impl Default for Passwords {
    fn default() -> Self {
        Self { turn: Arc::new(Semaphore::new(1)) }
    }
}

impl Passwords {
    pub async fn hash(&self, password: String) -> Result<String, ApiError> {
        self.work(move || bcrypt::hash(password, BCRYPT_COST)).await?.map_err(|error| failed(&error.to_string()))
    }

    /// `None`: nobody has this email. It takes as long as a wrong password.
    pub async fn verify(&self, password: String, hash: Option<String>) -> Result<bool, ApiError> {
        let known = hash.is_some();
        let hash = hash.unwrap_or_else(|| NOBODY.to_owned());
        // A stored hash that is not one fits no password.
        let fits = self.work(move || bcrypt::verify(password, &hash).unwrap_or(false)).await?;
        Ok(known && fits)
    }

    async fn work<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> Result<T, ApiError> {
        let turn = Arc::clone(&self.turn).acquire_owned().await.map_err(|error| failed(&error.to_string()))?;
        // The turn goes with the work: a client that hangs up does not end it.
        let done = tokio::task::spawn_blocking(move || {
            let _turn = turn;
            work()
        });
        done.await.map_err(|error| failed(&error.to_string()))
    }
}

fn failed(reason: &str) -> ApiError {
    tracing::error!("passwords: {reason}");
    ApiError::new(ErrorCode::Internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECOND: Duration = Duration::from_secs(1);

    fn fail(attempts: &Attempts, times: u32, email: &str, address: &str, now: Instant) {
        for _ in 0..times {
            assert_eq!(attempts.start_at(email, address, now), Ok(()));
        }
    }

    #[test]
    fn locks_an_email_after_ten_attempts() {
        let (attempts, now) = (Attempts::default(), Instant::now());
        fail(&attempts, 10, "a@example.com", "192.0.2.1", now);
        assert_eq!(attempts.start_at("a@example.com", "192.0.2.2", now + SECOND), Err(Locked(LOCK - SECOND)));
        assert_eq!(attempts.start_at("b@example.com", "192.0.2.1", now + SECOND), Ok(()));
        fail(&attempts, 10, "a@example.com", "192.0.2.2", now + LOCK);
        assert!(attempts.start_at("a@example.com", "192.0.2.2", now + LOCK).is_err());
    }

    #[test]
    fn locks_an_address_after_thirty_attempts() {
        let (attempts, now) = (Attempts::default(), Instant::now());
        for n in 0..30 {
            fail(&attempts, 1, &format!("{n}@example.com"), "192.0.2.1", now);
        }
        assert_eq!(attempts.start_at("new@example.com", "192.0.2.1", now), Err(Locked(LOCK)));
        assert_eq!(attempts.start_at("new@example.com", "192.0.2.2", now), Ok(()));
    }

    #[test]
    fn counts_anew_after_the_window() {
        let (attempts, now) = (Attempts::default(), Instant::now());
        fail(&attempts, 9, "a@example.com", "192.0.2.1", now);
        fail(&attempts, 9, "a@example.com", "192.0.2.1", now + WINDOW);
    }

    #[test]
    fn a_right_password_costs_nothing() {
        let (attempts, now) = (Attempts::default(), Instant::now());
        for _ in 0..40 {
            fail(&attempts, 1, "a@example.com", "192.0.2.1", now);
            attempts.succeeded("a@example.com", "192.0.2.1");
        }
        fail(&attempts, 9, "a@example.com", "192.0.2.1", now);
        // The tenth attempt locks the email until its password proves right.
        fail(&attempts, 1, "a@example.com", "192.0.2.1", now);
        attempts.succeeded("a@example.com", "192.0.2.1");
        fail(&attempts, 10, "a@example.com", "192.0.2.1", now);
    }

    #[test]
    fn keeps_a_limited_number_of_keys() {
        let (mut limiter, now) = (Limiter::new(2), Instant::now());
        let key = |n: usize| sha256(&n.to_string());
        for n in 0..=MAX_TRACKED {
            limiter.count(key(n), now + Duration::from_micros(n as u64));
        }
        assert_eq!(limiter.tallies.len(), MAX_TRACKED);
        assert!(!limiter.tallies.contains_key(&key(0)));
        limiter.sweep(now + WINDOW * 2);
        assert!(limiter.tallies.is_empty());
    }

    #[test]
    fn rounds_the_wait_up() {
        assert_eq!(Locked(Duration::from_millis(1_001)).seconds(), 2);
        assert_eq!(Locked(LOCK).seconds(), 900);
    }

    #[tokio::test]
    async fn checks_passwords() {
        let passwords = Passwords::default();
        // Made by the Bun server.
        let hash = Some("$2b$04$1/9kFf6CB4ZR41aBhmmKmO7Iyf1J8kLJXauPkjfMlm3kExU9dhLzG".to_owned());
        assert_eq!(passwords.verify("correct horse".into(), hash.clone()).await, Ok(true));
        assert_eq!(passwords.verify("wrong".into(), hash).await, Ok(false));
        assert_eq!(passwords.verify("wrong".into(), Some("no hash".into())).await, Ok(false));
        assert_eq!(passwords.verify("wrong".into(), None).await, Ok(false));
        assert!(passwords.hash("correct horse".into()).await.unwrap().starts_with("$2b$12$"));
    }
}

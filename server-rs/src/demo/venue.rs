//! The paper accounts of the demo exchanges. They live in memory and start over with the server.

use std::collections::HashMap;

use super::floor::Floor;
use super::history::used_account;
use super::paper::Paper;
use crate::config::DemoSettings;

const MAX_ACCOUNTS: usize = 1000;
const FIRST_ID: u64 = 1_000_000;

struct Held {
    paper: Paper,
    /// The number of the request that used it last.
    used: u64,
}

/// A paper account at a time, with the prices it trades at.
pub struct PaperAt<'a> {
    pub paper: &'a mut Paper,
    pub floor: &'a mut Floor,
    pub t_us: i64,
}

pub struct Venue {
    settings: DemoSettings,
    floors: HashMap<String, Floor>,
    accounts: HashMap<(String, String), Held>,
    requests: u64,
}

impl Venue {
    pub fn new(settings: DemoSettings) -> Self {
        Self { settings, floors: HashMap::new(), accounts: HashMap::new(), requests: 0 }
    }

    /// The paper account of an exchange account, caught up with the market. The first use opens it.
    pub fn account(&mut self, exchange: &str, account_id: &str) -> PaperAt<'_> {
        let now_us = self.settings.now_us();
        // Ids go on growing over a restart; with a frozen clock they are the same every time.
        let first_id = if self.settings.now_us.is_some() { FIRST_ID } else { FIRST_ID.max(now_us.unsigned_abs()) };
        let new_floor = || Floor::new(self.settings.seed, exchange, first_id);
        let floor = self.floors.entry(exchange.to_owned()).or_insert_with(new_floor);

        let key = (exchange.to_owned(), account_id.to_owned());
        if self.accounts.len() >= MAX_ACCOUNTS
            && !self.accounts.contains_key(&key)
            && let Some(idle) = self.accounts.iter().min_by_key(|(_, held)| held.used).map(|(key, _)| key.clone())
        {
            self.accounts.remove(&idle);
        }
        self.requests += 1;
        let held = self.accounts.entry(key).or_insert_with(|| Held { paper: used_account(floor, now_us), used: 0 });
        held.used = self.requests;
        let t_us = held.paper.catch_up(floor, now_us);
        PaperAt { paper: &mut held.paper, floor, t_us }
    }
}

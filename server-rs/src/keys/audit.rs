//! Who used which exchange account, one line of JSON each in the log.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{Kind, Owner, Proof};
use crate::contract::{AccessLevel, ErrorCode, TsUs};
use crate::time::now_us;

/// An open terminal reads an account every few seconds: one line a minute says as much.
const READS_EVERY: Duration = Duration::from_secs(60);
const MANY: usize = 500;

/// Who read which account, and how it ended.
type Read = (String, String, Option<ErrorCode>);

#[derive(Default)]
pub struct Audit {
    /// When a read like this was last written down.
    reads: Mutex<HashMap<Read, Instant>>,
}

#[derive(Serialize)]
struct Line<'a> {
    event: &'static str,
    source: &'static str,
    account_id: &'a str,
    want: AccessLevel,
    caller: &'a str,
    /// Without the sign-in of the person, on a permission that lasts longer.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    standing: bool,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<ErrorCode>,
    ts_us: TsUs,
}

impl Audit {
    pub fn used(&self, owner: &Owner, kind: Kind, account_id: &str, want: AccessLevel, refused: Option<ErrorCode>) {
        if want == AccessLevel::Read && !self.is_news(&owner.key(), account_id, refused) {
            return;
        }
        write("keys.resolve", owner, kind, account_id, want, refused);
    }

    /// The server asked for a permission that outlives the sign-in.
    pub fn permitted(&self, owner: &Owner, kind: Kind, account_id: &str, refused: Option<ErrorCode>) {
        write("keys.grant", owner, kind, account_id, AccessLevel::Trade, refused);
    }

    fn is_news(&self, caller: &str, account_id: &str, refused: Option<ErrorCode>) -> bool {
        let mut reads = self.reads.lock().unwrap_or_else(PoisonError::into_inner);
        if reads.len() >= MANY {
            reads.retain(|_, at| at.elapsed() < READS_EVERY);
        }
        let read = (caller.to_owned(), account_id.to_owned(), refused);
        if reads.get(&read).is_some_and(|at| at.elapsed() < READS_EVERY) {
            return false;
        }
        reads.insert(read, Instant::now());
        true
    }
}

fn write(
    event: &'static str,
    owner: &Owner,
    kind: Kind,
    account_id: &str,
    want: AccessLevel,
    refused: Option<ErrorCode>,
) {
    let line = Line {
        event,
        source: kind.id(),
        account_id,
        want,
        caller: &owner.key(),
        standing: matches!(&owner.sso, Some(sso) if matches!(sso.proof, Some(Proof::Permit(_)))),
        ok: refused.is_none(),
        code: refused,
        ts_us: now_us(),
    };
    tracing::info!(target: "audit", "{}", serde_json::to_string(&line).unwrap_or_default());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_is_written_once_a_minute_for_each_outcome() {
        let audit = Audit::default();
        assert!(audit.is_news("a", "db:1", None));
        assert!(!audit.is_news("a", "db:1", None));
        assert!(audit.is_news("a", "db:1", Some(ErrorCode::Forbidden)));
        assert!(audit.is_news("b", "db:1", None) && audit.is_news("a", "db:2", None));
    }
}

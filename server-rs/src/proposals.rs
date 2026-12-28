//! Orders that somebody proposed and a person decides on. A proposal lives in this process. It is decided once: a
//! second confirmation never places a second order.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::timeout;
use uuid::Uuid;

use crate::commands::OrderInput;
use crate::contract::{ApiError, ErrorCode, Order, OrderProposal, ProposalStatus};

/// How long the person has to decide.
pub const PATIENCE: Duration = Duration::from_secs(10 * 60);
/// A decided one can be read for this long.
const KEPT_US: i64 = 60 * 60 * 1_000_000;

struct Held {
    user: String,
    input: OrderInput,
    /// Confirmed, and the order is on its way: nothing else may decide it.
    placing: bool,
    state: watch::Sender<OrderProposal>,
}

impl Held {
    fn status(&self) -> ProposalStatus {
        self.state.borrow().status
    }

    fn settle(&mut self, status: ProposalStatus, order: Option<Order>, message: Option<String>) -> OrderProposal {
        self.placing = false;
        self.state.send_modify(|proposal| {
            proposal.status = status;
            proposal.order = order;
            proposal.message = message;
        });
        self.state.borrow().clone()
    }
}

#[derive(Default)]
pub struct Proposals {
    held: Mutex<HashMap<String, Held>>,
}

impl Proposals {
    fn held(&self) -> MutexGuard<'_, HashMap<String, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.held().is_empty()
    }

    pub fn add(&self, user: &str, input: OrderInput, now_us: i64) -> OrderProposal {
        let proposal = OrderProposal {
            proposal_id: Uuid::new_v4().to_string(),
            status: ProposalStatus::Pending,
            order: None,
            message: None,
            expires_ts_us: now_us + PATIENCE.as_micros() as i64,
        };
        let (state, _) = watch::channel(proposal.clone());
        let held = Held { user: user.to_owned(), input, placing: false, state };
        self.held().insert(proposal.proposal_id.clone(), held);
        proposal
    }

    /// The order of a proposal that the person confirms. From now on only `finish` decides it.
    pub fn claim(&self, user: &str, id: &str) -> Result<OrderInput, ApiError> {
        let mut all = self.held();
        let held = undecided(&mut all, user, id)?;
        held.placing = true;
        Ok(held.input.clone())
    }

    /// What came of the order of a claimed proposal.
    pub fn finish(&self, id: &str, placed: Result<Order, ApiError>) -> Result<OrderProposal, ApiError> {
        let mut all = self.held();
        let held = all.get_mut(id).ok_or_else(|| unknown(id))?;
        Ok(match placed {
            Ok(order) => held.settle(ProposalStatus::Placed, Some(order), None),
            Err(error) => held.settle(ProposalStatus::Failed, None, Some(error.message)),
        })
    }

    pub fn reject(&self, user: &str, id: &str) -> Result<OrderProposal, ApiError> {
        let mut all = self.held();
        let held = undecided(&mut all, user, id)?;
        Ok(held.settle(ProposalStatus::Rejected, None, Some("the owner rejected it".to_owned())))
    }

    /// Ends a proposal that nobody has decided on. `None`: somebody has.
    pub fn give_up(&self, id: &str, status: ProposalStatus, message: &str) -> Option<OrderProposal> {
        let mut all = self.held();
        let held = all.get_mut(id).filter(|held| held.status() == ProposalStatus::Pending && !held.placing)?;
        Some(held.settle(status, None, Some(message.to_owned())))
    }

    /// The proposal once it is decided, or as it is when the time is up.
    pub async fn decided(&self, id: &str, patience: Duration) -> Result<OrderProposal, ApiError> {
        let mut state = self.held().get(id).ok_or_else(|| unknown(id))?.state.subscribe();
        // Out of time, or gone: the last state is the answer either way.
        let _ = timeout(patience, state.wait_for(|proposal| proposal.status != ProposalStatus::Pending)).await;
        let proposal = state.borrow().clone();
        Ok(proposal)
    }

    pub fn sweep(&self, now_us: i64) {
        self.held().retain(|_, held| held.placing || held.state.borrow().expires_ts_us + KEPT_US > now_us);
    }
}

fn unknown(id: &str) -> ApiError {
    ApiError::with(ErrorCode::NotFound, format!("no proposal {id}"))
}

/// Somebody else's proposal is not found either.
fn undecided<'a>(all: &'a mut HashMap<String, Held>, user: &str, id: &str) -> Result<&'a mut Held, ApiError> {
    let held = all.get_mut(id).filter(|held| held.user == user).ok_or_else(|| unknown(id))?;
    let already = match held.status() {
        _ if held.placing => "being placed",
        ProposalStatus::Pending => return Ok(held),
        ProposalStatus::Placed => "placed",
        ProposalStatus::Rejected => "rejected",
        ProposalStatus::Expired => "expired",
        ProposalStatus::Failed => "failed",
    };
    Err(ApiError::with(ErrorCode::BadRequest, format!("the proposal is already {already}")))
}

#[cfg(test)]
mod tests {
    use serde_json::{from_value, json};

    use super::*;

    fn proposed() -> (Proposals, String) {
        let input = json!({
            "account_id": "a", "exchange": "binance", "symbol": "BTC/USDT", "side": "buy", "type": "market",
            "amount": 1,
        });
        let proposals = Proposals::default();
        let id = proposals.add("alice", from_value(input).unwrap(), 0).proposal_id;
        (proposals, id)
    }

    fn message<T>(answer: Result<T, ApiError>) -> String {
        answer.err().expect("a refusal").message
    }

    #[test]
    fn a_proposal_is_decided_once() {
        let (proposals, id) = proposed();
        assert_eq!(message(proposals.claim("bob", &id)), format!("no proposal {id}"));
        assert!(proposals.claim("alice", &id).is_ok());
        assert_eq!(message(proposals.claim("alice", &id)), "the proposal is already being placed");
        assert_eq!(message(proposals.reject("alice", &id)), "the proposal is already being placed");
        assert!(proposals.give_up(&id, ProposalStatus::Expired, "late").is_none());

        let failed = proposals.finish(&id, Err(ApiError::with(ErrorCode::InvalidOrder, "too small"))).unwrap();
        assert_eq!((failed.status, failed.message.as_deref()), (ProposalStatus::Failed, Some("too small")));
        assert_eq!(message(proposals.claim("alice", &id)), "the proposal is already failed");
    }

    #[tokio::test(start_paused = true)]
    async fn who_waits_hears_the_decision() {
        let (proposals, id) = proposed();
        let still = proposals.decided(&id, Duration::from_secs(60)).await.unwrap();
        assert_eq!(still.status, ProposalStatus::Pending);
        let decide = async { proposals.reject("alice", &id).unwrap() };
        let (heard, _) = tokio::join!(proposals.decided(&id, Duration::from_secs(60)), decide);
        assert_eq!(heard.unwrap().status, ProposalStatus::Rejected);
    }

    #[test]
    fn an_old_proposal_is_forgotten() {
        let (proposals, id) = proposed();
        let end = PATIENCE.as_micros() as i64 + KEPT_US;
        proposals.sweep(end - 1);
        assert!(proposals.give_up(&id, ProposalStatus::Expired, "late").is_some());
        proposals.sweep(end);
        assert_eq!(message(proposals.reject("alice", &id)), format!("no proposal {id}"));
    }
}

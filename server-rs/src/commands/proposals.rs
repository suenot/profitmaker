//! Orders that an agent proposes and the person confirms in the terminal page.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::time::sleep;

use super::trade::{OrderInput, place, to_the_end, trader_of};
use super::{Answered, answer, not_served, parse};
use crate::app::{App, Caller};
use crate::contract::{ApiError, ErrorCode, OrderProposal, ProposalStatus};
use crate::proposals::PATIENCE;
use crate::time::now_us;

#[derive(Deserialize)]
struct Waiting {
    wait_s: Option<u64>,
}

#[derive(Deserialize)]
struct Chosen {
    proposal_id: String,
}

/// The pages close the dialog of the proposal.
fn tell(app: &App, user: &str, proposal: &OrderProposal) {
    let payload = json!({ "proposal_id": proposal.proposal_id, "status": proposal.status });
    app.pages.tell(user, "proposal_settled", &payload);
}

fn give_up(app: &App, user: &str, id: &str, status: ProposalStatus, message: &str) -> bool {
    let ended = app.proposals.give_up(id, status, message);
    ended.inspect(|proposal| tell(app, user, proposal)).is_some()
}

/// What the page shows: the proposal, and the order as it was described.
fn shown(proposal: &OrderProposal, mut order: Map<String, Value>) -> Value {
    let note = order.remove("note");
    order.remove("wait_s");
    let mut payload = json!(proposal);
    payload["order"] = Value::Object(order);
    payload["note"] = note.unwrap_or_default();
    payload
}

async fn propose(app: &Arc<App>, user: &str, input: Value) -> Result<Answered, ApiError> {
    let Waiting { wait_s } = parse(input.clone())?;
    let order: OrderInput = parse(input.clone())?;
    order.check()?;
    order.check_placeable(app)?;
    let proposal = app.proposals.add(user, order, now_us());
    let id = &proposal.proposal_id;

    let late = (Arc::clone(app), user.to_owned(), id.clone());
    tokio::spawn(async move {
        sleep(PATIENCE).await;
        let (app, user, id) = &late;
        give_up(app, user, id, ProposalStatus::Expired, "nobody answered in time");
    });

    let Value::Object(fields) = input else { return Err(ApiError::new(ErrorCode::BadRequest)) };
    if let Err(error) = app.pages.ask(user, "propose_order", &shown(&proposal, fields)).await
        // The person may have answered before the page did.
        && give_up(app, user, id, ProposalStatus::Failed, "no terminal page showed it")
    {
        let message = match error.code {
            ErrorCode::NoUiClient => "No terminal page is connected. Open the terminal and try again.",
            ErrorCode::Timeout => "The terminal page did not show the proposal in time.",
            _ => return Err(error),
        };
        return Err(ApiError::with(error.code, message));
    }
    let patience = Duration::from_secs(wait_s.unwrap_or_default());
    answer(&app.proposals.decided(id, patience).await?, None)
}

async fn confirm(app: &Arc<App>, caller: &Caller, id: String) -> Result<Answered, ApiError> {
    let owner = trader_of(caller)?.clone();
    let order = app.proposals.claim(&owner.id, &id)?;
    let app = Arc::clone(app);
    to_the_end("orders.confirmProposal", async move {
        let placing = {
            let (app, owner) = (Arc::clone(&app), owner.clone());
            async move { place(&app, &owner, order).await }
        };
        // On its own as well: a proposal must not stay undecided when the placing breaks down.
        let (order, by) = match to_the_end("orders.confirmProposal", placing).await {
            Ok((order, by)) => (Ok(order), Some(by)),
            Err(error) => (Err(error), None),
        };
        let proposal = app.proposals.finish(&id, order)?;
        tell(&app, &owner.id, &proposal);
        answer(&proposal, by.as_deref())
    })
    .await
}

pub async fn run(app: &Arc<App>, caller: &Caller, name: &str, input: Value) -> Result<Answered, ApiError> {
    let user = caller.user_id();
    match name {
        "orders.propose" => propose(app, user, input).await,
        "orders.confirmProposal" => confirm(app, caller, parse::<Chosen>(input)?.proposal_id).await,
        "orders.rejectProposal" => {
            let proposal = app.proposals.reject(user, &parse::<Chosen>(input)?.proposal_id)?;
            tell(app, user, &proposal);
            answer(&proposal, None)
        }
        _ => Err(not_served(name)),
    }
}

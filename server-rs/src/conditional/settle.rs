//! Orders that were on their way when the server stopped.

use std::sync::Arc;
use std::time::Duration;

use futures_util::FutureExt;
use tokio::time::sleep;

use super::{client_order_id, finish, hold, owners};
use crate::app::App;
use crate::contract::{AccessLevel, ApiError, DataType, ErrorCode, Orders, TsUs};
use crate::db::conditional::Stored;
use crate::market::{AccountReader, HistoryQuery, MarketProvider, OpenAccount, Pick};
use crate::time::{DAY, MINUTE, SECOND, now_us};

/// An exchange may list an order a little later than it takes it.
const LISTED_AFTER: TsUs = 10 * SECOND;
const FIRST_PAUSE: Duration = Duration::from_secs(5);
const LONGEST_PAUSE: Duration = Duration::from_secs(60);
const GIVES_UP_AFTER: TsUs = DAY;

/// Looks on the exchange for what became of an order. It is never sent again.
pub async fn settle(app: Arc<App>, stored: Stored) {
    // The keys may need a sign-in, and nobody has signed in yet.
    let _hold = hold(&app, &stored);
    let fired = stored.order.fired_ts_us.unwrap_or(stored.order.updated_ts_us);
    let listed_in = (fired + LISTED_AFTER - now_us()).clamp(0, LISTED_AFTER);
    sleep(Duration::from_micros(listed_in.unsigned_abs())).await;
    let mut pause = FIRST_PAUSE;
    let found = loop {
        match find(&app, &stored, fired).await {
            Ok(Some(order_id)) => break Ok(order_id),
            Ok(None) => {
                break Err(
                    "The server stopped while it sent this order, and the exchange does not list it. Check your \
                           orders before you set it again."
                        .to_owned(),
                );
            }
            Err(error) if may_pass(&error) && now_us() - fired < GIVES_UP_AFTER => {
                sleep(pause).await;
                pause = (pause * 2).min(LONGEST_PAUSE);
            }
            Err(error) => {
                break Err(format!(
                    "The server stopped while it sent this order and could not find out what became of it. Check your \
                     orders before you set it again. {}",
                    error.message
                ));
            }
        }
    };
    finish(&app, &stored.order.id, found).await;
}

fn may_pass(error: &ApiError) -> bool {
    error.retryable || matches!(error.code, ErrorCode::Unauthorized | ErrorCode::Internal)
}

/// The id of the order on its exchange.
async fn find(app: &App, stored: &Stored, fired: TsUs) -> Result<Option<String>, ApiError> {
    let order = &stored.order;
    let name = client_order_id(&order.id);
    let mut refused = ApiError::new(ErrorCode::Unauthorized);
    for owner in owners(app, stored) {
        let (id, keys) = match app.keys.resolve(&owner, &order.account_id, AccessLevel::Trade).await {
            Err(error) if error.code == ErrorCode::Unauthorized => {
                refused = error;
                continue;
            }
            opened => opened?,
        };
        let account = OpenAccount { id, exchange: order.at.exchange.clone(), keys };
        let query = HistoryQuery {
            market: order.at.market,
            symbol: Some(order.at.symbol.clone()),
            since_us: Some(fired - MINUTE),
            limit: None,
        };
        for open_only in [true, false] {
            let listed = orders(app, &account, &query, open_only).await?.orders;
            if let Some(found) = listed.into_iter().find(|order| order.client_order_id.as_ref() == Some(&name)) {
                return Ok(Some(found.id));
            }
        }
        return Ok(None);
    }
    Err(refused)
}

async fn orders<'a>(
    app: &'a App,
    account: &'a OpenAccount,
    query: &'a HistoryQuery,
    open_only: bool,
) -> Result<Orders, ApiError> {
    let pick = Pick {
        exchange: &account.exchange,
        market: query.market,
        data: Some(DataType::Orders),
        pinned: None,
        live: false,
    };
    let ask = |provider: &'a dyn MarketProvider| {
        let answer = provider.accounts().map(|reader: &dyn AccountReader| reader.orders(account, query, open_only));
        async move {
            match answer {
                Some(answer) => answer.await,
                None => Err(ApiError::with(ErrorCode::NotSupported, "the provider reads no exchange accounts")),
            }
        }
        .boxed()
    };
    app.registry.call(pick, ask).await.map(|(orders, _)| orders)
}

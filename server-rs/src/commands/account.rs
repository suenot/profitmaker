//! What an exchange knows about an account of the caller: balances, orders, positions and the like.

use std::future::Future;

use futures_util::FutureExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Answered, answer, not_served, parse};
use crate::app::{App, Caller};
use crate::contract::{AccessLevel, ApiError, DataType, ErrorCode, LeverageMarketType, MarginMode, Market, TsUs};
use crate::market::{AccountReader, Answer, HistoryQuery, Lineup, MarketProvider, OpenAccount, Pick};

/// The input of every command here; each one has some of the fields.
#[derive(Deserialize)]
struct Query {
    account_id: String,
    exchange: String,
    market: Option<Market>,
    margin_mode: Option<MarginMode>,
    provider: Option<String>,
    symbol: Option<String>,
    symbols: Option<Vec<String>>,
    wallet: Option<String>,
    currency: Option<String>,
    market_type: Option<LeverageMarketType>,
    #[serde(default)]
    refresh: bool,
    #[serde(default)]
    status: Status,
    since_us: Option<TsUs>,
    limit: Option<usize>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    #[default]
    Open,
    All,
}

/// An account that is open for reading, and who may be asked about it.
struct Reading<'a> {
    app: &'a App,
    lineup: &'a Lineup,
    account: &'a OpenAccount,
    market: Market,
    provider: Option<&'a str>,
}

impl<'a> Reading<'a> {
    async fn ask<T, F>(&self, data: DataType, read: impl Fn(&'a dyn AccountReader) -> F) -> Result<Answered, ApiError>
    where
        T: Serialize,
        F: Future<Output = Answer<T>> + Send + 'a,
    {
        let pick = Pick {
            exchange: &self.account.exchange,
            market: self.market,
            data: Some(data),
            pinned: self.provider,
            live: false,
        };
        let ask = |provider: &'a dyn MarketProvider| {
            let answer = provider.accounts().map(&read);
            async move {
                match answer {
                    Some(answer) => answer.await,
                    None => Err(ApiError::with(ErrorCode::NotSupported, "the provider reads no exchange accounts")),
                }
            }
            .boxed()
        };
        let answered = self.lineup.call(pick, ask).await;
        if answered.as_ref().is_err_and(|error| error.code == ErrorCode::ExchangeAccessDenied) {
            // The keys may have been replaced where they are kept: the next question reads them again.
            self.app.keys.forget(&self.account.id);
        }
        let (value, by) = answered?;
        answer(&value, Some(by))
    }
}

fn no_accounts() -> ApiError {
    let reason = "an access token uses no exchange accounts: sign in as yourself, or use the page of a local install";
    ApiError::with(ErrorCode::Unauthorized, reason)
}

/// The account of the caller with the keys that read it.
pub async fn open(app: &App, caller: &Caller, account_id: &str, exchange: &str) -> Answer<OpenAccount> {
    let owner = caller.owner().ok_or_else(no_accounts)?;
    let (id, keys) = app.keys.resolve(owner, account_id, AccessLevel::Read, exchange).await?;
    Ok(OpenAccount { id, exchange: exchange.to_owned(), keys })
}

pub async fn run(app: &App, caller: &Caller, name: &str, input: Value) -> Result<Answered, ApiError> {
    if caller.owner().is_none() {
        return Err(no_accounts());
    }
    let query: Query = parse(input)?;
    if let "account.orders" | "account.myTrades" = name {
        MarginMode::check(query.margin_mode, query.market)?;
    }
    let symbol = query.symbol.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let has_symbol = symbol.is_some();
    let isolated_wallet = query.wallet.as_deref() == Some("isolated");
    if name == "account.balances" && has_symbol && !isolated_wallet {
        return Err(ApiError::with(ErrorCode::BadRequest, "symbol: symbol is only allowed with wallet: \"isolated\""));
    }
    if name == "account.transferBalances" && has_symbol != isolated_wallet {
        let problem = if isolated_wallet {
            "symbol is required with wallet: \"isolated\""
        } else {
            "symbol is only allowed with wallet: \"isolated\""
        };
        return Err(ApiError::with(ErrorCode::BadRequest, format!("symbol: {problem}")));
    }
    let account = &open(app, caller, &query.account_id, &query.exchange).await?;
    let provider = query.provider.as_deref();
    let lineup = &*app.registry.now();
    let on = |usual| Reading { app, lineup, account, market: query.market.unwrap_or(usual), provider };

    let history =
        |market| HistoryQuery { market, symbol: query.symbol.clone(), since_us: query.since_us, limit: query.limit };
    let (symbols, wallet, currency) = (query.symbols.as_deref(), query.wallet.as_deref(), query.currency.as_deref());
    // Whoever looks at the orders of an account may send one next.
    if let "account.orders" | "account.positions" = name {
        let market = query.market.unwrap_or(if name == "account.orders" { Market::Spot } else { Market::Futures });
        if let Some(trader) = lineup.trader(&account.exchange, market) {
            trader.ready(account, market);
        }
    }
    match name {
        "account.balances" => {
            let on = on(Market::Spot);
            on.ask(DataType::Balances, |reader| reader.balances(account, on.market, wallet, symbol)).await
        }
        "account.orders" => {
            let on = on(Market::Spot);
            let (asked, open_only) = (&history(on.market), query.status == Status::Open);
            on.ask(DataType::Orders, |reader| reader.orders(account, asked, open_only)).await
        }
        "account.positions" => {
            let on = on(Market::Futures);
            on.ask(DataType::Positions, |reader| reader.positions(account, on.market, symbols)).await
        }
        "account.myTrades" => {
            let on = on(Market::Spot);
            let asked = &history(on.market);
            on.ask(DataType::MyTrades, |reader| reader.my_trades(account, asked)).await
        }
        "account.ledger" => {
            let on = on(Market::Spot);
            let asked = &history(on.market);
            on.ask(DataType::Ledger, |reader| reader.ledger(account, asked, wallet, currency)).await
        }
        "account.leverageMarkets" => {
            let kind = query.market_type;
            on(Market::Futures).ask(DataType::Leverage, |reader| reader.leverage_markets(account, kind)).await
        }
        "account.leverages" => {
            let refresh = query.refresh;
            on(Market::Futures).ask(DataType::Leverage, |reader| reader.leverages(account, symbols, refresh)).await
        }
        "account.transferWallets" => {
            on(Market::Spot).ask(DataType::Transfers, |reader| reader.transfer_wallets(account)).await
        }
        "account.transferBalances" => {
            let wallet = wallet.unwrap_or_default();
            on(Market::Spot).ask(DataType::Transfers, |reader| reader.transfer_balances(account, wallet, symbol)).await
        }
        _ => Err(not_served(name)),
    }
}

//! Exchange accounts through ccxt. Every request brings the keys along, in its body.

use async_trait::async_trait;
use serde::Serialize;
use serde_json::{Value, json};

use super::calls::{Calls, Failure};
use crate::contract::{
    ApiError, Balances, Ledger, LeverageMarketType, LeverageMarkets, LeverageResult, LeverageResults, Leverages,
    Market, MyTrades, Order, Orders, Positions, Transfer, TransferBalances, TransferResult, TransferWallets, TsUs,
};
use crate::market::{
    AccountReader, Answer, HistoryQuery, OpenAccount, OrderRequest, Trader, TransferRequest, refuse_margin_orders,
};

/// A request for an account, the way `AccountRequest` in `market/provider.ts` takes it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Signed<'a> {
    exchange: &'a str,
    market: Market,
    account_id: &'a str,
    config: Keys<'a>,
    #[serde(flatten)]
    rest: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Keys<'a> {
    exchange_id: &'a str,
    market_type: Market,
    api_key: &'a str,
    secret: &'a str,
    password: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sub_account: Option<&'a str>,
}

/// `rest`: an object with what the method takes besides the account.
fn signed(account: &OpenAccount, market: Market, rest: Value) -> Signed<'_> {
    let OpenAccount { id, exchange, keys } = account;
    let config = Keys {
        exchange_id: exchange,
        market_type: market,
        api_key: keys.api_key.expose(),
        secret: keys.secret.expose(),
        password: keys.password.as_ref().map(|password| password.expose()),
        sub_account: keys.sub_account.as_ref().map(|name| name.expose()),
    };
    Signed { exchange, market, account_id: id, config, rest }
}

fn order_of(order: &OrderRequest) -> Value {
    let at = |price: f64| json!({ "trigger_price": price });
    json!({
        "symbol": order.symbol,
        "side": order.side,
        "type": if order.price.is_some() { "limit" } else { "market" },
        "amount": order.amount,
        "price": order.price,
        "reduce_only": order.reduce_only.then_some(true),
        "post_only": order.post_only.then_some(true),
        "time_in_force": order.time_in_force.map(|time| time.id()),
        "client_order_id": order.client_order_id,
        "trigger_price": order.trigger.map(|(price, _)| price),
        "trigger_when": order.trigger.map(|(_, reach)| reach),
        "take_profit": order.take_profit.map(at),
        "stop_loss": order.stop_loss.map(at),
        "leverage": order.leverage,
    })
}

#[async_trait]
impl AccountReader for Calls {
    async fn balances(
        &self,
        account: &OpenAccount,
        market: Market,
        wallet: Option<&str>,
        symbol: Option<&str>,
    ) -> Answer<Balances> {
        let mut rest = json!({ "wallet": wallet });
        if let Some(symbol) = symbol {
            rest["symbol"] = json!(symbol);
        }
        self.ask("balances", &signed(account, market, rest)).await
    }

    async fn orders(&self, account: &OpenAccount, query: &HistoryQuery, open_only: bool) -> Answer<Orders> {
        let rest = json!({
            "symbol": query.symbol,
            "status": if open_only { "open" } else { "all" },
            "since_us": query.since_us,
            "limit": query.limit,
        });
        self.ask("orders", &signed(account, query.market, rest)).await
    }

    async fn positions(&self, account: &OpenAccount, market: Market, symbols: Option<&[String]>) -> Answer<Positions> {
        self.ask("positions", &signed(account, market, json!({ "symbols": symbols }))).await
    }

    async fn my_trades(&self, account: &OpenAccount, query: &HistoryQuery) -> Answer<MyTrades> {
        let rest = json!({ "symbol": query.symbol, "since_us": query.since_us, "limit": query.limit });
        self.ask("myTrades", &signed(account, query.market, rest)).await
    }

    async fn ledger(
        &self,
        account: &OpenAccount,
        query: &HistoryQuery,
        wallet: Option<&str>,
        currency: Option<&str>,
    ) -> Answer<Ledger> {
        let rest = json!({
            "wallet": wallet, "currency": currency, "since_us": query.since_us, "limit": query.limit,
        });
        self.ask("ledger", &signed(account, query.market, rest)).await
    }

    async fn leverage_markets(
        &self,
        account: &OpenAccount,
        market_type: Option<LeverageMarketType>,
    ) -> Answer<LeverageMarkets> {
        let rest = json!({ "market_type": market_type });
        self.ask("leverageMarkets", &signed(account, Market::Futures, rest)).await
    }

    async fn leverages(&self, account: &OpenAccount, symbols: Option<&[String]>, refresh: bool) -> Answer<Leverages> {
        let rest = json!({ "symbols": symbols, "refresh": refresh });
        self.ask("leverages", &signed(account, Market::Futures, rest)).await
    }

    async fn transfer_wallets(&self, account: &OpenAccount) -> Answer<TransferWallets> {
        self.ask("transferWallets", &signed(account, Market::Spot, json!({}))).await
    }

    async fn transfer_balances(
        &self,
        account: &OpenAccount,
        wallet: &str,
        symbol: Option<&str>,
    ) -> Answer<TransferBalances> {
        let mut rest = json!({ "wallet": wallet });
        if let Some(symbol) = symbol {
            rest["symbol"] = json!(symbol);
        }
        self.ask("transferBalances", &signed(account, Market::Spot, rest)).await
    }
}

#[async_trait]
impl Trader for Calls {
    fn accepts(&self, exchange: &str, market: Market) -> Answer<()> {
        refuse_margin_orders(exchange, market)
    }

    async fn place(&self, account: &OpenAccount, order: &OrderRequest) -> Answer<Order> {
        let request = signed(account, order.market, json!({ "order": order_of(order) }));
        self.send("placeOrder", &request).await.map_err(|failure| match failure {
            Failure::Refused(error) => error,
            Failure::Lost(code, what_happened) => ApiError::unknown_order(code, &what_happened),
        })
    }

    async fn cancel(&self, account: &OpenAccount, market: Market, symbol: &str, id: &str) -> Answer<Option<Order>> {
        let rest = json!({ "symbol": symbol, "order_id": id });
        self.ask("cancelOrder", &signed(account, market, rest)).await
    }

    async fn set_leverage(
        &self,
        account: &OpenAccount,
        symbols: &[String],
        leverage: Option<f64>,
    ) -> Answer<Vec<LeverageResult>> {
        let leverage = leverage.map_or_else(|| json!("max"), |leverage| json!(leverage));
        let rest = json!({ "symbols": symbols, "leverage": leverage });
        let set: LeverageResults = self.ask("setLeverage", &signed(account, Market::Futures, rest)).await?;
        Ok(set.results)
    }

    async fn transfer(&self, account: &OpenAccount, asked: &TransferRequest) -> Answer<Transfer> {
        let TransferRequest { currency, amount, from, to, symbol } = asked;
        let mut rest = json!({ "currency": currency, "amount": amount, "from": from, "to": to });
        if let Some(symbol) = symbol {
            rest["symbol"] = json!(symbol);
        }
        let request = signed(account, Market::Spot, rest);
        let sent: Result<TransferResult, _> = self.send("transfer", &request).await;
        sent.map(|sent| sent.transfer).map_err(|failure| match failure {
            Failure::Refused(error) => error,
            Failure::Lost(code, what_happened) => ApiError::unknown_transfer(code, &what_happened),
        })
    }

    async fn find(
        &self,
        account: &OpenAccount,
        market: Market,
        symbol: &str,
        client_order_id: &str,
        since_us: TsUs,
    ) -> Answer<Option<Order>> {
        let rest = json!({ "symbol": symbol, "client_order_id": client_order_id, "since_us": since_us });
        self.ask("findOrder", &signed(account, market, rest)).await
    }
}

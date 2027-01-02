# Data providers

A data provider is what the server asks for market data, balances and orders. The
page never talks to an exchange: it asks the server, and the server picks a
provider. Three kinds exist:

- **built in**: `ccxt` for real exchanges, or `demo` for an invented market
  ([demo mode](#demo-provider)). A server runs on one of the two;
- **from a module**: code registered with `ctx.providers.register`, see
  [Provider modules](modules.md#provider-modules);
- **remote**: another server that answers [contract v1](contracts/README.md), or
  [Stream](api-v2.md#stream), a feed of live trades and order books. They are listed
  in the file named by `PROFITMAKER_REMOTE_PROVIDERS`, see
  [Remote providers](api-v2.md#remote-providers).

The [server in Rust](../server-rs/README.md) reaches its 24 exchanges through the
open source library [TraderSDK](https://github.com/suenot/tradersdk) and asks ccxt for the
others, see [ccxt on the server](#ccxt-on-the-server). An order in TraderSDK takes this way:

<arch-scheme project="tradersdk">

[The scheme of TraderSDK, from a call to the exchange](https://www.profitmaker.cc/docs/data-providers/)

</arch-scheme>

**Data Provider Setup** in the terminal and `GET /api/v2/providers` list the
providers of a server with their capabilities and health.

## How a request finds its provider

The server keeps the registry (`packages/server/src/market/registry.ts`). For each
request it takes the providers that serve the exchange, the market and the data
type, drops the ones that are failing, and picks the lowest `priority` (the built-in
`ccxt` has 100). When that one fails, the next one stands in. A request that names a
`provider` gets that one or an error, never another.

The answer is normalized on the server to contract v1, so a widget, the CLI and an
agent get the same shapes whatever the source. The `X-Profitmaker-Provider` header
names the provider that answered.

## What a provider implements

`ServerProviderFactory` in `packages/types/src/serverProviderContract.ts` has an
`id`, the exchanges it serves, a `priority` and `create(config)`. The config carries
the exchange, the market and, for a private call, the keys. `create` returns a
`ServerProviderInstance`:

| Part | Methods | Needed |
|---|---|---|
| Market data | `fetchTicker`, `fetchOrderBook`, `fetchTrades`, `fetchOHLCV`, `getCapabilities`, `getMarket` | yes |
| Live data | `watch(dataType, symbol, timeframe?)` returns the next payload as a promise, `supportsWatch(dataType)` says which types stream | yes |
| Balances | `fetchBalance`, `transferAccounts` | `fetchBalance` |
| Extras | `listMarkets`, `precisionMode`, `nativeOrders`, `fetchFuturesStats`, `dispose` | no |
| `trading` | orders, positions, own trades, the ledger, leverage, transfers | no: without it the provider is read-only |

Methods return payloads as ccxt shapes them. When an exchange has no method for own
trades, orders, positions or the ledger, the ccxt provider answers an empty list;
other missing methods throw.

`nativeOrders(symbol)` says whether the exchange itself keeps trigger orders and
attached exits for a market. Without it the server takes the answer from `has` of
`getCapabilities`, which speaks of the whole exchange.

## Live data

| Data | ccxt methods | Polled every |
|---|---|---|
| Trades | `watchTrades`, `fetchTrades` | 1 s |
| Candles | `watchOHLCV`, `fetchOHLCV` | 5 s |
| Order book | `watchOrderBook`, `fetchOrderBook` | 0.5 s |
| Ticker | `watchTicker`, `fetchTicker` | 5 s |

The page opens one WebSocket and subscribes to topics on it ([Stream](api-v2.md#stream)
in the API). Widgets on the same exchange, market, symbol and data type share one
topic; the last one to close ends it. The server keeps one source per topic for all
its clients. It takes pushes from the exchange when the provider can stream that
data, and polls at the pace above when it cannot. An exchange that answers with a
waiting time (`RATE_LIMITED`) is not asked again before it is over.

**Data Provider Settings** has the choice between two methods:

- **Stream (live)**, the default. While the connection to the server is down, the
  page polls over REST and goes back to the stream when it returns.
- **REST (polling)**: the page asks at the intervals set in the same widget. They
  start at the values above.

## Choosing the live data provider

On a server with more than one streaming provider, the Data Provider Settings
widget shows **Live data provider**:

- **Automatic** (default): the server picks by capabilities, health and
  priority, switches when a provider fails and returns when the better one is back.
- **A named provider**: live data comes from it wherever it has the exchange, the
  market and the data type; the rest stays automatic. If it stops, its widgets
  wait for it and do not switch.

The change applies at once to every open widget. The choice is kept in the
browser and covers live data only: history and REST polling stay automatic.
**Active subscriptions** in the same widget names the provider behind each feed.

## Account data

Balances, orders, positions, own trades and the ledger are read with the user's
sign-in and an account id. The server fetches that account's keys, creates the
provider with them and sends back only the answer; the browser never holds a key.
Reads ask for the read key, orders and other changes for the trade key, and an
account shared as read-only refuses changes with 403. See
[Central accounts](architecture.md#central-accounts--sso) and
[key sources](key-sources.md).

A page asks again for orders and positions every 2 s, for own trades every 10 s and
for balances at the interval in the settings (30 s at first).

## Demo provider

`PROFITMAKER_DEMO=1` starts the server on the built-in `demo` provider instead of
`ccxt` (#201). It serves an invented market and paper accounts from
`@profitmaker/demo-exchange`, so the terminal, the tests and the public demo run
without exchange keys, and the built-in providers make no request to a real
exchange. `/health` reports
`demo: true`. Settings: [configuration.md](configuration.md#server).

- **Market.** Every exchange id gets an invented venue with 21 listed symbols:
  spot pairs, USDT perpetuals and two dated BTC futures. Any other well-formed
  linear symbol (`PEPE/USDT`, `PEPE/USDT:USDT`) gets an invented market on
  request; inverse contracts (`BTC/USD:BTC`) are refused as `BadSymbol`.
  Prices, books, trades and candles are pure functions of the seed and the time:
  the same `PROFITMAKER_DEMO_SEED` and `PROFITMAKER_DEMO_NOW` give the same
  answers on every run and every machine.
- **News.** `news.search` and `news.sources` answer with invented headlines that
  link to `example.com`, repeatable like the prices.
- **Signals.** `signals.list` answers with nine invented rules on US tickers,
  repeatable too, with invented test results: none of them passes. The demo market itself has crypto coins only.
- **Paper accounts.** Each saved exchange account gets a paper account of its own,
  whichever of its keys is used, for reading or for trading. A new account starts with two weeks of invented history: deposits,
  trades, a long BTC and a short ETH perpetual. Market orders fill at once at the
  best price; limit orders that do not cross rest until the invented price
  reaches them, then fill at their price. The price is checked on every whole
  second, so a resting order fills on the same second however often the account
  is read, as long as two reads are at most 7 days apart. A longer gap checks
  only its last 7 days: a crossing earlier in the gap is missed, and the order
  fills only if the price reaches it again within those 7 days. Spot and
  derivatives use separate wallets (`spot`, `funding`, `future`);
  a transfer moves funds between them.
- **Collateral.** A contract order that opens or grows a position must leave the
  free collateral of the `future` wallet at zero or more: the margin at the
  symbol's leverage, the fee and unrealized losses all count. A resting order
  locks its margin and fee, a leverage change re-prices that lock, and a resting
  order that no longer fits when the price reaches it is canceled instead of
  filled. An order that only reduces a position always goes through.
- **Streams.** The live stream has the ticker, the order book (100 levels), trades,
  candles and the footprint. Each source answers at once, then every 1 s (ticker,
  candles), 0.5 s (trades) or 0.25 s (order book). A trade stream starts with the
  last 100 trades, then sends only new ones. With a frozen clock the snapshots
  repeat and the trade stream goes quiet.
- **Mode switch.** Every request of a page carries the mode the page loaded in
  (`X-Profitmaker-Expect-Mode`). After the server restarts in the other mode,
  either way, it refuses that page's orders, cancels, leverage changes and
  transfers (`MODE_MISMATCH`, 409), and the page asks for a reload. So the prices a
  page shows and the orders it sends belong to one mode. The CLI, MCP and scripts
  send no mode, and the server does not check them. A server before 3.14.0 has no
  demo mode, so never roll a demo server back past it
  ([Demo mode in Docker](docker.md#demo-mode)).

What the demo does not do:

- It never reaches a real exchange. A live server switched to demo mode can no
  longer see, cancel or close the orders and positions it placed live: cancel or
  close them before the switch, or manage them on the exchange.
- No funding payments, liquidations, expiry settlement or partial fills. A
  losing position stays open and can always be closed, so the `future` wallet
  can go below zero.
- Paper accounts live in memory, so a restart loses them. Past 1000 accounts
  the least recently used one is dropped; it comes back with fresh invented
  history. A request whose account is dropped while it runs refuses the rest of
  its work: the remaining symbols of a leverage batch answer "the paper account
  was reset during this request; repeat the request".
- Ids of orders, trades, ledger entries and transfers count up from the
  server's clock at start, so a restarted server does not repeat them unless
  its clock was set back. With `PROFITMAKER_DEMO_NOW` they start from a fixed
  number instead, so a run repeats exactly, ids included, and a restarted
  server hands out the same ids again.
- A paper account keeps the 500 orders that closed last and its last 500
  trades, ledger entries and transfers; an order that closed earlier answers
  `OrderNotFound`. It holds at most 200 open
  orders (one more is refused as `InvalidOrder`) and uses at most 200 symbols
  (an order or a leverage change on one more is refused as `BadRequest`).
- No trigger orders: an order with stop, take-profit or trailing params is
  refused as `NotSupported`.
- AssetFeed Mentions shows invented mentions and sentiment once any key is entered.
  The key is kept in memory and goes nowhere.
- The list of exchanges is the one ccxt knows. It is read from the installed ccxt
  package and makes no request.
- A request for an account still fetches the stored keys from the auth service, so
  it needs `AUTH_INTERNAL_SECRET` (or, with `EXCHANGE_KEYS_URL`,
  `EXCHANGE_KEYS_SECRET`) and fails without it. The demo does not use those keys:
  the account id names the paper account.
- Modules cannot register providers: `ctx.providers.register()` throws
  `NotSupported`, so the demo provider answers every request and no module
  receives the keys a request carries. `ctx.ccxt.getInstance` is refused too.
  Module code can still make its own network requests.

## ccxt on the server

Exchange instances are cached in `packages/server/src/services/ccxtCache.ts`, one per
exchange, market and set of keys, for 24 hours and at most 200 at a time. Markets are
loaded when an instance is created, and its rate limit is shared by every request
that uses it.

ccxt supports more than 100 exchanges. `market.exchanges` (`GET /api/v2/market/exchanges`)
lists them, together with those that [modules](modules.md#provider-modules) bring. An exchange without a stream for a data type is polled.

Bitvavo wants a number with every order that tells traders and bots of one account
apart (`operatorId`). Orders of the terminal carry 4001.

Orders and cancellations go over `ccxt.pro`'s WebSocket (`createOrderWs` / `cancelOrderWs`,
`packages/server/src/providers/ccxtWsOrders.ts`) when the account's order socket is already open
and authenticated on an audited exchange (Binance, Bybit, OKX, Gate, Kraken, Hyperliquid,
Bitvavo, Bit2Me, Coinbase International, Crypto.com, HitBTC/Bequant, Lighter, Nado, Pacifica and
Poloniex, plus their regional and derivatives ids). Reading orders or positions opens that socket
in the background; sending an order never waits for a new connection. Calls stay on REST when:

- no orders or positions have been read yet, or the socket is closed, reconnecting or still
  authenticating, including a socket that closes before the order is written to it;
- the market is `margin` (margin orders stay on REST);
- the exchange is not in the audited list (including `binanceus` and `cex`);
- the order or cancellation carries parameters that the exchange's WebSocket method drops or
  rejects, such as trigger/stop orders, trailing stops, attached exits, or `postOnly` where
  unsupported.

Once a WebSocket order or cancellation is sent, it waits up to the exchange timeout (`ex.timeout`,
30 s by default) and fails with `RequestTimeout` rather than resending over REST. On exchanges
that keep `client_order_id` and for non-trigger orders, order placement looks the timed-out order
up by `client_order_id` instead of sending a duplicate; on exchanges that do not keep
`client_order_id` (such as Bitvavo and Nado) and for trigger orders, a timed-out order ends with
an unknown-outcome error with no lookup or resend.

The Rust server reads 24 exchanges by itself and asks ccxt for the others. ccxt runs in
a Bun process that starts at the first request and stops when nobody needs it, see
[Exchanges through ccxt](../server-rs/README.md#exchanges-through-ccxt). After an update
of ccxt run `bun run exchanges:list` in `packages/server`: it writes the list of
exchanges that the Rust server carries, with what ccxt can do for an account on each
and which credentials it needs that an account here has no field for, and a test
compares the two. The ledgers, the transfers and the leverage of contracts
without a position come from ccxt on the 24 exchanges too.

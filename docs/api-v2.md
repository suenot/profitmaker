# API v2: contract v1 over HTTP and WebSocket

API v2 is what the page, the CLI, the MCP server and other services use. It
answers in [contract v1](contracts/README.md): every time is an integer
`ts_us` with `ts_precision`, names are snake_case, and errors carry a fixed
code. What exchanges report in different ways is made the same on the server.
Signing in, `/health` and the module routes are in [server-api.md](server-api.md).

## Runtime

`GET /api/runtime` needs no sign-in. A page reads it first.

```json
{
  "mode": "cloud",
  "version": "3.20.0",
  "contract": { "version": "1.2.0", "major": 1 },
  "demo": false,
  "features": { "agent_dock": false, "local_files": false, "keychain": false, "sso": true, "stream_v2": true, "news": true, "signals": true, "conditional_needs_sign_in": false, "conditional_steps": true, "email_sign_in": false, "email_sign_up": false }
}
```

`mode` comes from `PROFITMAKER_MODE`: `local` (installed on the owner's machine), `cloud` (the hosted terminal) or `selfhost` (the default). A client whose contract major differs from the server's asks for a reload. `agent_dock` is true on a local install while its agent host runs. `news` (contract 1.14.0) is true when the server has a news source. `signals` (contract 1.16.0) is true when it has a source of trading signals; whether a user may see them is known only from the answer to `signals.list`. `conditional_needs_sign_in` (contract 1.15.0) is true when conditional orders fire only while the server holds a valid sign-in of their owner ([conditional orders](conditional-orders.md#sign-in)); only then the answer has `limits`, whose `conditional_without_sign_in_us` (contract 1.24.0) is the longest `without_sign_in_us` an order may ask for, or 0 for none. `conditional_steps` (contract 1.25.0) is true when a conditional order can take a distance that changes with time ([conditional orders](conditional-orders.md#distance-by-time)). `email_sign_in` and `email_sign_up` (contract 1.20.0) are true on a self-hosted server that signs users in with an email and a password (`POST /api/auth/login`), and lets anyone create such an account (`POST /api/auth/register`).

## Agent host (local install, contract 1.11.0)

| Route | Bearer token | What it does |
|---|---|---|
| `POST /api/v2/agent/dock` | the page token | Answers `{ url, token, expires_ts_us }`: the agent host's address and a 15-minute token for it. `NOT_FOUND` when no host runs. |
| `POST /api/v2/agent/tokens` | the key in `agent/host.json` | Takes `{ access: "read" \| "write", accounts, ttl_s? }` and answers a token for one agent session. |
| `DELETE /api/v2/agent/tokens/self` | the agent token | Ends that token. |

An agent token works on `/api/v2/commands` and `/mcp` only and never has trade access. The rules are in [security.md](security.md#local-mode-3580).

## HTTP

Every route below needs `Authorization: Bearer <token>` (API token, session or SSO JWT). A success answers the contract object itself; the provider that answered is in the `X-Profitmaker-Provider` header. A failure answers `{ "error": { "code", "message", "retryable", "outcome"?, "provider"? } }` with the status of the code (`UNAUTHORIZED` 401 without a token, `FORBIDDEN` 403 for a token the server does not accept, `BAD_REQUEST` 400, `BAD_SYMBOL` 400, `NOT_FOUND` 404, `NO_PROVIDER` 503, `RATE_LIMITED` 429, `TIMEOUT` 504, `UPSTREAM_UNAVAILABLE` 502, ...). A path that does not exist answers `NOT_FOUND` and a body that is not JSON answers `BAD_REQUEST`, in the same shape. Clients branch on the code, never on the message. The message is a fixed text for the code. For a refused request (`BAD_REQUEST`, `INVALID_ORDER`, `INSUFFICIENT_FUNDS`), the exchange's own reason follows it, for example `The exchange rejected the order: Filter failure: LOT_SIZE.`. The reason is cut to 160 characters and stripped of long tokens such as keys, signatures and ids.

**An order or a transfer without a clear answer.** `orders.place` and `account.transfer` are sent to the exchange once. If the exchange does not answer in time or the connection breaks, the request may still have been carried out. The error then has `"outcome": "unknown"` and `"retryable": false` (since contract 1.23.0), and its message says what to check. For an order the server first looks on the exchange itself, see below. Read the open orders and positions, or both wallets, before you send it again. If your own connection to the server breaks during such a command, treat it the same way: the server may have sent the order. `orders.cancel`, `orders.cancelAll` and `account.setLeverage` are safe to repeat, so a timeout there stays `"retryable": true`.

**Leverage of an order (contract 1.29.0).** On most exchanges the leverage of a contract is a setting of the account, changed with `account.setLeverage`. On three each order carries its own:

| Exchange | Contracts | Without a leverage in the order |
|---|---|---|
| KuCoin | all | 1x |
| Bitfinex | USDT-margined | 10x |
| HTX | coin-margined | 1x |

There `market.info` answers `order_leverage: true`, and `orders.place`, `orders.propose` and `conditional.create` take `leverage`, a whole number. Elsewhere such an order is refused with `NOT_SUPPORTED` before anything is sent.

**Market orders on Hyperliquid.** The exchange has no market orders. The server reads the mark price just before the order, or the middle of the book where there is no mark price, and sends a limit order that fills at once, at most 5% from that price: up to 5% above it for a buy, down to 5% below it for a sell. What does not fill inside that limit is cancelled, also with `time_in_force: "GTC"`. `FOK` and `post_only` are refused with `NOT_SUPPORTED`. When the price cannot be read within 3 seconds, the order is refused with `INVALID_ORDER` and nothing is sent. An order that reaches the exchange more than 5 seconds after the price was asked for is refused there.

**Margin orders (contracts 1.34.0 and 1.35.0).** On the built-in `ccxt` provider, cross margin orders, order listings, cancels, own trades and order proposals are supported on Binance, Bitget, KuCoin, Bybit, OKX and Gate, and isolated margin orders, listings, cancels, own trades and proposals are supported on Binance, Bitget (classic) and KuCoin (classic). `orders.place`, `orders.propose`, `orders.cancel`, `orders.cancelAll`, `account.orders` and `account.myTrades` take `margin_mode` (`"cross"` or `"isolated"`), required whenever `market: "margin"` and refused on any other market. `orders.place` and `orders.propose` also take `loan` (`"none"`, `"borrow"`, `"repay"`, defaulting to `"none"`), always sent explicitly to the exchange (`sideEffectType` on Binance, `loanType` on Bitget, `autoBorrow`/`autoRepay` on KuCoin, `isLeverage` on Bybit, `tdMode` on OKX, `account: "unified"` with `auto_borrow`/`auto_repay` on Gate). `market.info` reports the modes (`margin_modes`) and loan choices (`margin_loans`) an exchange accepts (`none` and `borrow` on Bybit and OKX; `none`, `borrow` and `repay` on Binance, Bitget, KuCoin and Gate; `isolated` on Binance, Bitget and KuCoin when the pair enables it). Contract 1.35.0 adds per-pair isolated margin balances (`account.balances` / `GET /api/v2/account/balances` with `wallet: "isolated"` and optional `symbol`, returning `pairs` with `free`, `used`, `total`, `borrowed` and `interest`) and per-pair isolated transfers (`account.transferWallets` sets `needs_symbol: true`, and `account.transferBalances` / `account.transfer` take `symbol` when `isolated` is involved). Before placing a margin order on Bybit, OKX or Gate, the server reads the account's margin and loan settings without changing them, refuses mismatches with `NOT_SUPPORTED` naming the site setting to change, and on OKX accounts that borrow automatically refuses `loan: "none"` market buys with `NOT_SUPPORTED` (since fill cost is unbounded) and refuses `loan: "none"` orders whose precision-rounded cost exceeds the free balance with `INSUFFICIENT_FUNDS`, serializing placements per account and currency across the balance check and dispatch. On Binance isolated margin, `account.orders` and `account.myTrades` require a `symbol`; on Bitget and KuCoin isolated margin, `account.myTrades` requires a `symbol`; on KuCoin unified accounts, `account.orders` requires a `symbol` for cross margin and isolated margin orders are refused with `NOT_SUPPORTED`; on Bitget unified accounts, isolated margin balances, transfers and orders are refused with `NOT_SUPPORTED`. Everything else on margin is refused with `NOT_SUPPORTED` before anything is sent: other exchanges, `isolated` on Bybit/OKX/Gate, trigger orders, attached take profit or stop loss, `reduce_only`, and server-held conditional orders (`conditional.create`). Public market data and margin wallet reads/transfers remain available. On the exchanges it reaches through tradersdk, the Rust server refuses margin orders, cancels, open orders, own trades, balances and positions, and refuses `conditional.create` and `orders.propose` for margin on every real exchange.

**Finding an order that got no answer.** When the exchange is silent for 5 seconds, or the request fails without a clear answer, the server looks for the order by its client order id: first among the open orders of the pair, then among the recent past ones. It goes on for 5 seconds after a failed request. If the order is there, `orders.place` answers with it as usual. If it is not, the error keeps `"outcome": "unknown"` and says that the server looked: the order may still be on its way, so this is never reported as "not placed".

- `client_order_id` is yours to choose, up to 64 characters. An order without one gets an id from the server, on the exchanges whose form of the id it knows.
- Exchanges take different forms: Gate up to 28 characters, Hyperliquid a `0x` hex number, Bitfinex, Backpack, WOO and HTX futures an integer. An id that fits is sent as it is. Another one is replaced by a digest of it, always the same for the same id. The order in the answer carries the id the exchange has.
- An order is not looked for when it waits for a trigger (`trigger_price`), because most exchanges keep those in a separate list, or where the exchange does not return the id (Deribit, Bitvavo, bitFlyer, Bitso, Luno and some smaller ones).

Query parameters: `exchange`, `market` (`spot` by default, or `margin`, `futures`), `symbol`, and `provider` to pin one provider (no failover then).

| Route | Answer | Extra parameters |
|---|---|---|
| `GET /api/v2/providers` | `Providers`: capabilities and health of each | |
| `GET /api/v2/market/exchanges` | `Exchanges` | |
| `GET /api/v2/market/symbols` | `Symbols` of one market | no `symbol` |
| `GET /api/v2/market/info` | `MarketInfo`: price and amount steps, limits | |
| `GET /api/v2/market/ticker` | `Ticker` | |
| `GET /api/v2/market/orderbook` | `OrderBook` | `limit`: at most this many levels a side; an exchange may answer fewer |
| `GET /api/v2/market/trades` | `Trades`, oldest first | `since_us`, `limit` |
| `GET /api/v2/market/candles` | `Candles`, oldest first | `timeframe` (`1m` default), `since_us`, `limit` |
| `GET /api/v2/market/footprint` | `Footprint`: volume sold into the bid and bought from the ask per price level, bar by bar, oldest first (contract 1.19.0) | `timeframe` (`5s`, `15s`, `30s`, `1m` default, `5m`), `limit` (the newest bars, up to 60; all there are by default) |
| `GET /api/v2/market/futures-stats` | `FuturesStats`; 404 when the pair has no derivatives market | |
| `GET /api/v2/account/list` | `ExchangeAccounts`: the caller's exchange accounts from every [key source](key-sources.md) of the server, metadata only; `source` says which one. Empty for an `API_TOKEN`. Accounts are changed through the `accounts.*` commands (contract 1.12.0) | |
| `GET /api/v2/account/balances` | `Balances` of one wallet: `wallet` as the exchange names it (`spot`, `funding`, `future`, `swap`, `isolated`...), else the wallet of `market`; `wallet=isolated` returns per-pair `pairs` with `borrowed` and `interest` (contract 1.35.0) | `account_id`, `wallet`, `symbol` (only with `wallet=isolated`) |
| `GET /api/v2/account/orders` | `Orders` | `account_id`, `symbol`, `status` (`open` or `all`), `margin_mode` (required with `market=margin`), `since_us`, `limit` |
| `GET /api/v2/account/positions` | `Positions` | `account_id`, `symbols` (comma-separated) |
| `GET /api/v2/account/my-trades` | `MyTrades` | `account_id`, `symbol`, `margin_mode` (required with `market=margin`), `since_us`, `limit` |
| `GET /api/v2/account/leverage-markets` | `LeverageMarkets`: the leverage bounds the exchange publishes per derivatives pair (contract 1.6.0) | `account_id`, `market` (`futures` by default), `market_type` (`swap` or `future`) |
| `GET /api/v2/account/leverages` | `Leverages`: the leverage set for some pairs; with none named, what the provider reports (a batch read, else the open positions' pairs) | `account_id`, `symbols` (comma-separated, up to 50), `refresh` |
| `GET /api/v2/account/transfer-wallets` | `TransferWallets`: the wallets funds can move between | `account_id` |
| `GET /api/v2/account/transfer-balances` | `TransferBalances`: free amounts of one transfer wallet (contract 1.35.0 adds `symbol` for `wallet=isolated`) | `account_id`, `wallet`, `symbol` (required with `wallet=isolated`, refused otherwise) |
| `GET /api/v2/account/ledger` | `Ledger`: balance movements (deposits, withdrawals, transfers, trades, fees, funding), oldest first; empty when the exchange reports none (contract 1.5.0) | `account_id`, `wallet`, `currency`, `since_us`, `limit` |

Account routes need the sign-in of a user: SSO, or an account of this server. The server takes the keys of `account_id` from its [key source](key-sources.md) for the caller, with read access. Keys never reach the browser.

## Stream

`ws(s)://<host>/api/v2/stream`, on the API port. Every message is a JSON object with an `op`; the schemas are `StreamClientMessage` and `StreamServerMessage`.

```text
client                                   server
                                          {op:"hello", server_version, contract_version, connection_id}
{op:"auth", token}                    ->  {op:"authenticated", user_id}
{op:"subscribe", id:"1", channel:{exchange, market, symbol, type, timeframe?, provider?}}
                                      ->  {op:"subscribed", id:"1", topic, provider, transport, interval_ms}
                                          {op:"book_snapshot", topic, seq, data} / {op:"book_delta", topic, data}
                                          {op:"trades" | "candles" | "ticker", topic, data}
                                          {op:"footprint", topic, seq, snapshot, data}
                                          {op:"status", topic, state:"retrying" | "live", provider, retry_in_ms?}
{op:"subscribe", id:"2", channel:{type:"orders", account_id, exchange, market, symbol?}}
                                      ->  {op:"subscribed", id:"2", topic, …}      (signed in)
                                          {op:"orders", topic, snapshot, data:{account_id, orders}}
{op:"resync", topic}                  ->  {op:"book_snapshot", topic, seq, data} or {op:"footprint", …, snapshot:true}
{op:"unsubscribe", topic}             ->  {op:"unsubscribed", topic}
{op:"ping", id?}                      ->  {op:"pong", id?}
{op:"command", id, name, input}       ->  {op:"command:result", id, ok, result | error}
                                          {op:"state:changed", event}      (signed in)
                                          {op:"ui:command", command_id, type, payload}
{op:"ui:result", command_id, ok, error?, data?}
```

- **Sign-in.** A browser cannot set headers on a WebSocket, so the token goes in the `auth` message. Public market data needs none. A paid stream needs an SSO identity; wait for `authenticated` before subscribing to one. A client that renews its token sends `auth` again on the open connection (contract 1.18.0): with a newer token of the same user the server answers `authenticated` and uses it from then on, and the topics stay. A token that is not valid (`UNAUTHORIZED`) or belongs to another user (`CONFLICT`) leaves the earlier sign-in as it was, with `fatal: false`; another user needs a new connection. Only a first sign-in that fails closes the connection, with code 4401.
- **Topics.** `{provider}:{exchange}:{market}:{symbol}:{type}:{timeframe}`, with `auto` when the provider is not pinned. Clients echo topics back and never parse them. The server keeps one upstream source per topic, whatever the number of clients, and stops it when the last one leaves. At most 50 topics per connection.
- **Types.** `ticker`, `orderbook`, `trades` (new trades only, each once), `candles` (new or changed candles; needs `timeframe`), `footprint` (contract 1.19.0; needs a `timeframe` of its own list: `5s`, `15s`, `30s`, `1m`, `5m`).
- **Order books.** The first message is a snapshot with a `seq`; each delta carries the next `seq`, and a level with amount 0 is removed. A client that sees a gap sends `resync`. After a provider switch the server sends a new snapshot. A client joining a live topic gets the current snapshot at once (the latest ticker or candles for those types).
- **Footprint.** The server adds up the public trades of a symbol into bars itself, so a page that opens or reloads gets the bars at once. A level is `[price, bid, ask]`: `bid` is what was sold into the bid, `ask` what was bought from the ask; `price_step` is the distance between levels and can change when the price moves a lot. The first message is a snapshot; each later one carries the next `seq` and only the bars and levels that changed, with their full totals, so a client puts them in place of what it has. After a gap in `seq` it sends `resync`. A bar without trades is missing. `since_us` says from when on the bars are complete.
  - The server starts with the recent trades the exchange lists (often about 1,000, less than a minute on a busy pair) and keeps up to 60 bars of every timeframe from then on. It goes on for 5 minutes after the last viewer left, then forgets them; a restart forgets them too. It keeps at most 50 symbols at once and answers `RATE_LIMITED` to one more.
  - After a break in the feed it reads the recent trades again. A break longer than those cover leaves a hole.
- **Own orders** (contract 1.28.0). The channel `orders` tells of the orders of one exchange account on one market, of every symbol or of the one it names. The first message has `snapshot: true` and holds all open orders. Each later one holds only the orders that changed, whole; an order that ended comes once more with its last status. After a break, or when an order is gone and nobody can say how it ended, `snapshot: true` comes again: put that list in place of what you have.
  - It needs the sign-in of a user, as the account routes do. The server checks every 30 seconds that the user may still read the account; when not, the subscription ends with a fatal `error`.
  - Only the [server in Rust](../server-rs/README.md) streams orders. The Bun server answers `NOT_SUPPORTED`, and so does the Rust one for an account whose exchange has no private stream: ask `GET /api/v2/account/orders` there. A server older than contract 1.28.0 does not know the channel, so look at `contract_version` in `hello` first.
- **Push and pull.** A provider that streams (ccxt pro, the demo venue, remote providers) pushes. One that cannot, or an exchange without the watch method, is polled: trades 1 s, candles 5 s, order book 0.5 s, ticker 10 min. `subscribed` names the transport.
- **Failures.** A failing source fails over to the next provider that serves the topic, then retries with a pause that doubles from 1 s to 60 s (`status` messages). While a stand-in serves a topic, the server tries the better provider again every minute and moves the topic back once it delivers. A symbol nobody lists or a type nobody streams ends the topic with a fatal `error`; when it answers a `subscribe`, it carries the `id` of that request.
- **State events.** `state:changed` carries the item in contract shape: a `Dashboard`, `Widget` or `Group` (as it was before a delete), `{ key, value }` for a setting and `{ widget_id, settings }` for widget settings. `rev` grows per user; drop an event whose `rev` is not above the last one seen. The counter lives in the server's memory and starts again at 1 after a restart, so after every (re)connect a client forgets the last `rev` and reloads the state (`dashboards.list`, `groups.list`, `settings.list`). `origin` is the writer's `connection_id` (stream commands) or `X-Client-Id` (HTTP), so a page can skip its own echo.
- **Origin.** A browser origin outside `ALLOWED_ORIGINS` gets 403 before the upgrade.

## Commands

Every action a page, an agent or a script can take is a command of the catalog in `@profitmaker/types/contract` (`COMMANDS`): dashboards, widgets, groups, user settings, market and account reads, providers, modules, runtime and the live page. Each has a zod input and output, an access level (`read`, `write`, `trade`) and a target (`server`, or `ui` when the open page carries it out).

- `GET /api/v2/commands` lists the catalog with JSON Schemas (also `docs/contracts/v1/commands.json`).
- `POST /api/v2/commands/:name` runs one: the body is the input, the answer is the output. Errors are the usual `{ error }` with a code; `NO_UI_CLIENT` (503) when a `ui` command finds no open page.
- On the stream, `{op:"command", id, name, input}` runs one for a signed-in socket and answers `{op:"command:result", id, ok, result | error}`. The `state:changed` events it causes carry the socket's `connection_id` (from `hello`) as `origin`.

Answers are contract objects (snake_case, `*_ts_us`). The [MCP server](mcp.md) and the [CLI](cli.md) are built from the same catalog. Every signed-in caller has `read` and `write`. `trade` (`orders.place`, `orders.cancel`, `orders.cancelAll`, contract 1.4.0; `orders.place` takes a `time_in_force` of `GTC`, `IOC` or `FOK` since 1.5.0) goes with the sign-in of a user in the terminal page (so do `account.setLeverage` and `account.transfer`, contract 1.6.0): an SSO token, the page token of a local install or, since 1.20.0, a session of an account on this server. An `API_TOKEN` or an agent token cannot trade, and the MCP server does not list trade tools. Instead an agent calls `orders.propose` (contract 1.7.0). The open page shows the order with the agent's note. The owner's Confirm (`orders.confirmProposal`, trade access) places it exactly once, and Reject (`orders.rejectProposal`) drops it. A proposal lives in the server's memory for 10 minutes; once settled it cannot change. For an order the server fetches the account keys with trade access, so a read-only account or share is refused (`FORBIDDEN`), and it sends the order to one provider only: an order is never retried on another provider, where a timeout that hid a success would repeat it. `orders.cancelAll` cancels the open orders of a symbol one by one and reports the ones the exchange refused.

## Providers

The v2 registry sees every provider the server has:

- `builtin`: `ccxt` (live) or `demo` (demo mode);
- `module`: providers from installed modules;
- `remote`: services that answer contract v1 themselves, and [Stream](#stream), which the server translates to it.

It picks by capabilities (exchange, market, data type), then health, then priority (lower wins). Health is kept per provider and exchange: three failures in a row (upstream errors, timeouts, rate limits) put the provider at the end of the queue for 30 s, doubling per further failure up to 5 min. Bad symbols and unsupported requests move on to the next provider without counting against health; rejected credentials stop at once.

### Remote providers

`PROFITMAKER_REMOTE_PROVIDERS` names a JSON file with an array of remote providers. The server reads it at start; a bad file stops the start. Demo mode ignores it. In Docker, `docker-compose.prod.yml` mounts the folder `providers` next to it at `/run/providers`: put the file and its key files there, owned by uid 1000 with mode 600.

```json
[
  {
    "id": "stream",
    "display_name": "Stream",
    "url": "https://stream.example.com",
    "token_file": "/run/secrets/stream-token",
    "priority": 50,
    "timeout_ms": 10000,
    "capabilities": {
      "exchanges": ["binance", "bybit"],
      "markets": ["spot", "futures"],
      "data": {
        "orderbook": { "fetch": true, "stream": "push" },
        "trades": { "fetch": true, "stream": "push" }
      },
      "trading": false
    }
  }
]
```

The server asks `<url>/api/v2/market/*` with `Authorization: Bearer <token from token_file>` and streams from `<url>/api/v2/stream`. Every answer is checked against the contract; one outside it counts as an upstream failure. Another Profitmaker server works as a remote provider as it is.

### Stream

[Stream](https://stream.marketmaker.cc) delivers live trades and order books over NATS. An entry with `"kind": "stream"` in the same file connects the server to it:

```json
[
  {
    "kind": "stream",
    "id": "stream",
    "display_name": "MarketMaker Stream",
    "url": "tls://sg.stream.marketmaker.cc:4222",
    "token_file": "/run/providers/stream-token",
    "priority": 50,
    "instruments": [
      { "exchange": "bybit", "market": "spot", "symbols": ["BTC/USDT", "ETH/USDT", "SOL/USDT"] },
      { "exchange": "gate", "market": "spot", "symbols": ["BTC/USDT", "ETH/USDT", "SOL/USDT"] }
    ]
  }
]
```

- **Key.** `token_file` holds an API key of auth.marketmaker.cc with access to the service `stream`. The server reads it at start and never logs it. Use a `tls://` address for a broker on the internet: the key goes over that connection.
- **Instruments.** Stream does not list its markets, so the file names them: Bybit and Gate, spot pairs. A market the key does not open ends with `NOT_SUPPORTED`, and the topic goes to the next provider.
- **What it serves.** Live `trades`, `orderbook` (50 levels) and `candles`. It answers no single requests: history, tickers and order books over HTTP stay with the other providers.
- **Candles.** Stream has no candles, so the server builds the open one from trades. The exchange's own candles, read from another provider at the start, after a gap and 3 s after each close, correct it.
- **One connection.** All topics share it. It opens with the first topic and closes 30 s after the last one, and each feed is subscribed only while somebody watches it, because Stream bills by subscription time.
- **Reconnects.** The server reconnects by itself, reads the current book again and asks for the trades it missed. When the broker stays away for 10 s, the topic counts as failed: it goes to the next provider, or waits when the client pinned this one.
- **Time.** `ts_us` is the exchange's time. `ts_precision` says `ms` where the exchange gives whole milliseconds.
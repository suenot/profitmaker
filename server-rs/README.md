# Profitmaker server in Rust

The terminal API of [packages/server](../packages/server) written again in Rust, to use less memory and CPU: 65 MB against 643 MB with eight real exchanges open, see [the measurements](../docs/server-load.md). Both servers speak the same contract, so the web client, the CLI and agents do not notice which one answers.

It is not finished, and nothing runs on it yet. The plan is in [#380](https://github.com/suenot/profitmaker/issues/380).

| Part | State |
|---|---|
| `GET /health`, `GET /api/runtime` | works |
| Sign-in with a token of auth.marketmaker.cc, `API_TOKEN` | works |
| Sign-in with an email and a password, registration, the limit on failed sign-ins | works |
| `GET /api/v2/providers`, `GET /api/v2/market/*` and the same commands, demo market | works |
| `/api/v2/stream` | works; it runs the commands that the HTTP routes run, and tells a signed-in page of its own orders |
| Market data of 24 real exchanges, see [below](#exchanges) | works |
| The other 80 exchanges of ccxt: market data, streams, accounts, orders, in [a process of their own](#exchanges-through-ccxt) | works |
| Dashboards, widgets, groups, settings; the changes that open pages hear of; commands to an open page | works |
| Exchange accounts: list, add, change, remove, share; the key sources `auth`, `db` and `env` | works |
| What an account holds: balances, positions, orders, own trades, leverage | works |
| The ledger of an account | works, on the 24 exchanges [through ccxt](#account-data-of-the-24-exchanges) |
| Placing and canceling orders, setting leverage | works |
| Moving funds between wallets | works, on the 24 exchanges [through ccxt](#account-data-of-the-24-exchanges) |
| Orders that an agent proposes and the person confirms in the terminal page | works, for the accounts that can trade |
| Conditional orders: take profit, stop loss, trailing stop, trigger, with steps in time and groups | works |
| Permission for a conditional order to fire while its owner is signed out | works |
| Modules: the list, the store, their files and routes, in [a process of their own](#modules) | works |
| Modules that bring market data or accounts ([provider modules](#modules)) | works |
| Local mode, and with it the tokens of agents and the key sources `keychain` and `keybook` | later |

What the contract has and this server does not serve yet answers `NOT_SUPPORTED`.

## Run

```bash
cd server-rs
PROFITMAKER_DEMO=1 DATABASE_URL=file:/tmp/pm.sqlite API_TOKEN=dev cargo run --release
curl -H 'Authorization: Bearer dev' 'http://127.0.0.1:3001/api/v2/market/ticker?exchange=binance&symbol=BTC/USDT'
```

The settings are those of the Bun server, see [configuration](../docs/configuration.md). The differences:

- The database is SQLite: `DATABASE_URL=file:<path>`. The tables and migrations are those of `packages/server/drizzle-sqlite`, so both servers can open the same file.
- `PROFITMAKER_MODE=local` is refused for now, and so are `keychain` and `keybook` in `KEY_SOURCES`.
- After a change of `KEYS_MASTER_KEY`, `profitmaker-server keys:rotate` encrypts the saved accounts with the new key. The format is the one of the Bun server, so nobody enters a key again.
- `TOKIO_WORKER_THREADS` sets the number of threads that serve requests. The default is 2.

Without `PROFITMAKER_DEMO` the server reads real exchanges. Market data needs no keys. For modules and for [exchanges through ccxt](#exchanges-through-ccxt) `bun` must be on the `PATH` and the packages of this repository installed.

## Modules

Modules are JavaScript, so a Bun process runs them: `packages/server/src/host.ts`, with the module manager of the Bun server. It starts with the server, so that modules with a job begin to work, and stops after two minutes in which nothing used it. The next request to a module starts it again. A server without modules does not start it.

- **The process listens on the loopback only** and answers nobody but the server that started it: every request carries a token made for this one run, which the process gets through its input.
- **Identity stays in Rust.** The server takes the credentials off a request before it passes it on, and adds the id of the signed-in person. Roles are not passed on.
- **The right to change modules is checked in Rust.** The process accepts such a change only in a call that the server makes itself, so no path below the address of a module leads to it.
- **The list and the files for the page are read from the disk,** so opening the terminal starts no Bun.
- **After a crash the next request starts it again;** after several in a row there is a pause that grows.
- **A module can bring an exchange.** The process tells the server which providers its modules registered, and again when that changes. The server keeps the list, so only a request for the data or an account of such an exchange starts the process. An open stream keeps it running. When the process does not start or does not tell its providers, the server tries again by itself, first after a second and then less and less often. A provider of a module gets the keys of the accounts on its own exchanges only, each in the body of the request that needs them.

The settings are `MODULES_DIR`, `PROFITMAKER_HOST_ENTRY`, `PROFITMAKER_HOST_IDLE_SECONDS` and `PROFITMAKER_MODULES_ENV`. What a module may expect is in [its guide](../docs/modules.md#in-the-rust-server).

## Exchanges

The provider `tradersdk` reads them through the library [tradersdk](https://github.com/suenot/tradersdk): Binance, BingX, Bitfinex, bitFlyer, Bitget, Bithumb, Bybit, Crypto.com, Deribit, Gate, Gemini, HTX, Hyperliquid, Kraken, KuCoin, LBank, MEXC, OKX, Ourbit, Phemex, Upbit, WEEX, WhiteBIT and XT. Bithumb and Upbit have no futures, bitFlyer has no candles. The ids `gateio`, `huobi`, `binanceusdm`, `krakenfutures` and `kucoinfutures` work too.

Trades and order books come over the WebSocket of the exchange; tickers and candles are read again at an interval. An adapter is made when somebody first asks for its exchange, and a stream closes when nobody follows it.

What differs from the ccxt provider of the Bun server:

- **Amounts are in the base coin,** on inverse contracts in the quote currency, and `contract_size` is 1. ccxt counts contracts.
- **Some candles are put together from shorter ones:** 1M always, and 3m, 2h, 4h, 6h and 12h where the exchange lacks them or counts them from another hour than midnight UTC. One answer uses up to 1500 of the shorter ones, so it can hold fewer candles than `limit`: 375 of 4h, 250 of 6h, 49 of 1M. With `since_us` the answer is complete and may take longer.
- **1d candles start where the exchange starts its day:** at 08:00 UTC on Deribit, at 15:00 UTC on Bithumb, at 16:00 UTC on HTX and LBank spot.
- **`price_step` is empty where the step depends on the price:** Upbit, Bithumb, Bitfinex and Hyperliquid.
- A ticker has no `bid_size` and `ask_size`.

When an exchange refuses a call, the client gets a fixed text and the log has the reason.

### Exchanges through ccxt

The provider `ccxt` serves every exchange that ccxt knows and the library does not. The two never share the prices, orders and positions of an exchange: they count amounts in different units, so one cannot stand in for the other.

ccxt is JavaScript, so it runs in a Bun process: `packages/server/src/host.ts exchanges`, with the code that the Bun server uses. It is not the process of the [modules](#modules), so the keys of an exchange account never enter a process where the code of a module runs. The rules are the same: it listens on the loopback only, answers nobody but the server, starts with the first request and stops after two minutes without one. An open stream keeps it running. The process takes 155 to 170 MB, the first answer comes a second later than the next ones.

- **The list of exchanges starts nothing.** It is in `ccxt-exchanges.json`, with what ccxt can do for an account on each of them and which credentials it needs that an account here has no field for. A test of the Bun server compares the file with the installed ccxt. `accounts.create` refuses an exchange that needs such credentials, as the Bun server does ([#466](https://github.com/suenot/profitmaker/issues/466)).
- **Its environment has no keys and tokens:** neither those of the server nor any other variable whose name ends in `_KEY`, `_SECRET`, `_TOKEN` or `_PASSWORD`. The keys of an account come with each request that needs them.
- **Orders go over REST,** as in the Bun server ([#444](https://github.com/suenot/profitmaker/issues/444)). An order whose answer is lost is looked for by its client order id on exchanges that have one, and not sent again.
- **Amounts of futures are in contracts,** and `contract_size` tells how much one is.

#### Account data of the 24 exchanges

The library has no ledgers and no transfers between wallets, and it knows the leverage of contracts with a position only. The provider `ccxt-accounts` reads these three through the same process, and nothing else: prices, orders and positions of the 24 exchanges never start it.

- **Not every exchange has them in ccxt.** What is missing there is answered without a start: `NOT_SUPPORTED` for a ledger, `supported: false` for the wallets, and for the leverage the library steps in with the contracts that have a position.
- **A transfer is sent once.** When its answer is lost, the error says `outcome: "unknown"`, and the person has to look at the balances.

### Accounts

Every read of an account is one signed request at the moment somebody asks. What differs from the Bun server:

- **Ledgers, transfers and the leverage of contracts without a position** come [through ccxt](#account-data-of-the-24-exchanges).
- **Some exchanges list orders and trades of one symbol at a time.** Without a symbol the answer is `BAD_REQUEST`, and its message says so.
- **`account.orders` with `status: all` asks twice:** for the open orders, then for the finished ones. An order that ends in between is in the answer once.

The adapter that signs for an account stays in memory for seven minutes after its last use, at most 32 of them. An account with a conditional order that waits counts as used. Keys that a sign-in service gives out are kept for a minute.

### Orders

- **An order is sent once, to one provider.** When the provider fails, no other one is asked.
- **What was started is finished.** The server places or cancels an order to the end even if the client is gone.
- **A conditional order is sent once, also across a restart.** When the server stops while an order is on its way, the next start looks for it on the exchange by its client order id. It becomes `placed` if the exchange has it, and `failed` with an explanation if not. It is not sent again.
- **Of a group, one order is on its way at a time.** The others wait for its result: they are canceled when it is placed, and stay on guard when it fails.
- **An order whose answer is lost is looked for, not sent again.** When an exchange is silent for five seconds, the server asks for the order by its client order id and listens for it in the private stream of the account. If it does not find the order, the error says `outcome: "unknown"` and is not retryable: the order may be there.
- **A proposal is decided once.** It waits ten minutes for the person, in the memory of the process: a restart forgets it. A second confirmation places nothing.

On real exchanges:

- **Orders go over the WebSocket of the exchange first:** on Binance, Bitfinex, Bitget, Bybit, Crypto.com, Deribit, Gate, Gemini, HTX, Hyperliquid, Kraken, KuCoin, OKX and WhiteBIT. The connection opens when somebody reads the orders or positions of an account and when a conditional order begins to wait. It comes back by itself after a break. While it is closed, orders go over REST, but Kraken futures and market orders on Gemini are refused then. The other exchanges take orders over REST only, and so do Bitget, KuCoin and OKX for trigger orders and for orders with a take profit or a stop loss.
- **What an exchange does not have is refused before anything is sent.** The answer is `NOT_SUPPORTED` and says what is missing: a type of order, a trigger, a take profit in the same order, a time in force.
- **Every order has a client order id,** the one of the caller or one that the server makes. bitFlyer keeps no such ids, so an order without an answer cannot be looked for there.
- **A take profit or a stop loss that the exchange did not take is missing in the answer.** This happens on Hyperliquid, which gets them as separate orders. The log has the reason.
- **Leverage is a whole number,** and it is set for one symbol after another. Bitfinex, Crypto.com, Deribit, Gemini and WhiteBIT have no such setting.
- **On KuCoin, Bitfinex and coin-margined HTX an order names its leverage,** see [the table](../docs/api-v2.md#http). An order without one goes with the default of the exchange. On isolated margin KuCoin uses what `account.setLeverage` set, while the connection of the account is open.
- **Open orders come from the private stream of the account.** All the exchanges push them; WEEX does so for futures only. The server reads the list once over REST, then applies what the stream tells, so a fill shows without another request to the exchange. A page that subscribed to its [own orders](../docs/api-v2.md#stream) hears of the change at once. The list is read again when it is older than ten seconds, after a break of the stream, and after an own order or cancel that the stream has not confirmed.
- **Trigger orders may show up to ten seconds late.** Some exchanges do not push them, OKX among them.
- **Without the stream, open orders are read over REST** at every request. If the stream does not open or ends, the server tries again after 30 seconds; it does not try again with keys that the exchange refused. A page then gets `NOT_SUPPORTED` for its subscription and asks for the list, as it does with the Bun server. Finished orders, own trades and positions are always read over REST.
- **Orders on KuCoin name your broker** when `KUCOIN_BROKER_{SPOT,FUTURES}_{PARTNER,KEY,NAME}` are set, as in the Bun server. A market needs all three values: with a part of them the server does not start. KuCoin does not document the signature for orders over the WebSocket, so that part is not verified with a real broker.

## Test

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --release
cd ../packages/contract-tests
CONTRACT_SERVER_CMD=server-rs/target/release/profitmaker-server bun run test runtime auth market stream state page keys storage accounts trading conditional modules exchanges providers
```

The [contract tests](../packages/contract-tests/README.md) decide whether an answer is right. The group `storage` opens one database file with this server and with the Bun server in turn.

## Where things are

| Path | What |
|---|---|
| `.cargo/config.toml` | the settings of jemalloc, the allocator on Linux |
| `build.rs` | embeds the command catalog of `docs/contracts/v1`, the migrations and the release version |
| `src/contract` | the types of the contract |
| `src/commands` | the commands; the input is checked against the catalog |
| `src/http` | routes, the access gate, error answers |
| `src/market` | the choice of a provider, its health, the switch to the next one |
| `src/stream` | live topics: one upstream for all followers of a topic, order book deltas, footprints, the switch to another provider; the open pages of a person |
| `src/order_feed` | the own orders of an account for one page: the open ones first, then each change |
| `src/providers` | the providers: the demo market, `tradersdk` and `ccxt`, the real exchanges, and `ccxt-accounts`, what the library does not read about an account |
| `src/host` | a Bun process that runs on demand: its start and stop, its token, what of the environment it gets |
| `src/modules` | the installed modules, their files, the way of a request to them |
| `src/demo` | the invented market and its paper accounts |
| `src/sso.rs`, `src/sign_in.rs` | sign-in with a token of auth.marketmaker.cc; passwords and the limit on failed sign-ins |
| `src/keys` | where exchange keys are kept: auth.marketmaker.cc, the database, the settings; how they are encrypted, who used them |
| `src/exchange_ids.rs` | the other names of an exchange, such as `binanceusdm` for `binance` |
| `src/proposals.rs` | orders that wait for the decision of a person |
| `src/secret.rs` | the type of a key, a password or a token: it is never printed and no answer can hold it |
| `src/db` | stored data |

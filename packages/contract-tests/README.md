# Contract tests

Black-box tests of the Profitmaker server. They speak HTTP and WebSocket only, so the same suite runs against the Bun server of this repository and against any other server that promises the same contract.

Every answer is parsed with the schemas of `@profitmaker/types/contract`. On top of the shape the tests check what the schemas cannot say: order books are best first, deltas follow each other without a gap, a stranger cannot read your dashboards, an access token cannot trade.

## Run

```bash
cd packages/contract-tests
bun run test                  # everything
bun run test market stream    # only these groups
```

A group is a file in `test/`: `runtime`, `auth`, `market`, `state`, `page`, `keys`, `accounts`, `trading`, `conditional`, `modules`, `modules-host`, `exchanges`, `exchanges-host`, `providers`, `providers-host`, `stream`, `storage`, `local`. The argument is a part of a file name, so `modules` runs both groups of modules.

Without settings the suite starts the server from source by itself: demo mode, a fresh SQLite file, a stand-in for the sign-in service, and no way to the internet.

The group `exchanges` runs the server without demo mode. Its exchange is `binanceus` of ccxt, whose methods are replaced by [a made-up exchange](../server/src/testing/fakeExchange.ts), so everything between the contract and ccxt is the real code and no order leaves the machine.

The group `providers` runs without demo mode too. Its exchange, `mockex`, comes from a module that the test installs from a package registry of its own.

## Another server

**Let the suite start it.** `CONTRACT_SERVER_CMD` is the command, run from the root of the repository. The server gets its settings from the environment, the same ones as the Bun server (`PORT`, `DATABASE_URL`, `PROFITMAKER_DEMO` and so on; the list is in `src/server.ts`), and must answer `GET /health` within a minute.

```bash
CONTRACT_SERVER_CMD="server-rs/target/release/profitmaker-server" bun run test runtime auth market stream state page keys storage accounts trading conditional modules exchanges providers
```

The group `storage` needs this variable: it opens one database file with that server and with the Bun server in turn. The groups `modules-host`, `exchanges-host` and `providers-host` need it too: they look at the processes that the Rust server runs for modules and for ccxt.

**Point it at a running server.** The groups `auth`, `keys` and `local` are skipped then: they use up the sign-in limit, add exchange accounts and need a server with other settings.

| Variable | Meaning |
|---|---|
| `CONTRACT_URL` | Address of the server, for example `http://127.0.0.1:3001` |
| `CONTRACT_API_TOKEN` | `API_TOKEN` of that server |
| `CONTRACT_USER_TOKEN` | Sign-in token of a user |
| `CONTRACT_OTHER_USER_TOKEN` | Sign-in token of another user |

Only a server in demo mode will do. The tests place orders, move money between wallets and delete what they made, and both users need a paper account on Binance.

## Load

`bun run load` puts the same load on a server and prints its memory, CPU time and answer times: 200 people with live topics open and 50 HTTP reads a second. `CONTRACT_SERVER_CMD` chooses the server, as for the tests.

```bash
bun run load --clients 80 --requests 2 --seconds 60 --real okx,kraken
```

The flags, the numbers and what they mean are in [Server load](../../docs/server-load.md).

## Add a test

- Use the helpers of `src/client.ts`: `get` parses an answer, `run` runs a command, `refused` expects an error code, `StreamClient` listens to the stream.
- Check rules, not the numbers of the demo market: another server may bring other prices.
- Make what the test needs and do not count on an empty server: the suite must pass twice in a row.

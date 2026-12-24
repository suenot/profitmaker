# Profitmaker server in Rust

The terminal API of [packages/server](../packages/server) written again in Rust, to use less memory and CPU. Both servers speak the same contract, so the web client, the CLI and agents do not notice which one answers.

It is not finished, and nothing runs on it yet. The plan is in [#380](https://github.com/suenot/profitmaker/issues/380).

| Part | State |
|---|---|
| `GET /health`, `GET /api/runtime` | works |
| Sign-in with a token of auth.marketmaker.cc, `API_TOKEN` | works |
| `GET /api/v2/providers`, `GET /api/v2/market/*` and the same commands, demo market | works, without footprints |
| `/api/v2/stream` | next (#395) |
| Real exchanges | next (#395) |
| Dashboards, accounts, orders, modules, local mode | later |

What the contract has and this server does not serve yet answers `NOT_SUPPORTED`.

## Run

```bash
cd server-rs
PROFITMAKER_DEMO=1 DATABASE_URL=file:/tmp/pm.sqlite API_TOKEN=dev cargo run --release
curl -H 'Authorization: Bearer dev' 'http://127.0.0.1:3001/api/v2/market/ticker?exchange=binance&symbol=BTC/USDT'
```

The settings are those of the Bun server, see [configuration](../docs/configuration.md). The differences:

- The database is SQLite: `DATABASE_URL=file:<path>`. The tables and migrations are those of `packages/server/drizzle-sqlite`, so both servers can open the same file.
- `PROFITMAKER_DEMO=1` is required for now, and `PROFITMAKER_MODE=local` is refused.
- `TOKIO_WORKER_THREADS` sets the number of threads that serve requests. The default is 2.

## Test

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --release
cd ../packages/contract-tests
CONTRACT_SERVER_CMD=server-rs/target/release/profitmaker-server bun run test runtime market
```

The [contract tests](../packages/contract-tests/README.md) decide whether an answer is right. Two of them fail until the stream is here: the footprint in `market` and `stream_v2` in `runtime`.

## Where things are

| Path | What |
|---|---|
| `build.rs` | embeds the command catalog of `docs/contracts/v1`, the migrations and the release version |
| `src/contract` | the types of the contract |
| `src/commands` | the commands; the input is checked against the catalog |
| `src/http` | routes, the access gate, error answers |
| `src/market` | the choice of a provider, its health, the switch to the next one |
| `src/providers` | the providers |
| `src/demo` | the invented market |
| `src/sso.rs`, `src/db` | sign-in and stored data |

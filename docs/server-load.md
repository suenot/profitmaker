# What the server costs: Bun and Rust under the same load

**Short answer: with eight real exchanges open, the Bun server held 658 MB of memory and the server in Rust 81 MB.** On the demo market, where both send about the same, it was 161 MB against 20 MB, and the Rust server used about a third of the CPU time.

The [Rust server](../server-rs/README.md) is not finished: it has market data and the live stream, and no accounts, orders or modules yet. These numbers compare the part that both have. The plan is in [#380](https://github.com/suenot/profitmaker/issues/380).

## Demo market

200 people, each with the ticker, order book, trades and 1m candles of one of eight instruments, and 50 HTTP reads a second. Both servers send about the same here, so the rows compare directly.

| | Rust | Bun |
|---|---|---|
| Memory before anybody connects | 12 MB | 134 MB |
| Memory under load, mean | 20 MB | 161 MB |
| Memory under load, highest | 20 MB | 177 MB |
| CPU, share of one core | 3.8% | 10.4% |
| Messages sent, per second | 1,421 | 1,430 |
| Data sent, per second | 5.0 MB | 4.6 MB |
| HTTP answer, median | 0.5 ms | 0.7 ms |
| HTTP answer, slowest 1% | from 2.7 ms | from 8.2 ms |

## Eight real exchanges

80 people on BTC and ETH, spot and futures, of OKX, Kraken (spot only), KuCoin, Gate, Bitget, MEXC, HTX and BingX, and 2 HTTP reads a second. Public data only.

| | Rust | Bun |
|---|---|---|
| Memory before anybody connects | 12 MB | 132 MB |
| Memory under load, mean | 81 MB | 658 MB |
| Memory under load, highest | 82 MB | 757 MB |
| CPU, share of one core | 6.8% | 24.8% |
| Messages sent, per second | 1,231 | 3,755 |
| Data sent, per second | 0.6 MB | 1.1 MB |
| HTTP answer, median | 140 ms | 399 ms |
| HTTP answer, slowest 1% | from 0.8 s | from 10.7 s |

**The CPU rows are not a like-for-like comparison here.** The Bun server sent three times as many messages. One reason is known: the Rust server reads tickers again at an interval, while the Bun server follows the ticker streams of ccxt. The Rust server also sends an order book at most every 50 ms. The market also moves between two runs, so messages and CPU change from run to run. Memory changes less: in an earlier run on the same day the Bun server held 661 MB, 887 MB at the highest.

Most of what the Rust server keeps in memory is the lists of instruments, thousands per exchange: they say what can be traded and with which price step.

## How it was measured

- On 2026-12-25, on a GitHub Actions machine with Linux (`ubuntu-latest`), both servers one after the other on the same machine. Bun 1.4.5 with ccxt 4.5.99; the Rust server is a release build.
- Each server ran as one process with a new SQLite file and `NODE_ENV=production`. The clients ran on the same machine and are not in the numbers.
- Memory is the resident memory of the server process, read every second for 60 seconds. CPU is the time the process used in those 60 seconds. Counting starts 5 seconds after the clients connect, 30 seconds with real exchanges.
- Binance and Bybit are not in the list: they refuse the addresses of GitHub's machines.
- No HTTP read failed and no connection was lost. In the run with real exchanges the Bun server had confirmed 118 of the 120 topics by the end, the Rust server all of them.

**The Rust server uses jemalloc on Linux.** An exchange sends its list of instruments as several megabytes of JSON, and the allocator of the system keeps that room after the list is parsed. The same load took 144 MB with it and 80 MB with jemalloc. The settings are in `server-rs/.cargo/config.toml`. On macOS the server uses the allocator of the system, so it shows more memory there.

## Measure it yourself

```bash
(cd server-rs && cargo build --release)
cd packages/contract-tests

bun run load                                                        # the Bun server
CONTRACT_SERVER_CMD=server-rs/target/release/profitmaker-server bun run load
```

| Flag | Meaning | Default |
|---|---|---|
| `--clients` | People with live topics open | 200 |
| `--requests` | HTTP reads a second | 50 |
| `--seconds` | How long to measure | 30 |
| `--real okx,kraken` | Real exchanges instead of the demo market | demo market |

With real exchanges keep `--requests` low: the exchanges limit how often one address may ask.

The same on Linux, on GitHub: `gh workflow run load.yml -f real=okx,kraken`. The numbers are in the summary of the run.

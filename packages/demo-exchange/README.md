# @profitmaker/demo-exchange

An invented exchange: market data that is the same on every run, and a paper account. The Profitmaker server serves it as the `demo` provider, so tests, end-to-end runs, the demo mode and the public demo build all see one market without a real exchange or real money.

## What it gives

- **The same data on every run.** Prices, order books, trades and candles are pure functions of the seed, the exchange id, the symbol and the time. Two servers with the same seed show the same market, and closed candles never change.
- **News.** `demoNews()` gives invented headlines that name coins, one every 20 minutes, with the time each was published and first seen. They name no real company or person and link to `example.com`.
- **Signals.** `demoSignals()` gives nine invented daily rules on US tickers: where each stands after the last close the days it was confirmed or cancelled on, and the result of a test (none passes). They say nothing about the tickers they name.
- **Any symbol.** Spot (`BTC/USDT`, `ETH/BTC`), perpetuals (`BTC/USDT:USDT`) and quarterly futures (`BTC/USDT:USDT-YYMMDD`) work for any base and quote. `listedSymbols()` names a default set of 21 markets. An unknown coin gets a price picked by its name hash, between $0.01 and $1,000.
- **Time in microseconds.** Every timestamp is an integer in µs (`tsUs`). A frozen clock pins "now" for tests and screenshots.
- **A paper account per credential.** Deposits, transfers between the spot, funding and futures wallets, market and limit orders (GTC, IOC, FOK, post-only, reduce-only), maker and taker fees, positions with leverage, and a ledger. An order can carry its own `leverage`, as on KuCoin: it becomes that of the contract, unless the order only reduces. A resting limit order fills as maker when the invented market reaches its price. A trigger order (`triggerPrice`, `triggerDirection` above or below) waits off the book until the bid rises to it or the ask falls to it, on the same whole second however often the account is read, then goes out as its type; funds are checked then. An entry can carry `takeProfitPrice` and `stopLossPrice`: once it fills, they become reduce-only (contracts) trigger orders for what filled, and the first to fire cancels the other. Errors carry ccxt class names (`InsufficientFunds`, `InvalidOrder`, `OrderNotFound`, ...). An account stays bounded in memory: it keeps the 500 orders that closed last and its last 500 trades, ledger entries and transfers, and allows at most 200 open orders and 200 symbols. On a live clock ids count up from the wall clock at start, so a restarted venue does not repeat them unless the clock was set back; on a frozen clock they start from `ID_BASE`, so a run repeats exactly, ids included. `idBase` sets another start.

## Usage

```ts
import { DemoVenue, frozenClock, parseClockSetting } from '@profitmaker/demo-exchange';

const venue = new DemoVenue({ seed: 42 }); // real clock, 14 days of seeded account history
const feed = venue.marketData('binance');
feed.ticker('BTC/USDT');
feed.ohlcv('BTC/USDT:USDT', '1h', { limit: 48 });

const account = venue.account('binance', apiKey); // the key is hashed, never stored
account.createOrder({ symbol: 'BTC/USDT', type: 'limit', side: 'buy', amount: 0.01, price: 90_000 });

// Pinned time and ids for tests: every read and every order happens at this moment.
const pinned = new DemoVenue({ clock: frozenClock(parseClockSetting('2026-12-18T12:00:00Z')!) });
```

## Model

- **Price.** The log USD price of a coin is its reference price plus value noise: 12 octaves with periods of 15 s × 4^k and amplitudes that grow like a random walk, so daily moves are about 3%. Half of every move is a market factor shared by all coins. Each exchange adds a small basis, a perpetual a premium that drives its funding rate, and a quarterly future a basis that shrinks to expiry.
- **Order book.** Rebuilt every 250 ms around the mid price, snapped to the market's tick and step.
- **Trades.** Generated in 1 s slots with stable ids, so a later read returns the same trades.
- **Funding.** Every 8 hours.

## Not modeled

Funding payments, liquidations, settlement at expiry, partial fills, the account's own effect on the book, withdrawals.

## Checks

```sh
bun test
bun run typecheck
```

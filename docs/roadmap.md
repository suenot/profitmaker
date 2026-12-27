# Roadmap

What is planned and not built yet. What exists is in the [README](../README.md)
and the [docs index](README.md), what changed and when is in the
[changelog](../CHANGELOG.md), and work that is already specified is in the
[GitHub issues](https://github.com/suenot/profitmaker/issues).

## Running a server

- [ ] Rate limits per address and per token
- [ ] Structured logs
- [ ] Prometheus metrics: request latency, cache hits, live subscriptions
- [ ] The state of exchange connections in the health check

## Features

### Terminal API in Rust
Tracked in [#380](https://github.com/suenot/profitmaker/issues/380) and built in [server-rs](../server-rs/README.md).

- [ ] Rewrite the terminal HTTP and WebSocket API in Rust for minimal CPU and memory use on small edge hosts
- [ ] Provider modules and local mode (`PROFITMAKER_MODE=local`, `keychain`, `keybook`) in the Rust server
- [ ] Aggregated order books across exchanges
- [ ] Time-series storage for historical candles/trades

### Backtesting Engine
- [ ] AI-powered backtesting engine
- [ ] Strategy editor with visual builder
- [ ] Historical data replay mode

### Portfolio Management
- [ ] Multi-exchange portfolio aggregation
- [ ] PnL tracking and analytics
- [ ] Tax reporting helpers
- [ ] Risk metrics (VaR, Sharpe, drawdown)

### Bot Framework
- [ ] Visual bot builder (drag-and-drop strategy blocks)
- [ ] Algorithmic trading strategies
- [ ] Paper trading mode
- [ ] Bot performance monitoring

### Metrics Engine
- [ ] Custom indicator builder
- [ ] Cross-exchange arbitrage detection
- [ ] Whale alert / large order detection
- [ ] Funding rate monitoring

### Platform

- [ ] Interface languages other than English
- [ ] DEX support (Uniswap, SushiSwap and others)
- [ ] A layout for phones
- [ ] Commands for an agent to write and publish a module, beyond installing one

## Data

- [ ] A MarketMaker.cc data provider and premium analytics
- [ ] Managed hosting with Profitmaker already installed
- [ ] Providers described by a JSON schema, without a module

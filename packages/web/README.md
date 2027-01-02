# @profitmaker/web

The Profitmaker terminal, a SolidJS 2 app. terminal.marketmaker.cc serves it
(Vercel builds it, `vercel.json`). It replaced a React client in 3.50.0; the
records of that port are in `docs/port-solid/` (parity table, performance,
stack).

```sh
bun run dev        # http://localhost:5173, talks to the server at VITE_SERVER_URL or localhost:3001
bun run build      # dist/
bun run test       # vitest (jsdom, fake-indexeddb)
bun run typecheck  # bun check
```

## How it talks to the server

The page knows one server: the Profitmaker server, which picks the data
providers. It reads `GET /api/runtime` first; a server on another contract
major asks the page to reload. Every state change is a command of the catalog
(`@profitmaker/types/contract`, `POST /api/v2/commands/:name`). The page
imports contract types only (`import type`), so zod is not in its bundle.

## Shell

`src/app/App.tsx` puts it together: the server gate (`shell/BackendGate.tsx`), the top bar with dashboard tabs, notifications, the appearance menu and the sign-in chip (`shell/TabNavigation.tsx`), the work area with the widget windows, the collapsed strip, the add-widget menu and the status bar (`shell/Terminal.tsx`), and two panels that load on first open (appearance, notification history). A widget's body loads with its first window.

A browser with no saved dashboards or groups starts with the defaults of `src/state/defaults.ts`: the "Main Dashboard" with Balance, Place Order, Chart and Transaction History, the transparent group with a public instrument and seven color groups. An empty server gets them once (live sync, below).

## Windows

`src/windows/WidgetFrame.tsx` is the window of a widget. The rules (snap, limits, layers) are `@profitmaker/wm-core`'s; `src/windows/frames.ts` adapts the contract's widget to it.

- Drag by the header (not while maximized or collapsed), resize from eight handles, snap at 8 px to the work area and to the other widgets that are not collapsed, stay inside the work area.
- Collapse into the strip at the bottom (`windows/CollapsedZone.tsx`; a chip expands its widget), maximize over the window (local, z-index 10001) and restore.
- Rename on double click: Enter or leaving the field saves, an empty title goes back to the default one, Escape cancels.
- The title hides when the widget's group has an account, exchange, market and pair. Header buttons: group selector, instrument, settings, collapse, maximize, close. A click raises the widget; right click opens the add-widget menu.
- The group selector opens the group menu (`windows/GroupMenu.tsx`): pick a group, clear a configured one; accounts show by name. The instrument button opens the picker (`windows/InstrumentPicker.tsx`, rules in `windows/instruments.ts`): the symbols of spot, margin and futures of the user's account exchanges, the group's exchange and public exchanges a query names, from API v2 (`market.exchanges`, `market.symbols`), loaded once per page; the choice goes to the widget's group. The user's accounts come from `accounts.list` when the stream signs in (`bus.accounts()`).
- Each body has its own error boundary; a type no build provides shows a placeholder with a remove button.
- The settings button opens the settings drawer (`widgets/SettingsDrawer.tsx`, loaded on the first open).

Speed: `src/windows/pointer.ts` follows the pointer from its pointerdown (moves read on the window, the pointer captured on its first move, at most one update per animation frame). During a drag only the frame's `transform` changes; during a resize its rect. The store, and through the bus the server, get the frame once, when the pointer goes up, and the body does not re-render. The backdrop blur is off while a window moves. `bun run e2e -- perf` measures it and fails when a move writes to the DOM outside the window (`docs/port-solid/perf.md`).

Themes come from the themes catalog (themes.marketmaker.cc, kind `terminal`): `vite/themesPlugin.ts` reads it at build time and bundles the terminal themes, so the page paints without a request to another origin and works offline in the local install. `src/styles.css` maps the catalog variables to the Tailwind tokens (`terminal-*`, `brand`), and the viewer's choices (accent, price colors, corners, font, size, texture) are data attributes on `<html>`.

## Widgets

`src/widgets/catalog.ts` lists the built-in types (the add menu, the Module Store); `src/widgets/registry.ts` says how each is drawn. A widget has a body, optionally a settings panel and header buttons; body and settings load on first use, one build chunk each. A saved widget of a type this build does not have draws a placeholder with a remove button. A test keeps the two lists equal.

- A body gets a `WidgetEnv` (`widgets/env.ts`): the widget, its group (its own, else the selected one, else the transparent one), the group's instrument (a memo that changes only when exchange, market or pair do), the theme's look, the DataClient, the bus, the prefs, `setConfig`, the shared trading hotkeys and `notify` (a notice in the terminal's notifications). `widgets/account.ts` gives a body an account handle (own orders, positions, fills) the way `widgets/market.ts` gives a market one.
- Settings live in the widget's `config` (contract `Widget.config`), so they are saved on the server and reach other tabs and MCP (`set_widget_settings`) like any widget change. Each widget reads its config field by field over its defaults (`widgets/config.ts`); an unknown or foreign value falls back to the default.
- `useMarketHandle` (`widgets/market.ts`) takes a DataClient handle for the instrument and releases it when the instrument changes or the widget closes.
- The look of books and tapes (classic rows, depth bars or ladder; soft tint, coloured text or tinted rows; row height) comes from the terminal theme (`terminal.style` of the catalog); a widget can override it in its Style settings. The classic look follows the price colors setting.

The widgets, with the release each came in or changed:

- **Order Book** (`widgets/orderbook`, redone in 3.46.0): asks above, bids below, meeting at one middle line with the mid price and the spread in price and bps; the levels fill the window, so the best prices are always in view; depth bars in every style; a bid/ask split bar under the book. The tick and lot come from `market.info` (read off the prices' decimals when missing), the price grouping is in steps of the tick, and a click on a level fills the price in the group's Place Order (`state/picks.ts`). A depth chart view in SVG; the Book/Depth switch in the header. Rows are positional, so a new book updates them in place.
- **Chart** (`widgets/chart`, 3.28.0): candles with volume on NightVision (the default) or TradingView Lightweight Charts, chosen in the settings; each engine is its own build chunk, loaded on first use. Timeframe in the corner, indicators (SMA 20, EMA 50, Bollinger 20/2, RSI 14, MACD 12/26/9; `widgets/chart/indicators.ts`), colors from the theme and the price colors setting, the time axis in the terminal's zone. Scrolling to the oldest candle asks the DataClient for an older page. Timeframe, engine and indicators live in the widget config.
  - Since 3.63.0 the News switch in its settings marks headlines about the pair's coin at the candle they were published in (`chart/NewsMarks.tsx`). `chart/MarksLayer.tsx` draws marks of any kind over both engines: it joins the ones that would overlap (`chart/marks.ts`) and opens a card on hover, focus or a click. An engine only tells where its candles are (`exposeProjection` in `chart/engine.ts`).
  - Since 3.66.0 the Signals switch marks the days a rule on the pair's US ticker was confirmed or cancelled, at the candle of the US close (`chart/SignalMarks.tsx`), in a row of its own next to the news marks. The switch is there only for a pair with such a ticker, on a server with signals.
- **News** (`widgets/news`, 3.63.0): headlines about the coin of the group's pair, or one of four general feeds (crypto media, business press, regulators, central banks), each a link to its source, through the `news.search` command once a minute (`news/feed.ts`, shared with the marks on the chart); older pages load on scroll. The feed picked lives in the widget config.
- **Signals** (`widgets/signals`, 3.66.0): daily rules on US stocks and indexes by where they stand after the last US close, with the history of each, through the `signals.list` command every 5 minutes (`signals/feed.ts`, shared with the marks on the chart). `signals/model.ts` says which US ticker a pair follows. The catalog entry has `needs: 'signals'`, so the add menu and the Module Store offer it only where the server has signals.
- **Futures Stats** (`widgets/futures`, 3.29.0): mark and index price with the basis, funding rate with its yearly rate and the countdown to the next funding (or the expiry of a dated future), open interest and 24h volume, through the `market.futuresStats` command every 15 s. Signed values take the price colors; times follow the terminal's zone.
- **Exchanges, Markets, Pairs** (`widgets/diagnostics`, 3.29.0, registered in dev builds only; a production build draws a saved one as a placeholder): the server's providers, the exchanges it serves, the markets of the providers serving an exchange and the symbols of a market, with a search over the pairs (only the visible rows are in the DOM). A click writes the exchange, market or pair into the active group, with the picked account only on its own exchange (a group's account of another exchange is cleared).
- **Footprint** (`widgets/footprint`, 3.30.0; bars from the server since 3.70.0): the cluster chart. The server adds up the trades and sends bars of 5 s to 5 min (`data/structures.ts`, `FootprintBars`), so a reload shows up to 60 of them at once; `footprint/aggregate.ts` puts their levels into rows: a price step read off the range on screen (×1 to ×10), never below the price step of the exchange. Bid and ask volume per level or a volume profile, diagonal imbalances (a ratio and the smallest share of the bar's volume, 3 % by default), the point of control, a delta row. The line below says how many bars there are and since when the server has the trades. Needs server 3.70.0; with an older one the widget says so. Drawn on a canvas (`footprint/draw.ts`) in the theme and price colors, times in the terminal's zone; the toolbar settings live in the widget config.
- **Heatmap** (`widgets/heatmap`, 3.30.0): the book sampled on an interval into the widget's own ring of slices (`heatmap/history.ts`), the prints of the tape kept apart, drawn as a time series with the mid price, trades and an optional depth histogram (`heatmap/draw.ts`); a new instrument starts a new history.
- **AssetFeed Mentions** (`widgets/assetfeed`, 3.31.0): mentions per day and the sentiment index of the group's coin, through the `assetfeed.*` commands; once an hour and on demand; the window lives in the widget config. The server keeps the user's AssetFeed key (3.67.0): `assetfeed/key.ts` holds only its status, one store per bus, and moves a key an earlier version left in localStorage.
- **DOM Ladder** (`widgets/dom`, 3.33.0): a fixed price grid on multiples of the instrument tick (grouped automatically from the top of the book, or by the user with Ctrl+wheel), the book, your own working orders and the prints of the last two minutes per row (`dom/ladder.ts`). A click on a bid or ask cell places a limit order there, a click on your own size cancels those orders; Buy and Sell at market, Cancel all, the follow modes (auto, locked, manual) and the shared trading hotkeys (`HotkeysSettings.tsx`, edited in its settings) work while it has focus. Orders go through `trading/orders.ts` to the group's own account only; the emergency key cancels all and flattens through `trading/flatten.ts`. Quantity, step and row height live in the widget config. Its grid and wheel (`dom/grid.ts`) and its trade actions (`dom/actions.ts`) are shared with the Scalper. Since 3.56.0 the conditional orders the server keeps show as a tag (TP, SL, TS, STP) in the own-orders column of the side they place, on the first row the price must reach for them to fire (a trailing stop at its current level); the same click cancels them with your orders on that cell (`trading/conditionals.ts`).
- **Scalper** (`widgets/scalper`, 3.35.0): clusters, tick candles, bubbles, the book and the tape of one instrument on one price axis, the DOM Ladder's grid, so a price sits at the same height in every pane (`scalper/model.ts`, drawn on canvases in the theme colors by `scalper/draw.ts`). A click on the book's bid side places a limit buy on that row, on the ask side a limit sell; a click on your own size in its outer columns cancels those orders. The digit keys 1 to 5 toggle the panes, their chips in the toolbar move them, the line between two panes resizes them. The bottom bar shows the position and today's P&L from the account's fills (`scalper/pnl.ts`: average cost, settlement-currency fees, what the day opened valued at the last print, a position older than the day counted apart; none for inverse contracts or an unknown contract size). Layout, aggregation and quantity live in the widget config (`scalper/config.ts`). Since 3.56.0 it shows the server's conditional orders as the DOM Ladder does.
  - Since 3.53.0, each cluster column (1 minute by default, from 1 s to 5 min) draws a cell's volume as a bar. The bar grows with the cell's share of the column's biggest cell and takes the color of the side that traded more. The biggest cell, the point of control, is outlined. A footer gives each candle's volume, delta and time (`clusterSummary`).
  - The book and the clusters write volumes compact (2.2K, `formatShort`; a setting), and your own orders keep every digit.
  - The best bid and best ask price cells take the side's color. The spread in % shows in the gap and in the status line.
  - Up to four size presets sit next to the quantity.
- **Place Order** (`widgets/orderform`, 3.36.0): a market or limit order for the group's own account and instrument through `trading/orders.ts`. The trading rules come from `market.info` (`orderform/model.ts`): where the exchange reports steps, the amount goes out floored onto the lot grid, a buy price down and a sell price up onto the tick grid (`trading/orderMath.ts`, integer math), and the minimums, the price limits and the funds are checked on the values as they will be sent, per side. A venue with significant-digit precision reports no steps; its values go out as typed and ccxt rounds them on the server. A field shows its error once it was edited, Buy and Sell show them all. A spot order the free balance cannot cover is refused (derivatives margin is the exchange's to check); beside the fields are the order value, a fee at an assumed 0.1%, the holdings and the largest buy, and a click on the last two puts them into the amount. Post only and reduce only per order, a time in force for limit orders (GTC, IOC or FOK, 3.39.0; post only stays GTC), an optional confirmation step, one submit at a time with its own idempotency key; the exchange's answer stays above Buy and Sell. A new instrument in the group clears the amount and price and says so. A take profit, a stop loss or a trailing stop can take steps, a percent and until when it holds (`trading/steps.ts`, 4.5.0); they need `features.conditional_steps` of the server. The defaults live in the widget config (`orderform/config.ts`), moved from `order-form-widget-store` of a version before 4.0 on the first start.
  - Since 3.55.0 (`orderform/protection.ts`), a market order can carry a take profit and a stop loss, fixed or trailing, each a percent from the entry or a price (for a trailing stop, the distance behind the best price). The form shows where each lands for a buy and a sell at the current price. Once the entry fills, they become conditional orders on the server for what filled: the opposite side, reduce-only on derivatives, one OCO group.
  - The Stop type keeps a market order on the server until the price reaches its level.
  - The pair's active conditional orders are listed with Cancel and update live (`bus.conditionals`).
  - The key button in the header opens Exchange accounts (`shell/ExchangeAccounts.tsx`, forms in `shell/accounts`): on a local install with an OS keychain (3.58.0), with a MarketMaker sign-in (3.61.0) and with an email sign-in on a self-hosted server (3.71.0). `accounts.sources` says where the server keeps keys ([key sources](../../docs/key-sources.md)) and whether accounts there can be shared. Each account shows its place; a new one asks for it when there are several, and accounts from the server settings cannot be changed here. The panel adds an account (exchange, name, API key, secret, an optional passphrase, read only), renames it, makes it read only, replaces its keys, adds or removes a read-only key pair, shares it by email for reading or trading, and removes it. The key fields are uncontrolled inputs read once on save, sent with `accounts.create` or `accounts.update` and cleared. A widget that needs an account and finds none has a button to the same panel (`widgets/NoAccounts.tsx`). The page trades with its page token, which comes only in the fragment of the owner's `profitmaker open` link (`server/localConfig.ts`); it is kept for the origin, checked against the server and preferred over other tokens there.
  - Since 3.57.0 a stop, and a fixed take profit and stop loss, can be kept by the exchange instead, where `market.info` says it can (`trigger_orders`, `attached_tp_sl`): "Kept by Server | Exchange" in the form, saved in the widget config. The stop goes out as a trigger order and the levels are attached to the entry (`orders.place`, contract 1.9.0); a trailing stop stays with the server.
  - Since 4.9.0 the form has a Leverage field where `market.info` says `order_leverage`: each order there carries its own. `widgets/leverage.ts` keeps one per account and instrument (`trading/leverage.ts`, saved in the `prefs` document of the browser), and Place Order, DOM Ladder and Scalper share it. An order that only closes never carries one.
  - The app shows a toast when the server fires one or the exchange refuses it.
- **Balance** (`widgets/portfolio`, 3.37.0; the legacy `custom` type draws it too): the total USD value of every exchange account of the user, the allocation by asset as an SVG donut beside the table once the widget is wide enough, and table rows that open into the accounts and wallets holding each asset; coin logos from logos.marketmaker.cc. A threshold in its settings hides the dust from the table. It reads on open and on its refresh button.
- **Module widgets** (`modules/host.ts`, `widgets/module`, 3.48.0): after the sign-in, the page loads the frontend of every enabled module the user did not hide. It loads only SDK 2 bundles (`minTerminalApi` admits 2.0.0) and registers their widgets in the add menu under Modules. Each widget is mounted with a context: config, group with an `AbortSignal` per change, catalog commands without trade commands, shared market data, the module's backend and the theme. Why a module did not load shows in the Module Store. See [docs/modules.md](../../docs/modules.md).
- **Module Store** (`widgets/modules`, 3.45.0): built-in widgets switched off for the user (`builtinWidgets.disabled`), installed modules shown or hidden for the user (`modules.disabled`) and, for an operator, enabled, disabled, upgraded or uninstalled after a confirmation; npm search and install after a warning. The operator token (`pm.modules-admin-token`) goes only with lifecycle calls.
- **API & Agents** (`widgets/docs`, 3.45.0): how to drive the terminal through REST (`POST /api/v2/commands/:name`), the CLI and MCP, with this page's server in the snippets and a filtered command reference.
- **Data Provider Settings, Setup and Debug** (`widgets/datasource`, 3.44.0): the fetching method and REST intervals the data client follows, with the open subscriptions; the server of the page (address, version, contract, stream) with a tested change of server, and the server's providers with their health (`providers.list`); in dev builds, the subscriptions, a stream reconnect and the REST requests the page sent (`server/requestLog.ts`: method, path, status and duration of the last 300, in memory only, never bodies, with values that look like secrets hidden).
- **Order proposals** (`shell/OrderProposals.tsx`, 3.52.0): an order an agent proposed (`orders.propose`) shows on a card on top of the terminal. The card has the side, amount, pair, price, account and the agent's note, with the time left. Confirm places it once through `orders.confirmProposal`; Reject drops it; an answer from another tab closes the card here too. A page without trade access says so.
- **Leverages** (`widgets/leverages`, 3.43.0): per account and market type, the published leverage bounds of every derivatives pair with a search, the leverage set read for the pairs on screen, a count per leverage group, and setting one pair at once or all shown (a number or each pair's max) after a confirmation, in chunks of 20 with progress and a Stop (contract 1.6.0). A change of account or market type withdraws a pending confirmation and drops late answers.
- **Transfer** (`widgets/transfer`, 3.43.0): moves funds between two wallets of an account (picking the other side swaps them), an asset of the source wallet with its free amount and Max, after a confirmation; both wallets and the portfolio are read again (contract 1.6.0).
- **Deals** (`widgets/deals`, 3.41.0): groups of own fills the user follows as one trade, kept in this browser (document `deals` version 2: the fills with µs times, account and wallet). Import from accounts reads the latest 200 fills of each account and wallet and makes a deal of each round trip of a symbol; a deal still holding goes on with later fills. Every figure is computed from the fills: value bought and sold, fees and P&L per quote currency (realized at the average entry price while a deal is open), what is still held. Add Trades picks fills of the account; a deal is deleted after a second click.
- **User Balances** (`widgets/userbalances`, 3.40.0): every balance of the user's accounts (or of one) from the app's portfolio, a coin per wallet per account with free, locked and total amounts and the USD value with the market it came from; a sortable table (optionally a section per account with its subtotal) or a pie by asset, a search, a total, and small balances hidden below a USD threshold.
- **User Trading Data** (`widgets/tradingdata`, 3.40.0): fills, open positions and orders of every account (or of one) on three tabs, read when a tab shows and on refresh through `account.myTrades`, `account.positions` and `account.orders`, in the spot and derivatives wallets (`account/reads.ts`, shared with Transaction History). An open order of an account that may trade has a Cancel button. Since 3.56.0 the Orders tab also lists the conditional orders the server keeps for those accounts (WATCHING, with the level or the trail), with Cancel.
- **Transaction History** (`widgets/transactions`, 3.39.0): the balance movements (deposits, withdrawals, transfers, trades, fees, funding) of every exchange account through `account.ledger`, in the spot, derivatives and funding wallets, newest first, grouped by day in the terminal time zone, with a search over type, currency, account, wallet, status and order id. A movement read from two wallets is listed once. It reads on open and on its refresh button (`transactions/ledger.ts`, up to 100 movements per wallet), and says which account could not be read.
- **Trades** (`widgets/trades`): the public tape, newest first; filters, sort, merge of consecutive prints at one price and side, a cap; large prints emphasized and, when asked, a blip; auto-scroll; header and statistics on request. Only the visible rows are in the DOM. Times follow the terminal's zone and show the precision the source measured (per trade); prices print with the digits they carry, sizes keep two significant digits under 1. A blip sounds for a large print that just arrived, never for the ones on screen when the tape opened or the sound was switched on.

## Live sync

`src/server/stream.ts` keeps one WebSocket to `/api/v2/stream`; `src/sync/bus.ts` makes the page a live mirror of the user's state on the server:

- When the stream signs in, the page loads dashboards, groups and settings; the server wins. An empty server gets the local workspace once.
- A change made here is applied to the store at once and sent as a catalog command (over the stream, else HTTP). Commands to one item go in order, and an item created here takes the server's id when the create is answered. Widget frames are sent in one batch after a short pause; until the server confirms a frame, answers and events about that widget keep the frame on screen.
- `state:changed` from other pages, MCP and the CLI is applied as it arrives; the page skips its own echo (`origin`) and stale events (`rev`, reset on every reconnect).
- `ui:command` (an agent driving the page through MCP) is carried out and answered with `ui:result`.
- The socket comes back after 1, 2 and 4 s, then every 15 s, and at once when a poll gets an answer after a failed one. A token the server refused is not tried again until it changes; a new token opens a new socket.

Sign-ins (`src/session`): several identities, one active, in localStorage `profitmaker.sso.sessions`, refreshed at start from the shared ecosystem cookie (auth.marketmaker.cc) and renewed from 80% of a token's life while the page is open (`renew.ts`, 3.68.0): one tab asks for all of them, only the cookie's identity is renewed, and the stream takes the new token on its open connection. When the sign-in is over, the chip says "Sign in again" and a notice says what stopped (`signInNotice.ts`).

A self-hosted server can sign people in itself (3.71.0): when `/api/runtime` has `email_sign_in`, the chip opens a form for an email and a password (`shell/EmailSignIn.tsx`), with "Create an account" while the server lets people register. That session belongs to one server and is kept apart from the others (`session/email.ts`, localStorage `pm-email-session`). After a sign-in on the page nothing reloads: the stream takes the token and refused market history is asked for again.

The token goes only over https, to a loopback server or to the page's own origin.

## Portfolio

`src/portfolio` is the user's portfolio across exchange accounts, created once by the app and shared by the Balance widget and the balance footer (`WidgetEnv.portfolio`).

- Each account from `accounts.list` is read in three wallets through `account.balances`: spot (`market: 'spot'`), derivatives (`market: 'futures'`) and funding (`wallet: 'funding'`, contract 1.5.0). A read equal to an earlier wallet of the same account (a unified account, an exchange without a separate funding wallet) is counted once (`holdings.ts`; the answer does not say which wallet the exchange used, so two wallets holding exactly the same amounts count once too). A derivatives or funding read refused with `NOT_SUPPORTED`, `BAD_REQUEST`, `EXCHANGE_ACCESS_DENIED`, `FORBIDDEN` or `NOT_FOUND` (the exchange has no such wallet for the account, or the key cannot read it) counts as no wallet (`walletAbsent`); any other failure (a timeout, a rate limit, a lost connection, an internal error) keeps the footer's snapshot waiting, and Balance says that wallet is left out. Reads happen on demand (`refresh(maxAgeMs)`), never on a poll. The portfolio belongs to one identity: it shows the accounts only once the bus loaded them for the active identity (`bus.accountsOwner`), and keeps every read under its identity.
- Values (`prices.ts`): USD-pegged stablecoins 1:1, other coins at the bid of the first listed `<coin>/USDT`, `/USDC`, `/USD` or `/BUSD` spot market of the account's exchange (`market.symbols`, `market.ticker`), taken again after 60 s while the page is visible; a failed update keeps the previous price and marks it stale.
- The balance footer (`shell/BalanceFooter.tsx`) in the bottom-left corner, next to the version label: the total and today's change against yesterday's last hourly snapshot, kept per user in IndexedDB `profitmaker-portfolio-v2` (`snapshots.ts`, µs times, 90 days).

## Market and account data

`src/data/client.ts` serves the widgets; it talks only to the server, which picks the providers.

- `data.market({ exchange, market, symbol, type, timeframe? })` returns a handle with accessors (`ticker`, `book`, `trades`, `tradesPrecision`, `candles`, `status`, `provider`, `transport`, `isFallback`); call `release()` when done. On a candles handle `loadEarlier()` reads one more page of history before the oldest candle (calls share a running read; the entry keeps up to 10 000 candles then). One entry per key is shared and counted; the last release unsubscribes.
- `data.account({ account_id, exchange, market?, type, symbol?, since_us? })` polls an account over REST v2: `balances` at the balance interval of the settings, own `orders` and `positions` (of one symbol when given) every 2 s, own fills (`myTrades`, from `since_us`) every 10 s, each read going on from the newest fill held and paging at once through a full page; `refresh()` and `data.refreshAccount(account_id)` read at once.
- `trading/orders.ts` places and cancels orders through the bus (`orders.place`, `orders.cancel`, `orders.cancelAll`, trade access: an SSO sign-in) and reads the account again after each call; `tradeTarget(group)` says where a widget may trade, or what the group lacks.
- Messages change raw data in place (sorted book sides, a ring of trades, merged candles); `version` moves at most once per animation frame. `book()`, `trades()` and `candles()` copy at most once per version; `bookRaw()` gives the live sides for a widget that draws them itself.
- Book deltas are checked by `seq`; a gap asks for a fresh snapshot.
- When the stream is down past its quick retries (1, 2, 4 s), entries poll REST v2 at the intervals of the `connection` document and say `isFallback`; the stream retries every 15 s, and at once with the first poll the server answers again, and every entry subscribes again when it is back. Trade and candle history comes over REST when an entry starts (500 trades, 500 candles). After a break the entry reads what it missed (up to 1000), more than once while the exchange's history lags behind its stream, and joins it to the tape by trade id. Trades the history no longer reaches stay missing: `tradeGaps()` gives their times, and Trades and the Scalper show the place with its length.

Times are integer µs (`*_ts_us`). `src/lib/time.ts` shows them in µs by default or ms on request (`prefs.time_unit`, switched in the time menu of the status bar), never with more digits than the source measured.

## State

Each part of the state is a document: a Solid store whose plain data is saved
in IndexedDB (database `profitmaker`), so the terminal opens as it was left
before the server answers.

| Document | What it holds |
|---|---|
| `workspace` | dashboards with their widgets (contract shape), the tab on screen |
| `groups` | instrument groups, the selected group |
| `deals` | deals kept in this browser (version 2: fills with µs times; version 1, of a release before 4.0, moves on load) |
| `connection` | server URL and how market data is fetched; never the token |
| `hotkeys` | trading hotkeys of the Scalper and DOM Ladder |
| `notifications` | the notification history, newest first, at most 100 |
| `prefs` | time zone, µs or ms, appearance, dismissed hints |
| `user-settings` | a copy of the user's server settings, for its owner only |

- Writes are debounced (150 ms, at most 1 s while changes keep coming); all
  documents changed since the last write go in one transaction, and the page
  writes at once when it is hidden.
- Open tabs follow each other through `BroadcastChannel`: a tab reads the
  documents another tab saved and reconciles them by `id`. A tab with its own
  unsaved changes of a document keeps them.
- Solid 2 commits store writes on a microtask: a read of `state` right after a
  write sees the old value, the next draft sees the new one. Store actions
  therefore check and change inside the draft.
- Credentials stay out of IndexedDB: the API token is in localStorage
  (`profitmaker.apiToken`).

Before 4.0 the state lived in localStorage. On its first start in such a browser
the page moves it into these documents once and, when IndexedDB has it, deletes
the old keys (`src/state/legacy.ts`). Without IndexedDB (a private window, for
example) the old keys stay. The old per-widget settings (chart indicators, order
forms, trading data, balances) also reach widgets that already live on the
server: after the first load of a signed-in user, the bus adds the keys that the
server config lacks, once per user (`legacy.backfill.v1:<user>`).
`docs/port-solid/parity.md` lists every key and where it went.

# Parity list for the SolidJS 2 port

Issue #209, part of the port tracked in #196. Reference: the React client (`packages/client`) at v3.15.0.

Every row is something the Solid client (`packages/web`) must do the same way, or a deliberate difference with its own CHANGELOG line. A phase that ports a row changes its status in the same PR.

Status values:

- **React**: only the React client has it so far.
- **Solid**: ported; the proof is the E2E scenario or the test named in the row.
- **Changed**: ported with a deliberate difference (plan decision 5, or an owner decision); the CHANGELOG says what changed.
- **Dropped**: not ported, by owner decision.

## Windows

The window rules live in `@profitmaker/wm-core` (table tests) and in the E2E scenarios `default`, `drag-snap`, `resize`, `collapse`, `rename`, `groups`, `settings` and `context-menu` (`e2e/reference/`).

| Behavior | Where it is proved | Status |
|---|---|---|
| Drag by the header; snap at 8 px to edges and widgets, the last match wins | wm-core tests, `drag-snap` on both clients, `WidgetFrame.test.tsx` | Solid (3.25.0) |
| Resize from 8 directions, minimum 250×150 | wm-core tests, `resize` on both clients | Solid (3.25.0) |
| Collapse to 200×40 in the bottom strip, restore, maximize (z-index 10001) | wm-core tests, `collapse` on both clients | Solid (3.25.0) |
| Rename on double click: Enter or blur saves, empty resets, Esc cancels | `rename` on both clients (with the reload from the server) | Solid (3.25.0) |
| Group colors and the group selector in the header; the group menu and the instrument picker | `groups` on both clients, `instruments.test.ts`, `headerMenus.test.tsx` | Solid (3.26.0), with fixes 2 and 8 below |
| Settings drawer per widget | `settings`; `bodies.test.tsx` | Solid (3.27.0) for the ported widgets; a widget not ported yet opens the drawer with its content marked pending |
| Context menu on right click, on the work area and on a widget | `context-menu` on both clients | Solid (3.25.0); the menu fits the window (row 6 below) |
| Bring to front = max z-index + 1 | wm-core tests, z compared as stacking order in E2E | Changed (3.21.0): a widget already on top keeps its z-index, so a click on it writes nothing |
| Error boundary per widget; a placeholder for an unknown type | `WidgetFrame.test.tsx` | Solid (3.25.0) |
| Default dashboard and groups of a new user | `defaults.test.ts`, `default` on both clients | Solid (3.25.0) |
| Bounds come from the work area, not the browser window | wm-core tests (`workArea`), `drag-snap` on both clients | Changed in wm-core 0.2.0 (3.24.0, #229), both clients (the SolidJS frame since 3.25.0) |
| Collapsed widgets do not take part in snapping | wm-core tests (`snapTargets`), legacy oracle | Changed in wm-core 0.2.0 (3.24.0, #229), both clients (the SolidJS frame since 3.25.0) |

## Widgets

Group selector: the header shows the group picker. Settings: the widget has its own settings in the drawer. Header actions: extra buttons in the widget header. Shot: the reference screenshot in `e2e/reference/`.

| Type | Title | Category | Default size | Group selector | Settings | Header actions | Shot | Notes | Status |
|---|---|---|---|---|---|---|---|---|---|
| `chart` | Chart | public | 650×330 | yes | yes | no | widgets/chart.png | NightVision as in React; TradingView Lightweight Charts as a second engine, chosen in the settings (not in React); fixes 4, 15, 16 and 17 | Changed (3.28.0) |
| `orderbook` | Order Book | public | 500×650 | yes | yes | yes | widgets/orderbook.png | depth chart in SVG (React: recharts); fixes 9, 11, 12, 13 and 14 | Solid (3.27.0) |
| `trades` | Trades | public | 600×550 | yes | yes | no | widgets/trades.png | fixes 9, 10 and 11 | Changed (3.27.0) |
| `footprint` | Footprint | public | 820×560 | yes | no | no | widgets/footprint.png | candles built from the trade tape (500 prints read at start, as in React); with the React numbers and colors the canvas matched the reference pixel for pixel; fixes 24 to 30 | Changed (3.30.0) |
| `heatmap` | Heatmap | public | 760×520 | yes | no | no | widgets/heatmap.png | the book sampled into the widget's own history; the plot is live content, painted over on both sides as in React; fixes 25, 27, 28 and 31 | Changed (3.30.0) |
| `assetfeedMentions` | AssetFeed Mentions | public | 420×300 | yes | no | no | widgets/assetfeedMentions.png | AssetFeed through the server's CORS proxy (`bus.proxy`); the key stays in this browser under the React key; the title icon is a documented region (lucide 1.x redrew it); fixes 32 to 37 | Changed (3.31.0) |
| `futuresStats` | Futures Stats | public | 440×400 | yes | no | no | widgets/futuresStats.png | read through the `market.futuresStats` command every 15 s, as in React; fixes 18 and 19 | Changed (3.29.0) |
| `userBalances` | User Balances | private | 700×600 | no | yes | yes | widgets/userBalances.png |  | React |
| `userTradingData` | User Trading Data | private | 800×650 | no | yes | yes | widgets/userTradingData.png |  | React |
| `dom` | DOM Ladder | private | 560×700 | yes | yes | no | widgets/dom.png | trades through the API v2 trade commands (`trading/orders.ts`); own orders and positions polled every 2 s; no instrument in the group shows the instrument prompt instead of BTC; fixes 38 to 46 | Solid (3.33.0) |
| `scalper` | Scalper | private | 1200×760 | yes | yes | no | widgets/scalper.png | the DOM Ladder's grid (`dom/grid.ts`) shared by every pane; trades through `dom/actions.ts`; today's P&L from `account.myTrades`; fixes 47 to 58 | Solid (3.35.0) |
| `leverages` | Leverages | private | 780×620 | no | no | no | widgets/leverages.png |  | React |
| `transfer` | Transfer | private | 380×420 | no | no | no | widgets/transfer.png |  | React |
| `deals` | Deals | private | 900×600 | no | no | no | widgets/deals.png |  | React |
| `orderForm` | Place Order | private | 350×550 | yes | yes | no | widgets/orderForm.png | market and limit orders through `orders.place`, a time in force for limit orders (3.39.0); trading rules from `market.info`; the settings moved from `order-form-widget-store`; the body is a documented region; fixes 3, 59 to 65 and 77 | Changed (3.36.0, 3.39.0) |
| `dataProviderSettings` | Data Provider Settings | diagnostics | 500×450 | no | no | no | widgets/dataProviderSettings.png |  | React |
| `dataProviderSetup` | Data Provider Setup | diagnostics | 500×400 | no | no | no | widgets/dataProviderSetup.png |  | React |
| `portfolio` | Balance | system | 800×350 | no | yes | no | default (on the default dashboard) | the app's portfolio (`src/portfolio`) shared with the balance footer: spot, derivatives and funding (3.39.0) wallets per account through API v2, USD values at the bid of a listed USD market; the body is a documented region; fixes 66 to 72 and 76 | Changed (3.37.0, 3.39.0) |
| `transactionHistory` | Transaction History | system | 400×330 | no | no | no | default (on the default dashboard) | balance movements through `account.ledger` (contract 1.5.0) in the spot, derivatives and funding wallets of each account, newest first, grouped by day, with a search; the accounts and their owner are the app's portfolio; the body is a documented region; fixes 73 to 75 | Changed (3.39.0) |
| `custom` | Custom | system | 800×350 | no | no | no | — | alias of portfolio, hidden from Module Store; drawn by the Balance module | Solid (3.37.0) |
| `system.moduleStore` | Module Store | system | 700×550 | no | no | no | widgets/system-moduleStore.png | locked: cannot be switched off | React |
| `system.docs` | API & Agents | system | 760×600 | no | no | no | widgets/system-docs.png |  | React |
| `exchanges` | Exchanges Diagnostic | diagnostics | 600×500 | no | no | no | — | dev builds only; the server's providers (`providers.list`) and exchanges (`market.exchanges`); fixes 20 and 22 | Changed (3.29.0) |
| `markets` | Markets Diagnostic | diagnostics | 500×450 | no | no | no | — | dev builds only; the markets of the providers serving the exchange; fixes 20 and 22 | Changed (3.29.0) |
| `pairs` | Pairs Diagnostic | diagnostics | 650×550 | no | no | no | — | dev builds only; symbols through `market.symbols`; fixes 20 to 23 | Changed (3.29.0) |
| `dataProviderDebug` | Data Provider Debug | diagnostics | 700×500 | no | no | no | — | dev builds only | React |
| `orderBook` | Order Book | system | 500×650 | yes | yes | yes | — | legacy camelCase alias of `orderbook`, registered after the built-ins, not in the add menu | Solid (3.27.0): the same module |

## Shell

| Behavior | Where it is proved | Status |
|---|---|---|
| Dashboard tabs: switch, rename on double click (Enter or blur saves, Esc cancels), close, add; the URL hash follows the tab | browser smoke of 3.23.0 | Solid (3.23.0) |
| Add-widget menu on right click: public, private, modules, diagnostics submenu, Module Store and API & Agents entries | `shell.test.tsx`, browser smoke | Solid (3.23.0) |
| Status bar: clock in the chosen zone, connection pill with ping, zone toggle | browser smoke | Solid (3.23.0) |
| Notifications: toasts and the history panel | browser smoke | Solid (3.23.0) |
| Appearance menu and settings panel | `appearance.test.ts`, browser smoke | Solid (3.23.0) |
| Sign-in chip: identities, switch, add login, log out | `sessions.test.ts` | Solid (3.23.0) |
| Server gate: connecting screen, connection form, backend-down and token banners | browser smoke | Solid (3.23.0) |
| "Manage accounts" (exchange accounts drawer) and the balance footer | the balance footer: `shell/BalanceFooter.tsx` on the app's portfolio, its own snapshot history (fix 68), next to the version label; "Manage accounts" needs the account widgets | Changed (3.37.0) for the footer (E2E region `balance-footer`); React for Manage accounts (Phase 4, batch B) |
| Widget frames with window controls | E2E `default`, `drag-snap`, `resize`, `collapse`, `rename`, `context-menu` on the SolidJS client | Solid (3.25.0) |

## Widget settings

| Widget | Settings | Status |
|---|---|---|
| Chart | Exchange, market, symbol, timeframe; data connection and its status; indicators: SMA 20, EMA 50, Bollinger 20/2, RSI 14, MACD 12/26/9 (`chart-indicators-store`) | Changed (3.28.0): timeframe, engine (NightVision or TradingView Lightweight Charts) and indicators, kept in the widget config (fix 16); no exchange, market and pair fields (the instrument comes from the window's group, picked in the header) and no Connect/Disconnect (the subscription follows the widget); E2E `settings/chart.png` in `e2e/web-differences.json` |
| Order Book | Data connection; depth; minimum price decimals; volume decimals; cumulative volume; style: rows, row height | Changed (3.27.0): kept in the widget config (fix 9); the data block shows instrument, method and provider instead of Connect/Disconnect, since the subscription follows the widget |
| Trades | Aggregate trades; show table header; show statistics; highlight large trades and the threshold (quote value); sound on large trades; merge same price; trades limit; data connection; filters: side, min and max price, min and max volume; sort by; auto-scroll to new trades; style: rows, row height | Changed (3.27.0): kept in the widget config (fix 9); no aggregation switch (the server decides raw or aggregated prints) and no Connect/Disconnect (the subscription follows the widget) |
| User Balances | Group by account; display type (table or pie); show total; hide small amounts and the threshold in USD | React |
| User Trading Data | Account (data source); show zero positions; show closed orders; trades limit; active tab | React |
| Place Order | Default order type; time in force; confirm before submit; post only; reduce only | Changed (3.36.0): the order type the form opens on, post only, reduce only and confirm before sending, kept in the widget config and moved from `order-form-widget-store` on the first start; no time in force, which the contract does not carry yet (fix 59); E2E `settings/orderForm.png` in `e2e/web-differences.json` |
| DOM Ladder | Hotkeys editor (shared, below). Wheel pans, Shift+wheel changes the row height, Ctrl+wheel changes the price step | Solid (3.33.0); quantity, step and row height kept in the widget config (fix 43) |
| Scalper | Panes layout and the bottom bar; header strip; cluster candle timeframe (1s, 5s, 15s, 30s, 1m); prints per tick candle; tape volume filter; order size; hotkeys editor (shared, below). The digit keys 1 to 5 toggle a pane | Solid (3.35.0); everything kept in the widget config (fix 53); the bottom bar has Position and P&L, order entry is in the toolbar only (fix 58) |
| Balance (portfolio) | Placeholder only | Changed (3.37.0): a threshold under which assets are hidden from the table, kept in the widget config (fix 69); E2E `settings/portfolio.png` in `e2e/web-differences.json` |
| Data Provider Settings | Fetching method; REST intervals for trades, candles and the order book; active subscriptions | React |

## Terminal settings

| Setting | Where | Stored in | Status |
|---|---|---|---|
| Theme and mode | Appearance | `appearance.v2` (the React client folds its older `themeId` and `theme` keys into it; the SolidJS client moves `appearance.v2` once) | Changed (3.23.0): palettes come from the themes catalog (kind `terminal`: Graphite, Onyx, Gold, Dusk, Ladder); Gold and Dusk gained light palettes; saved React palette ids map to them. Graphite draws text in the system UI font, as the React default palette does (catalog 0.3.1) |
| Film grain texture, reset to defaults | Appearance | `appearance.v2` | Solid (3.23.0) |
| Time zone | status bar | `tz` | Solid (3.23.0) |
| Time unit (µs or ms) | REST request log | `profitmaker.timeUnit` | React |
| Built-in widgets switched off | Module Store | server setting `builtinWidgets.disabled` (not browser storage) | React |
| Modules switched off | Module Store | server setting `modules.disabled` (not browser storage) | React |
| Admin token for installing modules | Module Store | `pm.modules-admin-token` | React |
| AssetFeed API key and period in days | AssetFeed Mentions | `profitmaker.assetfeed.apiKey`, `profitmaker.assetfeed.days` | React |
| Right-click hint, dismissed | first right click | `rightClickInfoDismissed` | Solid (3.23.0) |
| Cookie consent | banner | `cookie-consent` | Changed (3.23.0): Decline is remembered too (the React client asked again on every load) |

## Hotkeys

Shared by DOM Ladder and Scalper, edited in their settings, stored in `profitmaker-hotkeys` (version 1, only the bindings are persisted).

| Action | Default | Status |
|---|---|---|
| Buy at market | T | React |
| Sell at market | Y | React |
| Flatten the position | D | React |
| Cancel all orders | Space | React |
| Cancel all and flatten | Escape | React |
| Follow mode | R | React |
| Snap to price | Shift | React |

The digit keys 1 to 5 are reserved for Scalper panes and cannot be bound (the SolidJS client, fix 52; the React client reserves Ctrl or Cmd with a digit). A lone Ctrl, Alt or Meta is not a combo.

## Storage keys

The SolidJS client keeps its state in IndexedDB documents (`packages/web/README.md`). On its first start it moves the React client's keys once and leaves them in localStorage for one release, so a rollback to the React client finds them; the release after that deletes them. Credentials never go to IndexedDB.

| Key | Owner in the React client | Content | SolidJS client |
|---|---|---|---|
| `dashboard-store` | dashboardStore | dashboards with their widgets, the active dashboard | IndexedDB `workspace`, contract shape (3.20.0); broken dashboards or widgets are dropped one by one and counted |
| `dashboard-store.backup` | dashboardSalvage | the raw saved workspace from before a salvage | not moved: `dashboard-store` itself stays one release as the raw copy |
| `group-store` | groupStore | groups: color, account, exchange, market, pair (version 3) | IndexedDB `groups` (3.20.0); accounts of a store saved before version 3 are dropped (a placeholder) |
| `deals-store` | dealsStore | deals | IndexedDB `deals` (3.20.0), same shape until the deals widget moves its times to µs (Phase 4) |
| `data-provider-store` | dataProviderStore | providers, the active provider, fetch settings; a provider can hold a server URL and token | IndexedDB `connection`: server URL and fetch settings (3.20.0). The token moves to `profitmaker.apiToken` in localStorage when that key is empty |
| `profitmaker-hotkeys` | hotkeysStore | hotkey bindings | IndexedDB `hotkeys` (3.20.0), with the same rule for actions added later |
| `notification-store` | notificationStore | notifications and the unread count | IndexedDB `notifications` (3.20.0), times in µs; the unread count is counted, not stored |
| `chart-indicators-store` | chartIndicatorsStore | indicators per chart widget | the chart widget's `config.indicators` (3.28.0), moved with the dashboards. A signed-in profile whose server already holds dashboards takes the server's (server wins), so the move does not reach it yet: a backfill after the first sync is due before the cutover |
| `user-trading-data-widget-store` | userTradingDataWidgetStore | settings per widget | moves with the widget (Phase 4) |
| `user-balances-widget-store` | userBalancesWidgetStore | settings per widget | moves with the widget (Phase 4) |
| `order-form-widget-store` | orderFormWidgetStore | settings per widget | the Place Order widget's config (3.36.0), moved with the dashboards; the time in force is dropped. Same gap as the chart indicators for a signed-in profile with server dashboards; the same backfill closes it |
| `user-store` | accountStore | legacy accounts, read once for migration, then removed | not read |
| `encryption-salt`, `encryption-hash` | accountStore | legacy, removed with `user-store` | not read |
| `appearance` | themes | legacy, removed on load | not read |
| `profitmaker.sync.imported` | syncBridge | flag: the local workspace was imported into an empty server once | IndexedDB meta `sync.imported` (3.20.0) |
| `profitmaker.sso.sessions` | sessionManager | SSO sessions; holds tokens | stays in localStorage, same shape; the SolidJS client reads and writes it (3.21.0) |
| `profitmaker.sso.token` | sessionManager | legacy single token, migrated on load | read once when no sessions are saved (3.21.0), as in the React client |
| `profitmaker.sso.loginIntent` | ssoClient | sessionStorage flag: a login was started in this tab | stays in sessionStorage; the SolidJS client uses it the same way (3.21.0) |
| `profitmaker.apiToken` | api, syncBridge, ccxtServerProvider | server API token; a credential | stays in localStorage; the SolidJS client reads it (3.20.0) |
| `pm.modules-admin-token` | adminToken | a credential | stays in localStorage |
| `profitmaker.assetfeed.apiKey` | AssetFeed Mentions | a credential | stays in localStorage |
| `profitmaker.assetfeed.days` | AssetFeed Mentions | period | moves with the widget (Phase 4) |
| `appearance.v2` | themes | appearance | IndexedDB `prefs.appearance` (3.20.0); the shell reads it (3.23.0) |
| `themeId`, `theme` | themes | legacy appearance, folded into `appearance.v2` by the React client | not read |
| `tz` | TradingTerminal | time zone | IndexedDB `prefs.tz` (3.20.0) |
| `profitmaker.timeUnit` | timeUnit | µs or ms | IndexedDB `prefs.time_unit` (3.20.0) |
| `rightClickInfoDismissed` | useRightClickInfo | flag | IndexedDB `prefs.right_click_info_dismissed` (3.20.0) |
| `cookie-consent` | cookie notification | flag | IndexedDB `prefs.cookie_consent` (3.20.0) |

## Found in the React client: fixed in the port

Owner decision, 2026-12-19: the SolidJS client fixes these instead of copying them. The React client keeps them until it is removed. Each fix gets a test and a CHANGELOG line in the PR that ports it; when a fix changes an E2E reference screenshot, that PR updates the screenshot and says why.

| # | React client | SolidJS client | Proof | Status |
|---|---|---|---|---|
| 1 | Built-in widgets register before the first render, and the user's off-lists (`builtinWidgets.disabled`, `modules.disabled`) arrive later from the server. Until they arrive, a widget the user switched off can briefly show in the add menu; a sweep after modules load hides it again. | The add menu and the Module Store read the off-lists from the local IndexedDB copy at start, when this browser still has the sign-in that saved them, so the first render is already right. With no saved copy for that sign-in (a first visit, another identity), the menu lists every widget until the server settings arrive, as the React client does. | unit test: an off-list in the local copy hides the widget on the first render | Changed (3.23.0): `packages/web/src/shell/shell.test.tsx`, "hides a widget switched off in the saved settings on the first render" |
| 2 | The groups menu shows a group's account as its raw id (a UUID on the demo data). | The menu shows the account name; the id appears only when no known account matches it. The names come from `accounts.list` (API v2, 3.26.0). | `instruments.test.ts`, `headerMenus.test.tsx`, E2E `groups` (`e2e/web-differences.json`) | Changed (3.26.0) |
| 3 | Place Order opens with "Amount must be greater than 0" before the user types anything. | A field shows its error once the user has edited it; Buy and Sell show every error of the form. | `orderFormBody.test.tsx`, "opens without errors and shows them all on Buy", "shows a field error once the field was edited and left"; E2E `widgets/orderForm.png` (region `order-form`) | Changed (3.36.0) |
| 4 | The default chart logs "[Chart] Failed to load initial data" and an exchanges-list error on load, and still shows candles. | The default dashboard opens with no console errors. The React chart reads candles through a ccxt instance of the data provider store (`initializeChartData`); the SolidJS chart reads them through the DataClient (REST history of API v2, then the stream), so that path is gone. The React E2E run of 3.27.0 on the demo stack no longer shows the error either (only a module-loader warning). | E2E `default` fails on any console error in the SolidJS client | Changed (3.28.0) |
| 5 | Scalper and DOM Ladder trade only with the group's account and full instrument (#208, v3.15.0); without them they stay read-only and say what is missing. | Same. | unit tests of the trade gate | React (ported as is) |
| 6 | The add menu runs past the bottom of the window and scrolls the page up by 1 px; opened near the bottom-right corner it ends 391 px below the window. | The menu fits the window and scrolls. | `e2e/web-differences.json` (`context-menu`) | Changed (3.23.0) |
| 7 | Collapsing a maximized widget keeps it maximized: an empty frame without a restore button covers the dashboard until the widget is expanded and restored. | Collapsing leaves full screen first. | `WidgetFrame.test.tsx`, "collapsing a maximized widget leaves full screen" | Changed (3.25.0) |
| 8 | The instrument picker takes the exchange's market types and the symbols of each from the data provider; on the demo data the spot list holds the perpetual (BTC/USDT:USDT) and dated futures symbols too, so they show and can be picked as market spot. | The picker reads the symbols of spot, margin and futures from API v2, each under its own market. | `instruments.test.ts`, E2E `groups` (`e2e/web-differences.json`) | Changed (3.26.0) |
| 9 | The Order Book and Trades settings live in memory (`orderBookWidgetStore`, `tradesWidgetStore`): they reset on reload and do not reach other tabs or MCP. | Settings live in the widget's `config`, saved on the server and synced like any widget change. | `bodies.test.tsx` (the header select and the Book/Depth switch write the config) | Changed (3.27.0) |
| 10 | The trade tape prints sizes with two decimals, so a size under 0.005 shows as 0.00, and times in the browser's 12-hour local time with whole seconds, whatever the terminal's time zone. | Sizes keep two significant digits under 1 (0.0026, 0.00028); times follow the terminal's zone and show the precision the source measured (ms on the demo). | `widgets.test.ts`, `bodies.test.tsx`; E2E `widgets/trades.png` (`e2e/web-differences.json`) | Changed (3.27.0) |
| 11 | The classic book and tape always draw buys and bids green, sells and asks red: the "Red up" and colorblind price colors do not reach them. | The classic look follows the price colors setting; with the default it draws the same colors. | `styles.css` (`[data-price]` rules); E2E `widgets/orderbook.png` unchanged | Changed (3.27.0) |
| 12 | The order book takes its price decimals from the smallest gap between levels without rounding it: 88393.33 − 88393.32 is 0.0099999999948 in floating point, which asks for a third decimal (88393.330). | The gap is rounded to 8 significant digits first. | `widgets.test.ts`, "keeps small prices and adjacent levels distinct" | Changed (3.27.0) |
| 13 | The depth chart's amount axis strips trailing zeros from whole numbers too: 120 is printed as 12. | Only zeros after the decimal point go. | `widgets.test.ts`, "keeps integer zeros in compact amounts" | Changed (3.27.0) |
| 14 | An order book whose group names no instrument shows binance BTC/USDT anyway. | It asks for an instrument, like the trade tape. | `bodies.test.tsx`, "asks for an instrument when the group has none" | Changed (3.27.0) |
| 15 | The chart ignores the terminal theme and the price colors setting: a black background and fixed green and red candles on every theme, with "Red up" and the colorblind colors too. | The chart takes its background, grid, text and candle colors from the theme and the price colors setting, and redraws when they change. | E2E: with the React colors the NightVision chart matched `widgets/chart.png` and `default/dashboard.png` pixel for pixel; with the theme colors its box is the documented region `chart-canvas` of `e2e/web-differences.json` | Changed (3.28.0) |
| 16 | The chart timeframe lives in memory and resets to 1h on reload; the indicators live in this browser's localStorage only. | Timeframe, engine and indicators live in the widget's `config`; the indicators saved by the React client move into it with the dashboards. | `chartBody.test.tsx`, `legacy.test.ts` | Changed (3.28.0) |
| 18 | Futures Stats colors its signed values (basis, funding rate, next rate, 24h change) with fixed green and red, ignoring the price colors setting ("Red up", colorblind). | They take the terminal's price colors. With the React colors the widget matched the React reference pixel for pixel in E2E; the signed values are a documented region (`price-colors`). | `futures/stats.test.ts`, "colors signs with the terminal price colors"; `futuresStats.test.tsx` | Changed (3.29.0) |
| 19 | Futures Stats gives the next funding time and the expiry date in the browser's zone (and its 12-hour clock). | They follow the terminal's time zone, on a 24-hour clock. | `futuresStats.test.tsx`, "shows expiry in the terminal zone…" and "gives the next funding time in the terminal zone…"; `time.test.ts` | Changed (3.29.0) |
| 20 | The Exchanges diagnostic shows a fixed list of six exchanges for a provider that serves any exchange; Markets and Pairs then offer a fixed list of 16, and the markets of some provider types are invented in the client. | The lists come from the server: its providers (`providers.list`), the exchanges it serves (`market.exchanges`), the markets of the providers serving an exchange, the symbols of a market (`market.symbols`). | `diagnostics.test.tsx` | Changed (3.29.0) |
| 21 | Pairs has no guard against a slow answer: after a quick switch of market or exchange, the pairs of the previous one can replace the list. | Only the newest load writes the list (as Markets does since #117). | `diagnostics.test.tsx`, "keeps the pairs of the market picked last when an older answer comes late" (fails without the guard) | Changed (3.29.0) |
| 22 | Pairs writes the picked account with whatever exchange is chosen afterwards, so a group can pair an account with another exchange's market; Exchanges and Markets leave a group's account of another exchange in place. | A diagnostic writes the picked account only on its own exchange, and clears a group's account that trades elsewhere. | `diagnostics.test.tsx`, "keeps an account only on its own exchange", "clears an account of another exchange from the group", "moves to an offered market…" | Changed (3.29.0) |
| 23 | Pairs keeps the picked market when an account brings an exchange that does not offer it, and asks for its symbols. | It moves to the first market the exchange offers. | `diagnostics.test.tsx`, "moves to an offered market when an account brings another exchange…" | Changed (3.29.0) |
| 24 | The footprint prints every volume with no decimals (`toFixed(0)`), so a crypto tape reads 0 and -0 in every cell and in the delta row. | Volumes keep the digits they carry: two significant digits below 1, two decimals from 1, whole numbers from 100, K/M/B from a thousand. | `footprint/footprint.test.ts`, "prints crypto volumes with the digits they carry, not 0" and "drawFootprint…" | Changed (3.30.0) |
| 25 | Footprint and Heatmap draw fixed green and red, ignoring the price colors setting ("Red up", colorblind). | Both take the terminal's price colors; the heatmap builds its side ramps around them. | `footprint.test.ts` (the delta in the colors given), `heatmap/heatmap.test.ts` ("builds a side ramp around the price color") | Changed (3.30.0) |
| 26 | The footprint time axis uses the browser's zone. | It follows the terminal's time zone. | `footprint.test.ts` (times come from the caller), `Footprint.tsx` passes `formatHourMinute(us, prefs.tz)` | Changed (3.30.0) |
| 27 | The toolbar settings of Footprint (candle length, step, mode, imbalance, candles, POC, delta) and Heatmap (interval, colors, trades, depth) live in memory and reset on reload. | They live in the widget config; a typed number is saved 300 ms after the typing stops. | `marketCharts.test.tsx` | Changed (3.30.0) |
| 28 | With no instrument in the group, Footprint and Heatmap show binance BTC/USDT anyway. | They ask for an instrument, like the order book (fix 14). | `marketCharts.test.tsx`, "asks for an instrument when the group has none" | Changed (3.30.0) |
| 29 | A footprint whose whole tape printed at one sub-cent price gets a step of at least 0.0005, so every level rounds to 0. | The step is 0.05% of that price. | `footprint.test.ts`, "scales with the traded range…" | Changed (3.30.0) |
| 30 | Footprint imbalances look up the diagonal level by price ± step, which misses it on a float step (0.15000000000000002 − 0.05), so an imbalance goes unmarked. | Levels are looked up by step index. | `footprint.test.ts`, "finds the diagonal neighbor on a float step" | Changed (3.30.0) |
| 31 | The heatmap takes new prints from the shared tape only on its sampling tick; at 2 s a busy market passes the tape's 1000 prints between two ticks and the prints in between never show. | Every tape update goes into the heatmap's own tape at once; the interval paces the book slices only. | `marketCharts.test.tsx`, "samples the book…" (two updates between samples) | Changed (3.30.0) |
| 32 | AssetFeed Mentions colors Bullish and Bearish with fixed green and red, ignoring the price colors setting. | They take the terminal's price colors. | `assetfeedBody.test.tsx`, "asks for a key…" (`pm-up-text`) | Changed (3.31.0) |
| 33 | Its update time uses the browser's zone. | It follows the terminal's time zone. | `AssetFeedMentions.tsx` passes `formatHourMinute(us, prefs.tz)`; `assetfeedBody.test.tsx` | Changed (3.31.0) |
| 34 | A group without a pair shows BTC mentions anyway. | It asks for a pair and sends no request. | `assetfeedBody.test.tsx`, "asks for a pair instead of showing BTC…" | Changed (3.31.0) |
| 35 | The 7/30/90-day window is one browser-wide choice in localStorage. | Each widget keeps its window in its config; the old browser-wide choice is the default. | `assetfeedBody.test.tsx`, "keeps the window in the widget config" | Changed (3.31.0) |
| 36 | AssetFeed Mentions reads a bare BUSD, FDUSD or TUSD symbol as B, FD or T (it strips a shorter quote currency from it). | A bare quote currency stays whole. | `assetfeed/assetfeed.test.ts` | Changed (3.31.0) |
| 37 | The AssetFeed key travels to the terminal server whatever the channel, plain HTTP to another host included. | The proxy request that carries it goes only where the access token may go: https, a loopback server or the page's own origin. | `http.test.ts`, "reads any status for the proxy…" | Changed (3.31.0) |
| 38 | The DOM Ladder steps by the smallest gap between quoted levels (1.8 on the demo book), so rows read 88406.2, 88404.4, and keys rows by float price. | Rows sit on multiples of the instrument tick, grouped automatically from the median gap of the top of the book (a step of 2 there) or by the user; rows are integer indexes. | `dom/ladder.test.ts`, "picks a grouping…"; `domBody.test.tsx`, "draws a grid on readable prices…" | Changed (3.33.0) |
| 39 | It rounds every level to the nearest row, so a bid and an ask can share a row and a grouped bid can show above the best ask. | Bids and buy orders go down to the row floor, asks and sell orders up to the ceiling, as in the grouped order book; a print goes to the row of the side its taker hit. | `dom/ladder.test.ts`, "groups bids down and asks up…", "puts own orders and prints on their rows" | Changed (3.33.0) |
| 40 | Own orders show in the My columns but can be canceled only all at once. | A click on your own size cancels the orders on that row. | `domBody.test.tsx`, "shows own orders on their rows and cancels them…" | Changed (3.33.0) |
| 41 | Cancel all sends one cancel per order of the last snapshot, in parallel, so an order placed since stays open (and the emergency flatten then times out waiting for it). | One `orders.cancelAll` call: the server reads the open orders of the symbol and reports the ones the exchange refused; the emergency flatten starts with it too. | `trading/flatten.test.ts`; server `commands/trading.spec.ts` | Changed (3.33.0) |
| 42 | The wheel handler is a React `onWheel`, which React 17+ attaches as passive: `preventDefault` does nothing, so Ctrl+wheel also zooms the page, and every wheel event is a whole step (a trackpad runs through all steps). | Its own non-passive listener; the wheel distance adds up to one step per notch; Shift+wheel reads `deltaX` (macOS turns it sideways). | `domBody.test.tsx`, "changes the step with Ctrl+wheel…" | Changed (3.33.0) |
| 43 | Quantity, price step and row height live in component state and reset on reload. | They are kept in the widget config (the wheel saves once it rests). | `dom/ladder.test.ts`, "reads its config…"; `domBody.test.tsx` (wheel) | Changed (3.33.0) |
| 44 | The ladder uses fixed green and red. | It takes the book colors of the terminal theme and the price colors setting. | `DomLadder.tsx` (`--pm-book-*` variables) | Changed (3.33.0) |
| 45 | On spot the emergency key cancels and then always reports a failure (spot inventory cannot be verified). | On spot it cancels and reports the cancel; on derivatives it closes the position read back from the account, as before. | `trading/flatten.test.ts`, "on spot only cancels" | Changed (3.33.0) |
| 46 | Sizes print with four decimals, so a size under 0.00005 shows as 0.0000. | Sizes in a column share the decimals the smallest one needs for two significant digits (at most eight; a size under 1e-8 prints in exponent form). | `DomLadder.tsx` (`bookDigits`); `e2e` widgets/dom.png | Changed (3.33.0) |
| 47 | A click on the Scalper's book sends the price under the cursor as it is, so a limit order can go out at a price off the tick (88392.4731). | A click picks a row, and the order goes out at that row's price on the grid. | `scalperBody.test.tsx`, "places a limit order on the row clicked…" | Changed (3.35.0) |
| 48 | The side of a click comes from the middle of the screen: after a pan, a click above the middle but under the bid sends a sell limit under the market, which fills at once. | The side comes from where the click is: the bid half buys, the ask half sells. A click on your own size in the outer columns cancels those orders, as on the DOM Ladder. | `scalperBody.test.tsx`, "places a limit order…", "cancels your own orders of a row…" | Changed (3.35.0) |
| 49 | The grouping floors asks as well as bids, so the grouped best ask can share a row with the best bid. | Bids floor and asks ceil (`dom/ladder.ts`); a print goes to the row of the side its taker hit, in the book and the clusters alike. | `scalper/model.test.ts`, "puts a print on the row…", "sums taker buys and sells…" | Changed (3.35.0) |
| 50 | The axis follows the unrounded mid and the wheel pans by fractions of a row, so rows drift off the grid; the wheel is a React `onWheel` (passive), so Ctrl+wheel also zooms the page, and Shift+wheel does nothing on macOS. | The grid of the DOM Ladder (`dom/grid.ts`): the middle is a whole row, the wheel adds up to whole rows and steps, its listener is not passive, Shift+wheel reads `deltaX`. | `scalper/model.test.ts` (axis); `scalperBody.test.tsx`, "changes the step with Ctrl+wheel…" | Changed (3.35.0) |
| 51 | Ctrl+wheel steps through 1.5, 3 and 7 times the tick, which put rows between valid prices. | Whole multiples of the tick, as on the DOM Ladder, with an automatic step from the book. | `dom/ladder.test.ts` (multipliers) | Changed (3.35.0) |
| 52 | Ctrl+1 to Ctrl+5 toggle the panes, but Chrome takes those keys for its tabs before the page sees them. | The digit keys 1 to 5 toggle the panes while the Scalper has focus; they cannot be bound as trading keys. | `scalperBody.test.tsx`, "toggles panes with the digit keys…" | Changed (3.35.0) |
| 53 | Pane layout, quantity, aggregation and the bars live in memory and are lost on reload. | All of it is kept in the widget config (pane drags and divider moves save once they end). | `scalper/config.test.ts`; `scalperBody.test.tsx` | Changed (3.35.0) |
| 54 | The last price prints with two decimals and pane prices use fixed thresholds (one decimal from 1000). | Rows print with the decimals of the step; prints (the last price, the tape) with the decimals they came with. | `Scalper.tsx` (`printDecimals`) | Changed (3.35.0) |
| 55 | The canvas draws every theme in one fixed dark palette. | It takes the book and price colors of the terminal theme and redraws when the theme changes. | `scalper/draw.ts` (`readScalperColors`) | Changed (3.35.0) |
| 56 | Session P&L adds fees of every currency as one number; a fill that closes a derivatives position opened before the session opens a position that does not exist, and later fills realize against it; it reads at most 500 fills. | Fees in the settlement currency only, other fee currencies named; the size before the day is settled once from a position read and a fills read that started after it, and fills that close it are counted, not realized; a fill closes what the day opened first; today's total is what the day realized plus what it still holds at the last print, not the older position's open P&L; the contract size applies, and an unknown one or an inverse contract shows no P&L; fills are read on from the newest one held, page after page, and shown once all pages are in. | `scalper/pnl.test.ts`; `data/client.test.ts`, "reads own fills…" | Changed (3.35.0) |
| 57 | Tick candles are cut from the start of a sliding window, so each new print moves every candle by one; the tape lists tick candles. | Candles are cut at fixed places in the stream, so a print only grows the last one; the tape lists prints (the fills of one taker order summed) with a size filter. | `scalper/model.test.ts`, "cuts candles at fixed places…", "lists the newest prints first…" | Changed (3.35.0) |
| 58 | Order size, Buy and Sell are in the toolbar and again in the bottom bar's order section. | Once, in the toolbar; the bottom bar shows the position and today's P&L, and a status line reports each action. | `scalperBody.test.tsx` | Changed (3.35.0) |
| 59 | Place Order offers a Stop tab and an attached stop loss and take profit. The stop goes out as the ccxt type `stop`, which most exchanges do not know and the demo account refuses (it takes no trigger orders), and the protective legs go out at the full size right after the entry, before it is known to have filled. | Market and Limit only, the order types of `orders.place` (contract 1.4.0), so nothing is offered that cannot reach the exchange. Trigger orders and a time in force come back with a contract change. | `orderform/config.ts` (`ORDER_TYPES`); `orderFormBody.test.tsx` | Changed (3.36.0) |
| 60 | A sell on a derivatives market is checked against the base currency holdings, so a short is refused with "Insufficient BTC"; the amount is valued as base currency, not contracts. | On derivatives the amount is in contracts, valued with the contract size (an inverse contract by its size alone); margin is left to the exchange, and Available shows the margin currency. | `orderform/model.test.ts`, "counts contracts…", "leaves derivatives margin…"; `orderFormBody.test.tsx`, "does not block a derivatives sell…" | Changed (3.36.0) |
| 61 | Exchange steps above 1 are taken for digit counts and dropped, so a 5-dollar tick or a 10-contract lot is not applied and the order goes out off the grid. | `market.info` gives real steps for the tick-size and decimal-places precision modes of ccxt, and any positive step is used. A venue with significant-digit precision reports no step: the amount and price then go out as typed and ccxt rounds them on the server. | `trading/orderMath.test.ts`, "uses steps above 1 as they are" | Changed (3.36.0) |
| 62 | A buy is refused when the balance does not cover its value plus the fee at the venue's taker rate (or a 0.1% guess), valued at the price typed. | `market.info` carries no fee: a buy is refused only when the balance does not cover the order itself, valued as it will be sent (the amount floored, the price rounded for its side); a balance short of the fee at an assumed 0.1% is a warning under Buy, since the real rate, or a fee taken in another currency, may still be covered. The minimum value is checked the same way, per side. | `orderform/model.test.ts`, "blocks a spot order the balance cannot cover…", "checks each side as it will be sent…", "applies the price limits to the price each side sends" | Changed (3.36.0) |
| 63 | Confirm before submit opens the browser's blocking `window.confirm`. | The confirmation is part of the form: the order as it will be sent ("Buy 0.002 BTC at 86,617.42 USDT?") with Cancel and Confirm; an edit withdraws it. | `orderFormBody.test.tsx`, "asks once more when confirmation is on…" | Changed (3.36.0) |
| 64 | Post only and reduce only are only defaults in the settings, with no switch in the form, and reduce only is sent on spot too. | Both are switches in the form, seeded from the settings: post only for limit orders, reduce only on derivatives markets only. | `orderFormBody.test.tsx`, "rounds a limit sell price up, sends post only, and never reduce only on spot" | Changed (3.36.0) |
| 65 | Prices and amounts show in a compact form (88.39K USDT), and one Max Amount follows the side of the last click (a buy until then). | Prices and amounts with the decimals of the instrument's steps (88,385.12 USDT); Holdings and Max buy show together and a click puts either into the amount; the exchange's answer and Buy and Sell stay in view while the fields scroll. | `orderFormBody.test.tsx`, "puts the largest buy or the holdings into the amount…" | Changed (3.36.0) |
| 66 | The Balance widget and the balance footer read the "trading" and "funding" wallets of each account, and both reads return the spot wallet (the client maps funding to spot, and the server's fetchBalance ignores the wallet), so the total counts the spot wallet twice: $98,433.81 on the demo stack, where the spot wallet is worth $49,216.90. | Each account's spot wallet is read once (`account.balances`, `market: 'spot'`). The funding wallet waits for the server to honor `wallet` (API v2 ignores it too). | `portfolio/holdings.test.ts`; `portfolioBody.test.tsx`, "reads the spot and derivatives wallets…"; E2E region `portfolio` | Changed (3.37.0) |
| 67 | The derivatives wallet is not counted. | The derivatives wallet is read too (`market: 'futures'`); a unified account, whose two reads return the same wallet (same coins with the same total, free and used amounts), is counted once; an exchange with no derivatives wallet fails that read quietly. API v2 does not say which wallet answered, so two separate wallets holding exactly the same amounts are counted once too, until the server names the wallet. | `portfolio/holdings.test.ts`, "counts a unified account once…" | Changed (3.37.0) |
| 68 | The footer's hourly snapshots (IndexedDB `profitmaker-portfolio`) hold the doubled total, so today's change would jump by half at the cutover. | The SolidJS client keeps its own snapshot history (`profitmaker-portfolio-v2`) and does not carry the React one over. | `portfolio/history.test.ts`; `portfolioBody.test.tsx`, "shows the total and today's change…" | Changed (3.37.0) |
| 69 | The Balance settings drawer says "Portfolio settings coming soon...". | One setting: assets worth less than a USD threshold are hidden from the table (the total and the donut still count them). | `portfolioBody.test.tsx`, "hides assets under the threshold…", "saves the dust threshold…" | Changed (3.37.0) |
| 70 | At the default size (800×350) the donut fills the body and the table is out of view. | The donut sits next to the table once the widget is wide enough (a container query), so the assets show at the default size. | E2E `default` (region `portfolio`) | Changed (3.37.0) |
| 71 | Assets show their first three letters. | Coin logos from logos.marketmaker.cc (`/coin-logos/sm/<coin>.webp`), the letters when there is no logo. | `Portfolio.tsx` (`CoinIcon`) | Changed (3.37.0) |
| 72 | EUR, GBP, JPY, CNH, CHF, AUD, CAD and BRL stablecoins are valued 1:1 in USD (1000 JPYC as $1000). | Only USD-pegged coins count 1:1; the others are priced through their USD market like any coin. A market without a bid now counts as a failed update that keeps the previous price, and the footer stores no snapshot while a price could not be read or a wallet is still out. | `portfolio/prices.test.ts`, "prices a non-USD stablecoin…"; `portfolioBody.test.tsx`, "stores no snapshot while…" | Changed (3.37.0) |
| 73 | Transaction History names each account by its id: it prints `account.email || account.id`, and a central account has no email. | The account's name (else its exchange), the exchange and the wallet: binance • Paper Binance • funding. | `transactionHistoryBody.test.tsx`, "reads every wallet of every account…"; E2E `default` (region `transaction-history`) | Changed (3.39.0) |
| 74 | Transaction History reads one ledger per account, the default spot one, one account after another, so futures and funding movements are missing. | The spot, derivatives and funding ledgers of every account at once through `account.ledger`; a movement read from two wallets (a unified account) is listed once; a note says when a wallet answered the full 100 movements, so older ones are not shown. | `transactionHistoryBody.test.tsx`; `ledger.ts` | Changed (3.39.0) |
| 75 | A failed account is dropped without a word (each read catches its own error, so the error state never shows), amounts are padded to four or six decimals (-1000.0000 USDT) and times show hours and minutes in the browser zone. | A note per account that could not be read, the error with a Retry when none could; amounts with the digits they carry (-1,000 USDT, 0.000125 BTC); times with seconds in the terminal time zone, the date and milliseconds on hover; Today and Yesterday move at midnight. | `transactionHistoryBody.test.tsx`, "says which account could not be read…"; `transactions/model.test.ts` | Changed (3.39.0) |
| 76 | The funding wallet is never counted: both React reads return the spot wallet (see fix 66), and the server ignored the wallet until contract 1.5.0. | Balance reads the funding wallet too (`account.balances` with `wallet: 'funding'`); a funding read equal to the spot or derivatives wallet of the account (an exchange without a separate one) is counted once. A derivatives or funding read refused as unsupported or not allowed counts as no such wallet; any other failure (a timeout, a rate limit, an internal error) is shown and keeps the hourly snapshot waiting, so a baseline never leaves a wallet out. The demo total gains the 1,000 USDT moved to funding: $55,063.10. | `holdings.test.ts`, "skips a funding read that repeats…"; `portfolioBody.test.tsx`, "counts a funding wallet of its own…", "waits for a wallet whose first read timed out…" | Changed (3.39.0) |
| 77 | The time in force is a setting only (GTC, IOC, FOK, DAY) and goes out with every order, a market order and a post only one too, though the server dropped it. | A per-order select beside Post only for limit orders, opening on the setting (GTC, IOC or FOK; a React DAY opens on GTC). Post only orders rest on the book, so they stay GTC: the select locks while it is on, and IOC or FOK turns post only off. The outcome says why an IOC or FOK order was canceled. | `orderFormBody.test.tsx`, "sends the time in force…", "turns post only off…" | Changed (3.39.0) |
| 17 | The chart's time axis is always UTC, whatever the terminal's time zone. | The time axis follows the terminal's time zone (one offset for the whole chart). | `chartBody.test.tsx` (the engine gets `prefs.tz`) | Changed (3.28.0) |

## Third-party modules

The SDK change in Phase 5 breaks modules built on the React SDK. As of 2026-12-19:

- npm: no third-party packages; only our own `profitmaker-module-listing`.
- GitHub: `profitmaker-module-alphai-news` by an external author (#207). It uses `useWidgetGroup`, the authenticated terminal fetch and a server route. #207 asks for a group subscription in the v2 mount API; its three steps are the acceptance test of the v2 module example.

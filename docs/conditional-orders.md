# Conditional orders

The server keeps take profit, stop loss, trailing stop and trigger orders and places them itself when the price crosses (contract 1.8.0). The exchange sees nothing until an order fires. They therefore work on every exchange, also one without such order types, and they fire while no terminal page is open.

## Commands

| Command | Access | What it does |
|---|---|---|
| `conditional.create` | trade (terminal page) | Keeps an order: `kind` is `take_profit`, `stop_loss`, `trailing_stop` or `trigger`. The other fields: `side` and `amount` of the order placed on fire, `order_type` (`market`, or `limit` with `limit_price`), `reduce_only`, `oco_group` and `without_sign_in_us` ([Sign-in](#sign-in)). A fixed level takes `trigger_price` and `when` (`above` or `below`). A trailing stop takes `trail_percent` or `trail_amount`: a sell trails below the highest price since it started, a buy above the lowest. A take profit, a stop loss or a trailing stop can take `steps` instead: a distance that changes with time ([Distance by time](#distance-by-time)). |
| `conditional.list` | read | Your orders: `status: "active"` (the default) or `"all"`, newest first. |
| `conditional.cancel` | trade (terminal page) | Stops watching an active order; nothing goes to the exchange. |

An agent can list conditional orders (MCP `conditional_list`) but cannot create or cancel them. For an order it uses `orders_propose` (see [mcp.md](mcp.md)).

## How it works

- **Prices:** every active order watches the last price of its symbol's ticker through the server's stream hub. The pages share that one upstream source.
- **Firing once:** when the price crosses, the order moves from `active` to `triggered` in one database statement. It therefore fires once, even with two server processes or two quick ticks. If the database does not answer, the order stays on watch and the server tries again. The server then places it with the owner's keys, fetched from the account service server-to-server with trade access, and marks it `placed` (with the exchange order id) or `failed` (with the exchange's reason). The client order id is `pm` plus the order id, so the order can be traced on the exchange.
- **OCO:** an order that is placed cancels the active orders of its `oco_group`, such as a take profit and a stop loss on one position. Only one order of a group is on its way to the exchange at a time: if the price reaches the second one meanwhile, that one waits for the outcome of the first. A failed take profit leaves the stop loss on guard.
- **Restarts:** active orders live in the `conditional_orders` table and are watched again at start. A trailing stop's best price is saved at most every 5 seconds, and each save reaches the owner's open pages as a `conditional_order` change.
- **An interrupted order:** a stop of the server waits up to 8 seconds for the orders on their way to the exchange. An order cut off before its outcome was saved stays `triggered`. At the next start the server looks it up on the exchange by its client order id and marks it `placed` or `failed`. It never sends the order a second time. While the exchange does not answer, or the owner is not signed in, it tries again for up to 24 hours. If the exchange cannot look up an order by its client id, the order becomes `failed` with a text that asks the owner to check their orders.
- **Groups created leg by leg:** a leg whose group already has a placed order is canceled at once (CONFLICT), so a stop loss created just after its take profit was placed never stays armed. A sibling still being placed does not cancel it: if that placement fails, the new leg keeps guarding.
- **Owner:** an order keeps the SSO identity that created it. That identity's keys place it, so the account must still allow trading when it fires.
- **Pages:** every change arrives as `state:changed` with the domain `conditional_order` and a `ConditionalOrder`.
- **Limit:** at most 50 active orders per user.

## Distance by time

The distance of a take profit, a stop loss or a trailing stop can change with time after the entry: for example 10% for the first 30 seconds, then 2%, and 0.5% from the first minute on (contract 1.25.0).

- **Steps.** `conditional.create` takes `steps`, a list of 1 to 10 `{ "after_us": …, "percent": … }`. Each says from when, in microseconds since the order was created, its distance holds. The first starts at 0, each next one later than the one before it, the last at most 30 days after the order. The steps take the place of `when`, `trigger_price`, `trail_percent` and `trail_amount`. A distance may grow as well as shrink.
- **What the percent is counted from.** For a take profit and a stop loss it is `entry_price`, which is then required. For a trailing stop it is the best price since the order was created, so a new step keeps that best price and changes only how far behind it the stop is. A trail is at most 50%.
- **When a step starts**, the server saves the new level (`trigger_price`) or the new trail (`trail_percent`) and sends the order to the owner's open pages. It checks the last price at once, without waiting for the next trade, if that price is at most 60 seconds old. If the price is already past the new level, the order fires.
- **After a restart** the server goes on with the step that is due by then. The time runs on while the server is down.
- **At market only.** An order with steps goes out as a market order. The exchange cannot keep it, so the server always does ([Kept by the exchange](#kept-by-the-exchange-contract-190)).
- **Old servers.** `features.conditional_steps` in `GET /api/runtime` is true where the server takes steps. Place Order does not offer them elsewhere.

## Sign-in

Where exchange keys come from a separate key service (`EXCHANGE_KEYS_URL`), it gives them only with the owner's session token. An order can then fire only while the server holds a valid sign-in of its owner, or while the order has [its own permission](#orders-that-fire-without-the-sign-in):

- The server keeps the newest sign-in of a user while they have an active order, in memory only (see [security.md](security.md#sign-ins-held-for-work-with-no-request)). Opening the terminal renews it, and a terminal that stays open renews it by itself before it ends.
- `sign_in_until_ts_us` on an active order (contract 1.15.0) says when the held sign-in ends: a time in the past, or 0 when the server holds none, means that the order fails if the price is reached now. It is null where there is no such limit.
- If the price is reached with no valid sign-in and no permission of the order, because it has ended or because the server restarted and the owner has not opened the terminal since, the order ends as `failed` with that reason and nothing is sent to the exchange.
- `features.conditional_needs_sign_in` in `GET /api/runtime` is true on such a server. Place Order says so before an order is set, and names the time after it is.
- An order kept by the exchange (below) does not depend on this.

### Orders that fire without the sign-in

The owner can let one order work also after they sign out or the server restarts (contract 1.24.0):

- **Set per order.** `conditional.create` takes `without_sign_in_us`: for how long from now, from one minute up to the longest term of the server. In Place Order this is "Without sign-in": No, 1, 7, 30 or 90 days, as far as the server allows. The widget remembers the choice; it starts at No.
- **A permission at the key service.** While the owner is signed in, the server asks the key service for a standing grant: it opens the keys of that account to this server only, for trading, until its end. The server keeps the id of the grant with the order. When the price is reached, it takes the keys with the grant, and with the held sign-in if the grant is refused.
- **It ends with the order.** Once the order is placed, failed or canceled, the server revokes the grant. If the key service does not answer then, the server tries again every hour and at start, until the grant has run out by itself. The key service refuses a grant whose owner has lost trade access to the account.
- **Until when.** `without_sign_in_until_ts_us` on an active order is the end the key service gave. `sign_in_until_ts_us` is the later of this and the end of the held sign-in. After both, the order fails if the price is reached.
- **The longest term** is `PROFITMAKER_ORDERS_WITHOUT_SIGN_IN_DAYS` on the server ([configuration.md](configuration.md#single-sign-on-marketmaker-accounts)): 90 days unless set, 0 to allow none. The key service has a limit of its own, and the shorter one holds. A page reads the server's limit from `limits.conditional_without_sign_in_us` in `GET /api/runtime`.
- **When it is refused.** `conditional.create` then keeps no order and says why: `BAD_REQUEST` above the longest term, `NOT_SUPPORTED` when this server allows none, `FORBIDDEN` when the key service gives none. For the take profit and stop loss of an entry that has already filled, Place Order sets them again without the permission, so the position stays protected, and says so.

The server keeps no orders for an account whose keys a person confirms each time (`attended: true` in `accounts.list`, contract 1.21.0; today the accounts of the [`keybook`](key-sources.md#keybook) source). `conditional.create` answers `NOT_SUPPORTED`. In Place Order, protection of such an account is always kept by the exchange, and the form says so when the exchange cannot keep it.

## In the terminal

- **Place Order:**
  - On a market order, Take profit and Stop loss (fixed or trailing) take a percent from the entry or a price. For a trailing stop the value in the quote currency is the distance behind the best price, not a level. The form shows where each lands for a buy and a sell now.
  - "By time" next to either of them replaces the one distance with up to 10 steps: a percent and until when it holds (`30s`, `5m`, `1h`, `1d`; a plain number is seconds). The last step has no end. It starts from 10% until 30s, 2% until 1m, 0.5% after that; the widget remembers your steps once an order was sent with them. The time counts from the fill of the entry.
  - Nothing is sent when a level sits on the wrong side of the entry at the current price. The fill price can differ: if the fill moves past a level, the entry stays filled and the form says that the protection was not set.
  - Once the entry fills, the levels become conditional orders for the filled amount, in one OCO group.
  - The Stop type keeps a market order until the price reaches its level.
  - The pair's active conditional orders are listed in the form with Cancel.
- **User Trading Data:** the Orders tab lists the active conditional orders of the shown accounts above the exchange orders, as WATCHING, with the level or the trail and Cancel. An order with steps says "by time"; its tooltip lists them.
- **DOM Ladder and Scalper:** a tag (TP, SL, TS, STP) sits in the own-orders column of the side the order places, on the first row the price must reach for it to fire: rounded up for one that fires at or above its level, down for one at or below. A trailing stop sits at its level behind the best price the server saw; the server sends each new best price when it saves it, at most every 5 seconds. Orders of one OCO group on one row count once. A click on the cell cancels them with your orders there.
- **Toasts:** a fired order shows a toast, and a refused one shows a toast that stays.

## Kept by the exchange (contract 1.9.0)

Where the exchange can keep them itself, `orders.place` takes them and the server sends nothing later:

- `trigger_price` with `trigger_when` (above or below): a trigger order that waits on the exchange, then goes out as its type.
- `take_profit` and `stop_loss` (`{ trigger_price }`): attached to the entry; once it fills, the exchange closes it at the level.
- `market.info` says for each market what the exchange can: `trigger_orders` and `attached_tp_sl`. Anything else is refused with NOT_SUPPORTED before it is sent, and `conditional.create` keeps it on the server.
- Where `market.info` says `order_leverage`, a conditional order takes `leverage` too: the server keeps it and sends it with the order it places ([which exchanges](api-v2.md#http)). A take profit or a stop loss closes a position and needs none.
- The demo provider's paper exchange runs both, so the flow can be checked without real money.
- In Place Order, "Kept by Server | Exchange" picks one (saved per widget). The exchange keeps them while our server is down; the server keeps them on any exchange, trailing stops too.

What each exchange keeps:

| Exchange | Trigger orders | Take profit and stop loss with the entry |
|---|---|---|
| Binance | spot, USDT-margined and coin-margined contracts | no |
| Bybit | spot and contracts | contracts; on spot with a limit order only |
| OKX | spot and contracts | contracts; on spot except with a market buy |
| Bitget | spot except market buys, USDT-margined contracts; not on a unified account | USDT-margined contracts |
| Gate | spot except market buys, contracts; a spot one expires after 24 hours | no |
| KuCoin | spot and futures | futures, with a buy only |
| HTX | spot limit orders, coin-margined perpetuals | no |
| BingX | spot and perpetuals | perpetuals |
| Hyperliquid | no | perpetuals |

- Every other exchange says no, also where ccxt offers it: ccxt gives one name to different orders, so an exchange joins the table once the request it gets has been read (`packages/server/src/providers/ccxtTriggers.ts`). None of them was tried with real money yet ([#315](https://github.com/suenot/profitmaker/issues/315)).
- The levels watch the last price where the exchange lets the order choose. Hyperliquid watches its mark price, and attached levels on Bitget follow the exchange's default.
- A trigger order cannot carry a take profit or a stop loss of its own.
- `account.orders` lists the waiting trigger orders with `trigger_price`, and `orders.cancel` cancels them like any other.
- Options have neither.

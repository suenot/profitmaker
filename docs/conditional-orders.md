# Conditional orders

The server keeps take profit, stop loss, trailing stop and trigger orders and places them itself when the price crosses (contract 1.8.0). The exchange sees nothing until an order fires. They therefore work on every exchange, also one without such order types, and they fire while no terminal page is open.

## Commands

| Command | Access | What it does |
|---|---|---|
| `conditional.create` | trade (terminal page) | Keeps an order: `kind` is `take_profit`, `stop_loss`, `trailing_stop` or `trigger`. The other fields: `side` and `amount` of the order placed on fire, `order_type` (`market`, or `limit` with `limit_price`), `reduce_only` and `oco_group`. A fixed level takes `trigger_price` and `when` (`above` or `below`). A trailing stop takes `trail_percent` or `trail_amount`: a sell trails below the highest price since it started, a buy above the lowest. |
| `conditional.list` | read | Your orders: `status: "active"` (the default) or `"all"`, newest first. |
| `conditional.cancel` | trade (terminal page) | Stops watching an active order; nothing goes to the exchange. |

An agent can list conditional orders (MCP `conditional_list`) but cannot create or cancel them. For an order it uses `orders_propose` (see [mcp.md](mcp.md)).

## How it works

- **Prices:** every active order watches the last price of its symbol's ticker through the server's stream hub. The pages share that one upstream source.
- **Firing once:** when the price crosses, the order moves from `active` to `triggered` in one database statement. It therefore fires once, even with two server processes or two quick ticks. The server then places it with the owner's keys, fetched from the account service server-to-server with trade access, and marks it `placed` (with the exchange order id) or `failed` (with the exchange's reason). The client order id is `pm` plus the order id, so the order can be traced on the exchange.
- **OCO:** an order that is placed cancels the active orders of its `oco_group`, such as a take profit and a stop loss on one position. A failed take profit leaves the stop loss on guard.
- **Restarts:** active orders live in the `conditional_orders` table and are watched again at start. A trailing stop's best price is saved at most every 5 seconds, and each save reaches the owner's open pages as a `conditional_order` change.
- **Groups created leg by leg:** a leg whose group already has a placed order is canceled at once (CONFLICT), so a stop loss created just after its take profit was placed never stays armed. A sibling still being placed does not cancel it: if that placement fails, the new leg keeps guarding.
- **Owner:** an order keeps the SSO identity that created it. That identity's keys place it, so the account must still allow trading when it fires.
- **Pages:** every change arrives as `state:changed` with the domain `conditional_order` and a `ConditionalOrder`.
- **Limit:** at most 50 active orders per user.

## Sign-in

Where exchange keys come from a separate key service (`EXCHANGE_KEYS_URL`), it gives them only with the owner's session token. An order can then fire only while the server holds a valid sign-in of its owner:

- The server keeps the newest sign-in of a user while they have an active order, in memory only (see [security.md](security.md#sign-ins-held-for-work-with-no-request)). Opening the terminal renews it, and a terminal that stays open renews it by itself before it ends.
- `sign_in_until_ts_us` on an active order (contract 1.15.0) says when the held sign-in ends: a time in the past, or 0 when the server holds none, means that the order fails if the price is reached now. It is null where there is no such limit.
- If the price is reached with no valid sign-in, because it has ended or because the server restarted and the owner has not opened the terminal since, the order ends as `failed` with that reason and nothing is sent to the exchange.
- `features.conditional_needs_sign_in` in `GET /api/runtime` is true on such a server. Place Order says so before an order is set, and names the time after it is.
- An order kept by the exchange (below) does not depend on this.

The server keeps no orders for an account whose keys a person confirms each time (`attended: true` in `accounts.list`, contract 1.21.0; today the accounts of the [`keybook`](key-sources.md#keybook) source). `conditional.create` answers `NOT_SUPPORTED`. In Place Order, protection of such an account is always kept by the exchange, and the form says so when the exchange cannot keep it.

## In the terminal

- **Place Order:**
  - On a market order, Take profit and Stop loss (fixed or trailing) take a percent from the entry or a price. For a trailing stop the value in the quote currency is the distance behind the best price, not a level. The form shows where each lands for a buy and a sell now.
  - Nothing is sent when a level sits on the wrong side of the entry at the current price. The fill price can differ: if the fill moves past a level, the entry stays filled and the form says that the protection was not set.
  - Once the entry fills, the levels become conditional orders for the filled amount, in one OCO group.
  - The Stop type keeps a market order until the price reaches its level.
  - The pair's active conditional orders are listed in the form with Cancel.
- **User Trading Data:** the Orders tab lists the active conditional orders of the shown accounts above the exchange orders, as WATCHING, with the level or the trail and Cancel.
- **DOM Ladder and Scalper:** a tag (TP, SL, TS, STP) sits in the own-orders column of the side the order places, on the first row the price must reach for it to fire: rounded up for one that fires at or above its level, down for one at or below. A trailing stop sits at its level behind the best price the server saw; the server sends each new best price when it saves it, at most every 5 seconds. Orders of one OCO group on one row count once. A click on the cell cancels them with your orders there.
- **Toasts:** a fired order shows a toast, and a refused one shows a toast that stays.

## Kept by the exchange (contract 1.9.0)

Where the exchange can keep them itself, `orders.place` takes them and the server sends nothing later:

- `trigger_price` with `trigger_when` (above or below): a trigger order that waits on the exchange, then goes out as its type. The server sends it through ccxt's `stopLossPrice` (a buy above, a sell below) or `takeProfitPrice` (the other way).
- `take_profit` and `stop_loss` (`{ trigger_price }`): attached to the entry through ccxt's `takeProfit` and `stopLoss`.
- `market.info` says what the exchange can: `trigger_orders` (ccxt `has.createStopLossOrder` and `createTakeProfitOrder`) and `attached_tp_sl` (`has.createOrderWithTakeProfitAndStopLoss`). Elsewhere the server refuses with NOT_SUPPORTED before anything is sent.
- The demo provider's paper exchange runs both, so the flow can be checked without real money.
- In Place Order, "Kept by Server | Exchange" picks one (saved per widget). The exchange keeps them while our server is down; the server keeps them on any exchange, trailing stops too.

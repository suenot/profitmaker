# Known issues

What does not work yet, or works with a catch. We keep this list short and
current. If you hit something that is not here, open an issue on
[GitHub](https://github.com/suenot/profitmaker/issues).

## Trading

- **"Order not confirmed": check before you place it again.** The exchange or
  the server did not answer in time, or the connection broke. The order may
  still have been placed. The server looks for it on the exchange for a few
  seconds and shows it as placed when it finds it. This message means it was not
  found, or that this exchange or this kind of order (one that waits for a
  trigger) cannot be looked up. The terminal reads your account again at once:
  look at the open orders and positions first. A transfer without an answer works the
  same way: check both wallets.
- **Amount rounding on some exchanges.** A few exchanges describe precision as a
  number of significant digits, not as a step size (Bitfinex is one). The order
  form then shows no lot size and allows up to 8 decimals, and the exchange may
  round the amount further. Check the amount in the open orders after you send.

## Dashboards

- **No offline queue.** Changes made while the server is unreachable stay in the
  page and are not sent later. When the connection is back, the page loads the
  server's state.

## Agents and remote control

- `ui_*` MCP tools need a browser tab open on the same server and user.
- An agent token cannot place orders. The agent proposes an order, and you confirm
  it in the terminal.

Details: [Remote control](remote-control.md).

## Modules

- **Modules are fully trusted code.** A module's backend runs inside the server
  process with the server's rights. Install only modules you would run as your
  own code. Module installs are limited to admins for this reason.
- **The SDK is not on npm yet.** Modules build only inside the repo's
  `modules/` folder, where the workspace provides `@profitmaker/module-sdk`.
- **The template still says "Example".** After `module scaffold`, change
  `displayName` and `description` in the module's `package.json`.

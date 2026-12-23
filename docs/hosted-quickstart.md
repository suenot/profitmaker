# Hosted quickstart

The fastest way to see Profitmaker is the copy we run at
[terminal.marketmaker.cc](https://terminal.marketmaker.cc). Nothing to install.

## 1. Open the terminal and sign in

Go to [terminal.marketmaker.cc](https://terminal.marketmaker.cc) and click
**Login with MarketMaker** in the top right. You sign in once at
`auth.marketmaker.cc`, and the same account works across the MarketMaker
products. The terminal needs the sign-in even for public market data, because
every request goes through its server.

## 2. Look around

The default dashboard has a chart, an order book and a trades feed. Your
dashboards are saved to your account and follow you to any browser.

## 3. Connect an exchange account

Click the key button in the header to open **Exchange accounts**. Pick the
exchange, give the account a name, paste the API key and secret (and the
passphrase, for an exchange that has one), and save.

The keys go to the MarketMaker vault and are not kept in the browser. The
terminal server fetches them only when it needs to sign a request for you.
Start with a read-only key, and turn on trading only when you are ready.

The same panel renames an account, replaces its keys, makes it read only,
removes it, and shares it with another MarketMaker user by email. Somebody you
share with never sees your keys. To let them read balances and orders without
trading, add a read-only key pair to the account first.

Once the account is added, the portfolio, balances and order widgets can use
it.

## 4. Make the layout yours

- Right-click on an empty part of the canvas to add a widget.
- Drag a widget by its title bar, resize it from the corner. Widgets snap to
  the grid.
- Put widgets in a group (the colored dot in the widget header). Change the
  pair in one widget of the group and every widget in it follows.
- Add more dashboards as tabs, for example one per strategy.

[Build your first dashboard](guide-first-dashboard.md) walks through a full
scalping layout step by step.

## 5. Choose your modules

Modules add widgets. On the hosted terminal its administrators install them for
everybody. Right-click the canvas and add the **Module Store** widget to see
what is installed and to switch a module on or off just for you. To install
modules of your own choice, run your own server: see [Modules](modules.md).

## Next

- Want an agent to build layouts for you: [Drive the terminal with an AI agent](guide-ai-agent.md).
- Want to change the code: [Self-host from source](getting-started.md).

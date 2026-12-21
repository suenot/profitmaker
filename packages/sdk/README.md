# @profitmaker/module-sdk

The SDK for Profitmaker terminal modules: npm packages with the `profitmaker-module` keyword. They add widgets and backend services, such as data providers, to a terminal server.

- `@profitmaker/module-sdk/v2` (2.0): framework-free widgets for the SolidJS terminal. A widget is `mount(el, ctx)`. The context holds the widget config, its group with an `AbortSignal` per change, the command catalog, market data, the theme and the module's own backend.
- `@profitmaker/module-sdk/solid`: `solidWidget(Component)` and `useGroup(ctx)` for widgets written in Solid 2.
- The package root (SDK 1): the manifest schema and the backend types. It also holds the React widget API of the React client, which goes away with the cutover to the SolidJS terminal (4.0).

The full reference, with the manifest, backend modules, provider modules, the context table and the move from SDK 1, is [docs/modules.md](../../docs/modules.md).

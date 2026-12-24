# Contributing to Profitmaker

Thanks for your interest in contributing. Profitmaker is an open source crypto
trading terminal: a server on Bun and a client on SolidJS 2.

## Getting started

```bash
git clone https://github.com/<your-username>/profitmaker.git
cd profitmaker
bun install

bun dev          # the client, on port 5173
bun server:dev   # the server, on port 3001
```

The server needs a database: SQLite in a file is enough. The demo market needs no
exchange and no keys. [Getting started](docs/getting-started.md) has both.

## Project structure

```
packages/
├── types/          the contract: schemas and types of everything on the wire
├── server/         the server: Elysia on Bun, commands, providers, the live stream
├── web/            the terminal: SolidJS 2, Vite, Tailwind
├── wm-core/        window geometry: drag, snap, resize, without a framework
├── sdk/            @profitmaker/module-sdk, for modules
├── cli/            the command line
├── mcp/            the MCP server for agents
├── demo-exchange/  the invented market of the demo mode
└── contract-tests/ tests of the API over HTTP and WebSocket, for any server that speaks it
server-rs/          the same API in Rust, in progress: see server-rs/README.md
modules/            modules developed here
templates/          the module template
e2e/                browser tests with reference screenshots
```

[Architecture](docs/architecture.md) says how the parts work together.

## Pull requests

1. Open an issue first for anything bigger than a small fix.
2. Branch from `master`.
3. Run the checks that CI runs:

   ```bash
   bun run lint
   bun run typecheck
   bun run test
   bun run contracts:check
   bun run build
   ```

4. Update the docs that describe what you changed.
5. Open a pull request that says what changed and why, with `Closes #<issue>`.

A change you can see needs a look in the browser. `bun run e2e --sqlite` compares the
terminal with reference screenshots; [e2e/README.md](e2e/README.md) says how to set
it up and how to update them.

## Code style

- TypeScript everywhere, `unknown` and a narrowing check instead of `any`.
- What crosses the wire has a schema in `packages/types/src/contract`. After a change
  there run `bun run contracts:build` and commit the result.
- An action on the server is a command in the catalog, so the terminal, the CLI and
  agents get it at once. Do not add a route for it.
- Solid 2, not Solid 1 and not React: components run once, state lives in signals and
  stores, derived values in memos. [State](docs/state-management.md) says what is
  stored where.
- Colours come from the theme's variables, never from a hard-coded value. See
  [theming](docs/theming.md).
- A test goes next to the file it covers. What a client of the API can see also gets a
  test in [packages/contract-tests](packages/contract-tests/README.md).

## Adding a widget

**In a module, without touching this repository.** This is the way for anything a
community would use, and for a widget with its own backend. Copy
`templates/module-template/` and follow [the first module guide](docs/guide-first-module.md)
and the [module reference](docs/modules.md).

**Built in.** Add the type in three places, and a test fails when the first two differ:

1. `packages/web/src/widgets/catalog.ts`: title, icon, menu section and default size;
2. `packages/web/src/widgets/registry.ts`: the lazy import of the component and of its settings;
3. `BUILTIN_WIDGET_TYPES` in `packages/types`: the list that the server offers to agents.

[Widgets](docs/widgets.md) describes what a widget gets and what it must do.

## Reporting issues

- **Bugs**: open a GitHub issue with the steps, the version from the bottom-left corner of the terminal and what you expected.
- **Security vulnerabilities**: email [suenot@gmail.com](mailto:suenot@gmail.com), not an issue.

## License

By contributing, you agree that your contributions are licensed under the MIT License with Commons Clause.

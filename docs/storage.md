# Storage

The server keeps users, sessions, dashboards, widgets, groups, settings, exchange
keys (encrypted) and conditional orders in one of two databases:

| Where it runs | Database | How it is chosen |
|---|---|---|
| Hosted terminal, self-hosted server | Postgres (postgres.js, drizzle `postgres-js`) | `DATABASE_URL=postgres://...` |
| Local install | SQLite (`bun:sqlite`, drizzle `bun-sqlite`) | `DATABASE_URL=file:<path>`, or no URL with `PROFITMAKER_MODE=local` (`$PROFITMAKER_HOME/data/profitmaker.sqlite`) |

Routes and services never build SQL: they call the repositories in
`packages/server/src/db` (`repos.dashboards.list`, `repos.settings.put`, ...).
One drizzle implementation serves both dialects (`drizzleRepos.ts`); what
differs lives in `pg.ts` and `sqlite.ts`:

- **Batch widget positions** (#95): Postgres sends one UPDATE that reads each row's position from a JSON document; SQLite writes the rows one by one inside a transaction.
- **Registration** (user, session and default workspace, #92): an async transaction on Postgres; on SQLite a synchronous one, because drizzle cannot hold a `bun:sqlite` transaction across awaits.

## Schemas and migrations

- Postgres: `src/db/schema/`, migrations in `drizzle/` (`bun run db:generate`), applied by `drizzle-kit migrate` when the container starts.
- SQLite: `src/db/schema-sqlite/`, migrations in `drizzle-sqlite/` (`bun run db:generate:sqlite`), applied by the server when it opens the file. The file uses WAL and foreign keys; its folder is created with mode 700.

A change to the schema goes into both folders and both migration sets in the
same change. `src/db/schemaParity.spec.ts` fails when the two schemas differ
in tables, columns, nullability or unique constraints. Column types map as:
uuid to text with a random UUID default, jsonb to text in JSON mode,
timestamptz to integer milliseconds read back as `Date`, boolean to 0 or 1.

## Tests

- `src/db/repositoryContract.ts` describes what every implementation must do. It runs on SQLite in memory under `bun test` (`src/db/sqlite.bun.test.ts`, part of `bun run test`) and on Postgres under vitest when `TEST_DATABASE_URL` points at a disposable database (`src/db/pg.spec.ts`).
- Route tests replace the repositories with fakes.
- `bun run e2e -- --sqlite` runs the browser suite with the server on a SQLite file instead of Postgres.

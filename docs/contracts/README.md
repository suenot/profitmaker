# Profitmaker data contract

The contract fixes the shape of the data that crosses process boundaries: the
server's `/api/v2` answers, the `/api/v2/stream` WebSocket messages, provider
capabilities and remote providers. The zod schemas in
`packages/types/src/contract` are the only source. This folder holds their JSON
Schema copy for services written in other languages.

- `v1/`: one file per schema (`Ticker.schema.json`, `OrderBookDelta.schema.json`, ...), draft 2020-12, with relative `$ref`s between files. `v1/index.json` lists them with the contract version.
- Rebuild after a schema change: `bun run contracts:build`. CI runs `bun run contracts:check` and fails when the files differ from the schemas.

## Rules

- **Time** is an integer `ts_us`: microseconds since the Unix epoch, UTC. `ts_precision` says how the source measured it: `ms` means the last three digits are zero and carry no information, so a client shows such a time without inventing microseconds. In TypeScript the type `TsUs` is branded: a millisecond number does not type-check where microseconds are expected; build values with `usFromMs` or `asTsUs`.
- **Names** are snake_case, so Rust and Python types generate without renames.
- **Objects stay open.** The JSON Schema copy does not forbid unknown fields: a minor version may add optional fields, and older readers must ignore them.
- **Versions.** `CONTRACT_VERSION` in `packages/types/src/contract/version.ts`. Minor: optional fields or new schemas. Major: a field removed, renamed or retyped; it gets a new folder (`v2/`). `GET /api/runtime` reports the version, and a client whose major differs from the server's asks for a reload.
- **Errors** have a code from `ErrorCode`. Clients branch on the code, never on the message.
- **Order books** stream as a snapshot with a `seq`, then deltas, each with the next `seq`. A level with amount 0 is removed. A client that sees a gap sends `resync` and gets a fresh snapshot.

## Checking a server

[packages/contract-tests](../../packages/contract-tests/README.md) runs against any server that promises this contract, in whatever language it is written.

## Generating types

- Rust: `cargo typify docs/contracts/v1/Ticker.schema.json` (typify), or quicktype for a whole folder.
- Python: `datamodel-codegen --input docs/contracts/v1 --input-file-type jsonschema --output contract_v1` (pydantic models).
- TypeScript: import from `@profitmaker/types/contract`; the web client uses `import type` so the schemas stay out of its bundle.

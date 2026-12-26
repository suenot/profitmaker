FROM oven/bun:1.4.5 AS base
WORKDIR /app

# Install dependencies
# bunfig.toml pins the hoisted linker the runtime stage relies on (#192).
COPY package.json bun.lock bunfig.toml ./
COPY packages/types/package.json packages/types/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
COPY packages/wm-core/package.json packages/wm-core/
COPY packages/demo-exchange/package.json packages/demo-exchange/
COPY packages/contract-tests/package.json packages/contract-tests/
COPY packages/web/package.json packages/web/
COPY templates/module-template/package.json templates/module-template/
# Workspaces glob includes modules/* — the lockfile records them, so every
# workspace package.json must exist before `bun install --frozen-lockfile`.
COPY modules/listing/package.json modules/listing/
RUN bun install --frozen-lockfile

# Copy all source
COPY . .

# Build the terminal. The server serves packages/web/dist unless STATIC_DIR says
# otherwise; an image without it would answer 404 instead of the terminal.
RUN bun run build && test -f packages/web/dist/index.html

# --- Production stage ---
FROM oven/bun:1.4.5-slim
WORKDIR /app

# oven/bun ships a non-root `bun` user (uid 1000) — own the tree so the server
# can run as it. .modules is a mount point for installed modules; pre-creating
# it owned by bun means a freshly created named volume inherits that ownership.
COPY --from=base --chown=bun:bun /app/node_modules ./node_modules
COPY --from=base --chown=bun:bun /app/packages ./packages
COPY --from=base --chown=bun:bun /app/package.json ./
RUN mkdir -p /app/packages/server/.modules && chown -R bun:bun /app/packages/server/.modules

# Server serves built frontend + API
ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

USER bun

# /health is auth-exempt (see src/index.ts). Uses bun rather than curl, which
# the slim image does not ship.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD bun -e "try { const r = await fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health'); process.exit(r.ok ? 0 : 1) } catch { process.exit(1) }"

# Apply committed migrations, then start. `migrate` replays reviewed migration
# files; the previous `push` auto-diffed the schema against the live prod DB on
# every boot and could drop columns. Fails closed — if migrations do not apply,
# the chain stops and the server never serves a half-migrated schema.
# exec: the server itself gets the signal of `docker stop` and ends cleanly.
CMD ["sh", "-c", "cd packages/server && bun drizzle-kit migrate && exec bun src/index.ts"]

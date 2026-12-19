import { defineConfig } from 'drizzle-kit';

/** SQLite dialect (local mode): bun run db:generate:sqlite writes drizzle-sqlite/. */
export default defineConfig({
  schema: './src/db/schema-sqlite/index.ts',
  out: './drizzle-sqlite',
  dialect: 'sqlite',
});

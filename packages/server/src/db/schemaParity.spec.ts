import { describe, expect, it } from 'vitest';
import { getTableConfig as pgConfig, type PgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as pg from './schema';
import * as sqlite from './schema-sqlite';

/** The SQLite schema mirrors the Postgres one: same tables, columns, nullability and unique constraints. */

const shape = (cfg: { name: string; columns: Array<{ name: string; notNull: boolean; primary: boolean; isUnique: boolean }>; uniqueConstraints: Array<{ getName(): string | undefined }> }) => ({
  table: cfg.name,
  columns: cfg.columns
    .map((c) => ({ name: c.name, notNull: c.notNull, primary: c.primary, unique: c.isUnique }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  unique: cfg.uniqueConstraints.map((u) => u.getName()).sort(),
});

describe('Postgres and SQLite schemas', () => {
  it('export the same tables', () => {
    expect(Object.keys(sqlite).sort()).toEqual(Object.keys(pg).sort());
  });

  for (const name of Object.keys(pg) as Array<keyof typeof pg>) {
    it(`${name}: same columns, nullability and unique constraints`, () => {
      const p = shape(pgConfig(pg[name] as PgTable) as never);
      const s = shape(sqliteConfig((sqlite as Record<string, unknown>)[name] as SQLiteTable) as never);
      expect(s).toEqual(p);
    });
  }
});

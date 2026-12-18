// Bun.sql vs postgres.js (the server's driver) and drizzle's bun-sql driver, on a throwaway database.
// Checks microsecond timestamps, bigint, a rolled back transaction and a small insert/select timing.
import { SQL } from 'bun';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/bun-sql';
import { bigint, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

const url = process.env.TRIAL_PG_URL;
if (!url) throw new Error('TRIAL_PG_URL is not set');
const tsUs = 1766091234567891n;

const bunSql = new SQL(url);
await bunSql`drop table if exists trial_ticks`;
await bunSql`create table trial_ticks (id serial primary key, symbol text not null, ts timestamptz(6) not null, ts_us bigint not null)`;
await bunSql`insert into trial_ticks (symbol, ts, ts_us) values ('BTC/USDT', timestamptz 'epoch' + ${tsUs.toString()}::bigint * interval '1 microsecond', ${tsUs.toString()}::bigint)`;

const describe = (r: Record<string, unknown>) => ({
  tsType: (r.ts as object)?.constructor?.name,
  tsValue: r.ts instanceof Date ? r.ts.toISOString() : String(r.ts),
  tsUsType: typeof r.ts_us,
  tsUsValue: String(r.ts_us),
  tsText: r.ts_text,
});
const q = 'select ts, ts_us, ts::text as ts_text from trial_ticks order by id limit 1';
const [bunRow] = await bunSql.unsafe(q);
const pg = postgres(url, { max: 4 });
const [pgRow] = await pg.unsafe(q);

let txRolledBack = false;
try {
  await bunSql.begin(async (tx) => {
    await tx`insert into trial_ticks (symbol, ts, ts_us) values ('ETH/USDT', now(), 1)`;
    throw new Error('roll back');
  });
} catch { txRolledBack = true; }
const [{ n }] = await bunSql`select count(*)::int as n from trial_ticks`;

const ticks = pgTable('trial_ticks', {
  id: serial('id').primaryKey(),
  symbol: text('symbol').notNull(),
  ts: timestamp('ts', { withTimezone: true, precision: 6, mode: 'string' }).notNull(),
  tsUs: bigint('ts_us', { mode: 'bigint' }).notNull(),
});
const db = drizzle({ client: bunSql });
const [dz] = await db.select().from(ticks).limit(1);

const N = 2000;
const rows = Array.from({ length: N }, (_, i) => ({ symbol: 'S' + i, ts_us: (tsUs + BigInt(i)).toString() }));
let t = performance.now();
for (const r of rows) await bunSql`insert into trial_ticks (symbol, ts, ts_us) values (${r.symbol}, now(), ${r.ts_us}::bigint)`;
const bunInsertMs = performance.now() - t;
t = performance.now();
for (const r of rows) await pg`insert into trial_ticks (symbol, ts, ts_us) values (${r.symbol}, now(), ${r.ts_us}::bigint)`;
const pgInsertMs = performance.now() - t;
t = performance.now();
const all1 = await bunSql`select * from trial_ticks`;
const bunSelectMs = performance.now() - t;
t = performance.now();
const all2 = await pg`select * from trial_ticks`;
const pgSelectMs = performance.now() - t;

console.log(JSON.stringify({
  bunSql: describe(bunRow), postgresJs: describe(pgRow),
  drizzleBunSql: { ts: dz?.ts, tsUs: String(dz?.tsUs), tsUsType: typeof dz?.tsUs },
  txRolledBack, rowsAfterRollback: n,
  timing: { rows: N, bunInsertMs: Math.round(bunInsertMs), pgInsertMs: Math.round(pgInsertMs), bunSelectMs: Math.round(bunSelectMs), pgSelectMs: Math.round(pgSelectMs), selected: [all1.length, all2.length] },
}));
await bunSql`drop table trial_ticks`;
await bunSql.close();
await pg.end();

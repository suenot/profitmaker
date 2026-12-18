// drizzle timestamptz in string and date mode: bun-sql driver vs postgres-js driver.
import { SQL } from 'bun';
import postgres from 'postgres';
import { drizzle as drizzleBun } from 'drizzle-orm/bun-sql';
import { drizzle as drizzlePg } from 'drizzle-orm/postgres-js';
import { pgTable, serial, timestamp } from 'drizzle-orm/pg-core';

const url = process.env.TRIAL_PG_URL!;
const bunSql = new SQL(url);
await bunSql`drop table if exists trial_ts`;
await bunSql`create table trial_ts (id serial primary key, ts timestamptz(6) not null)`;
await bunSql`insert into trial_ts (ts) values ('2025-12-18 20:53:54.567891+00')`;
const asString = pgTable('trial_ts', { id: serial('id').primaryKey(), ts: timestamp('ts', { withTimezone: true, precision: 6, mode: 'string' }).notNull() });
const asDate = pgTable('trial_ts', { id: serial('id').primaryKey(), ts: timestamp('ts', { withTimezone: true, precision: 6, mode: 'date' }).notNull() });
const pg = postgres(url);
const dB = drizzleBun({ client: bunSql });
const dP = drizzlePg({ client: pg });
const [bs] = await dB.select().from(asString);
const [bd] = await dB.select().from(asDate);
const [ps] = await dP.select().from(asString);
const [pd] = await dP.select().from(asDate);
console.log(JSON.stringify({
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  stored: '2025-12-18 20:53:54.567891+00',
  bunSqlString: bs.ts, bunSqlDate: bd.ts.toISOString(),
  postgresJsString: ps.ts, postgresJsDate: pd.ts.toISOString(),
  bunSqlStringInstantOk: new Date(bs.ts.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).getTime() === Date.UTC(2025, 11, 18, 20, 53, 54, 567),
}));
await bunSql`drop table trial_ts`;
await bunSql.close();
await pg.end();

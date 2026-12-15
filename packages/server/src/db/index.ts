import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL environment variable is not set');
}

const client = postgres(databaseUrl);
export const db = drizzle(client, { schema });

export { schema };
export type Database = typeof db;
/** An open transaction from `db.transaction`. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
/** The db or an open transaction: whatever runs the queries. */
export type DbExecutor = Database | Transaction;

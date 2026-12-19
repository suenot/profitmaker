import { beforeAll, describe, expect, it } from 'vitest';
import { defineRepositoryContract } from './repositoryContract';

/**
 * The repository contract against a real Postgres. Runs only when
 * TEST_DATABASE_URL points at a disposable database (the migrations are
 * applied there and test rows written); skipped otherwise.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Postgres repositories', () => {
  defineRepositoryContract({ describe, it, expect, beforeAll }, async () => {
    const { migrate } = await import('drizzle-orm/postgres-js/migrator');
    const { openPostgres } = await import('./pg');
    const opened = openPostgres(url!);
    await migrate(opened.db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname });
    return opened.repos;
  });
});

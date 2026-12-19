import { beforeAll, describe, expect, it } from 'bun:test';
import { openSqlite } from './sqlite';
import { defineRepositoryContract } from './repositoryContract';

// SQLite in memory with the committed migrations of drizzle-sqlite/.
defineRepositoryContract({ describe, it, expect, beforeAll }, async () => openSqlite(':memory:').repos);

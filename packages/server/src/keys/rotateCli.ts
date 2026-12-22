import { closeDatabase, repos } from '../db';
import { masterKeys } from './masterKeys';
import { rotateCredentials } from './rotate';

/** bun run keys:rotate (docs/key-sources.md): after KEYS_MASTER_KEY changed, with the old one in KEYS_MASTER_KEY_PREVIOUS. */
let failed = false;
try {
  const keys = masterKeys();
  if (!keys) throw new Error('KEYS_MASTER_KEY is not set: this server keeps no exchange accounts in its database');
  const { moved, unreadable } = await rotateCredentials(repos.credentials, keys);
  console.log(`${moved} ${moved === 1 ? 'account' : 'accounts'} sealed again with the current KEYS_MASTER_KEY`);
  if (unreadable > 0) {
    failed = true;
    console.error(`${unreadable} not opened by KEYS_MASTER_KEY or KEYS_MASTER_KEY_PREVIOUS: set the key they were saved with and run this again`);
  } else if (keys.previous) console.log('KEYS_MASTER_KEY_PREVIOUS can be removed now');
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : 'the keys were not rotated');
} finally {
  await closeDatabase();
}
process.exit(failed ? 1 : 0);

import type { DocHost } from '../persist/host';
import { createConnection } from './connection';
import { createDeals } from './deals';
import { createGroups } from './groups';
import { createHotkeys } from './hotkeys';
import { createNotifications } from './notifications';
import { createPrefs } from './prefs';
import { createUserSettings } from './userSettings';
import { createWorkspace } from './workspace';

/** Every persisted store of the terminal, on one document host. */
export function createStores(host: DocHost) {
  return {
    workspace: createWorkspace(host),
    groups: createGroups(host),
    deals: createDeals(host),
    connection: createConnection(host),
    hotkeys: createHotkeys(host),
    notifications: createNotifications(host),
    prefs: createPrefs(host),
    userSettings: createUserSettings(host),
  };
}

export type Stores = ReturnType<typeof createStores>;

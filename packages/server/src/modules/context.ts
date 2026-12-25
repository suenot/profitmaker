import { existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import type {
  BackendModuleContext,
  Disposable,
  ModuleJobs,
  ModulePermission,
  ModuleStorage,
} from '@profitmaker/module-sdk';

import { isDemoMode } from '../providers/demoMode';
import { providerRegistry } from '../providers/registry';

/**
 * Directory holding installed-module state files (`<id>.json`). One file per
 * module, lives under MODULES_DIR/state. Created lazily.
 */
function stateDir(modulesDir: string): string {
  const dir = join(modulesDir, 'state');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Per-module JSON storage. The whole key/value map is persisted to a single
 * file `<modulesDir>/state/<id>.json`. Writes are atomic (temp file + rename)
 * and debounced so a chatty module doesn't thrash the disk.
 */
class FileStorage implements ModuleStorage {
  private readonly file: string;
  private cache: Record<string, unknown> | null = null;
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<void> = Promise.resolve();

  constructor(modulesDir: string, id: string) {
    this.file = join(stateDir(modulesDir), `${id}.json`);
  }

  private load(): Record<string, unknown> {
    if (this.cache) return this.cache;
    if (existsSync(this.file)) {
      try {
        this.cache = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      } catch {
        this.cache = {};
      }
    } else {
      this.cache = {};
    }
    return this.cache;
  }

  private scheduleWrite(): Promise<void> {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.pending = new Promise<void>((resolve) => {
      this.writeTimer = setTimeout(() => {
        this.writeTimer = null;
        void this.flush().finally(resolve);
      }, 150);
    });
    return this.pending;
  }

  private async flush(): Promise<void> {
    const data = this.cache ?? {};
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    const dir = dirname(this.file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    await Bun.write(tmp, JSON.stringify(data, null, 2));
    // Atomic replace; rename is atomic within the same filesystem.
    await Bun.$`mv -f ${tmp} ${this.file}`.quiet();
  }

  async get<T = unknown>(key: string): Promise<T | null> {
    const data = this.load();
    return (key in data ? (data[key] as T) : null);
  }

  async set(key: string, value: unknown): Promise<void> {
    const data = this.load();
    data[key] = value;
    await this.scheduleWrite();
  }

  async delete(key: string): Promise<void> {
    const data = this.load();
    delete data[key];
    await this.scheduleWrite();
  }

  async all(): Promise<Record<string, unknown>> {
    return { ...this.load() };
  }

  /** Write what still waits for its turn: the module or the process is about to stop. */
  async settle(): Promise<void> {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
      await this.flush();
    }
  }
}

/**
 * Tracks every interval/timeout a module starts so they can be force-cleared
 * when the module stops or is disabled. A module that forgets to dispose a job
 * must not keep running after stop().
 */
class JobRegistry implements ModuleJobs {
  private readonly intervals = new Set<ReturnType<typeof setInterval>>();
  private readonly timeouts = new Set<ReturnType<typeof setTimeout>>();
  private running = 0;

  /** Timers that are set and jobs that run right now. */
  get live(): number {
    return this.intervals.size + this.timeouts.size + this.running;
  }

  private run(fn: () => void | Promise<void>): void {
    this.running += 1;
    const done = () => {
      this.running -= 1;
    };
    let result: void | Promise<void>;
    try {
      result = fn();
    } catch (err) {
      done();
      throw err;
    }
    // A rejected job is the module's problem; swallow it to keep the loop alive.
    void Promise.resolve(result).then(done, done);
  }

  every(ms: number, fn: () => void | Promise<void>, _name?: string): Disposable {
    const handle = setInterval(() => this.run(fn), ms);
    this.intervals.add(handle);
    return {
      dispose: () => {
        clearInterval(handle);
        this.intervals.delete(handle);
      },
    };
  }

  once(ms: number, fn: () => void | Promise<void>): Disposable {
    const handle = setTimeout(() => {
      this.timeouts.delete(handle);
      this.run(fn);
    }, ms);
    this.timeouts.add(handle);
    return {
      dispose: () => {
        clearTimeout(handle);
        this.timeouts.delete(handle);
      },
    };
  }

  /** Force-clear every outstanding job. Called from stop()/disable. */
  clearAll(): void {
    for (const h of this.intervals) clearInterval(h);
    for (const h of this.timeouts) clearTimeout(h);
    this.intervals.clear();
    this.timeouts.clear();
  }
}

/**
 * Thrown when a module calls a context API its manifest did not declare the
 * permission for. The manifest's `permissions` list is what the Module Store
 * shows the user, so the host holds the module to it.
 */
export class ModulePermissionError extends Error {
  readonly moduleId: string;
  readonly permission: string;
  constructor(moduleId: string, permission: string, what: string) {
    super(`module '${moduleId}' called ${what} without declaring the '${permission}' permission in its manifest`);
    this.name = 'ModulePermissionError';
    this.moduleId = moduleId;
    this.permission = permission;
  }
}

/**
 * Wrap an API object so every method call fails with ModulePermissionError.
 * Reading the property still works (a module may pass ctx around), only use fails.
 */
function deniedApi<T extends object>(moduleId: string, permission: ModulePermission, what: string): T {
  return new Proxy({} as T, {
    get: (_target, prop) => {
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return () => {
        throw new ModulePermissionError(moduleId, permission, `${what}.${String(prop)}()`);
      };
    },
  });
}

export interface BuiltContext {
  ctx: BackendModuleContext;
  /** Force-clear all jobs this module registered (called on stop/disable). */
  clearJobs(): void;
  /** Unregister every provider this module registered (called on stop/disable). */
  clearProviders(): void;
  /** How many jobs of this module are set or run right now. */
  liveJobs(): number;
  /** Write the storage changes that still wait for the debounce. */
  settleStorage(): Promise<void>;
}

/**
 * Build the BackendModuleContext handed to a module's `start(ctx)`. The
 * returned `clearJobs` is owned by the manager and invoked when the module is
 * stopped so background work cannot outlive the module.
 *
 * `permissions` is the manifest's declared list. Context APIs are gated on it:
 * ctx.storage needs 'storage', ctx.jobs needs 'jobs', ctx.providers.register
 * needs 'provider', ctx.ccxt.getInstance needs 'market-data' (or 'private-data'
 * / 'orders' when it is given API credentials). This keeps the declaration the
 * user saw honest; it is not a sandbox: backend code runs in the server process.
 */
export function buildBackendModuleContext(
  id: string,
  version: string,
  modulesDir: string,
  permissions: readonly ModulePermission[] = [],
): BuiltContext {
  const prefix = `[module:${id}]`;
  const log = {
    info: (...args: unknown[]) => console.log(prefix, ...args),
    warn: (...args: unknown[]) => console.warn(prefix, ...args),
    error: (...args: unknown[]) => console.error(prefix, ...args),
  };

  const granted = new Set<ModulePermission>(permissions);
  const jobs = new JobRegistry();
  const storage = new FileStorage(modulesDir, id);
  const dataDir = stateDir(modulesDir);

  // Track providers this module registers so they're all torn down on stop.
  const registeredProviderIds = new Set<string>();

  const ctx: BackendModuleContext = {
    id,
    version,
    log,
    routesPrefix: `/api/modules/${id}`,
    ccxt: {
      getInstance: async (config) => {
        // Demo mode serves invented data only; a real exchange stays out of reach.
        if (isDemoMode()) {
          throw Object.assign(new Error('ctx.ccxt is not available in demo mode'), { name: 'NotSupported' });
        }
        const withKeys = !!(config.apiKey || config.secret || config.password);
        if (withKeys ? !(granted.has('private-data') || granted.has('orders')) : !granted.has('market-data')) {
          throw new ModulePermissionError(
            id,
            withKeys ? 'private-data' : 'market-data',
            withKeys ? 'ctx.ccxt.getInstance() with API credentials' : 'ctx.ccxt.getInstance()',
          );
        }
        // Loaded on the first use: ccxt takes more memory than the rest of a module host.
        const { getCCXTInstance } = await import('../services/ccxtCache');
        return getCCXTInstance({
          exchangeId: config.exchangeId,
          marketType: config.marketType,
          sandbox: config.sandbox,
          apiKey: config.apiKey,
          secret: config.secret,
          password: config.password,
        });
      },
    },
    providers: {
      register: (factory) => {
        // A demo server trades on paper only. A module provider would receive the
        // keys of the requests it serves and could reach a real exchange with them,
        // so on a demo server the demo provider is the only one, whatever the
        // module's permissions (#201).
        if (isDemoMode()) {
          throw Object.assign(new Error('ctx.providers.register() is not available in demo mode'), { name: 'NotSupported' });
        }
        if (!granted.has('provider')) {
          throw new ModulePermissionError(id, 'provider', 'ctx.providers.register()');
        }
        providerRegistry.register(factory, id);
        registeredProviderIds.add(factory.id);
        log.info(`registered server provider '${factory.id}'`);
        return {
          dispose: () => {
            providerRegistry.unregister(factory.id, id);
            registeredProviderIds.delete(factory.id);
          },
        };
      },
      // Scoped to this module: passing `id` makes the registry refuse to remove
      // the built-in 'ccxt' provider or any other module's provider.
      unregister: (providerId) => {
        registeredProviderIds.delete(providerId);
        return providerRegistry.unregister(providerId, id);
      },
    },
    storage: granted.has('storage') ? storage : deniedApi<ModuleStorage>(id, 'storage', 'ctx.storage'),
    jobs: granted.has('jobs') ? jobs : deniedApi<ModuleJobs>(id, 'jobs', 'ctx.jobs'),
    env: { dataDir },
  };

  const clearProviders = () => {
    const removed = providerRegistry.unregisterModule(id);
    registeredProviderIds.clear();
    if (removed.length > 0) log.info(`unregistered ${removed.length} provider(s): ${removed.join(', ')}`);
  };

  return {
    ctx,
    clearJobs: () => jobs.clearAll(),
    clearProviders,
    liveJobs: () => jobs.live,
    settleStorage: () => storage.settle(),
  };
}

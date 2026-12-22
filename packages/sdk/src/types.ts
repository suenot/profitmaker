/** The backend half of a module: what it exports and the context the host gives it. */
import type { ServerProviderFactory } from '@profitmaker/types';

/**
 * Structural stand-in for an Elysia instance. Module authors return a real
 * `new Elysia()` (their own dependency); the host mounts it under
 * `/api/modules/<id>`. Kept structural so the SDK has no hard elysia dep.
 */
export interface ElysiaLikePlugin {
  handle(request: Request): Response | Promise<Response>;
}

export interface ModuleStorage {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  all(): Promise<Record<string, unknown>>;
}

export interface Disposable {
  dispose(): void;
}

export interface ModuleJobs {
  /** Run fn every `ms` milliseconds; auto-cleared when the module stops */
  every(ms: number, fn: () => void | Promise<void>, name?: string): Disposable;
  /** Run fn once after `ms` milliseconds; auto-cleared when the module stops */
  once(ms: number, fn: () => void | Promise<void>): Disposable;
}

export interface ModuleLogger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Runtime context the host hands to a backend module's `start()`.
 *
 * ## Caller identity
 *
 * Routes mounted by this module receive two host-minted headers on every
 * request: `x-pm-user-id` (the local terminal user id) and, when the caller
 * has an auth-service identity, `x-pm-user-auth-id` (the auth.marketmaker.cc
 * user id). They are present only for session/SSO callers and ABSENT for
 * server-to-server (API_TOKEN) calls. Client-supplied `x-pm-user-*` values are
 * stripped by the host before dispatch — never trust a value you did not get
 * from the host; only the host's are real.
 */
export interface BackendModuleContext {
  id: string;
  version: string;
  log: ModuleLogger;
  /** Mounted route prefix: '/api/modules/<id>' */
  routesPrefix: string;
  /**
   * Shared server-side CCXT access (same instance cache and rate-limit
   * budgets as the terminal itself). The return value is a ccxt exchange.
   * Needs the 'market-data' permission; with apiKey/secret/password it needs
   * 'private-data' or 'orders'. Otherwise it rejects with ModulePermissionError.
   */
  ccxt: {
    getInstance(config: {
      exchangeId: string;
      marketType?: string;
      sandbox?: boolean;
      apiKey?: string;
      secret?: string;
      password?: string;
    }): Promise<unknown>;
  };
  /**
   * Register additional server-side data/trading providers (e.g. a Rust napi
   * binding shipped in this module's npm package). Registered providers are
   * resolved by the market commands and the live stream alongside the
   * built-in 'ccxt'. All of a module's providers are auto-unregistered on stop/disable.
   * register() needs the 'provider' permission.
   */
  providers: {
    register(factory: ServerProviderFactory): Disposable;
    unregister(id: string): boolean;
  };
  /** Per-module persisted JSON storage. Needs the 'storage' permission. */
  storage: ModuleStorage;
  /** Tracked background jobs — force-cleared on stop()/disable. Needs the 'jobs' permission. */
  jobs: ModuleJobs;
  env: {
    dataDir: string;
  };
}

export interface BackendModuleHandles {
  /** Elysia plugin with routes relative to root; host mounts under /api/modules/<id> */
  routes?: ElysiaLikePlugin;
}

export interface BackendModule {
  start(ctx: BackendModuleContext): Promise<BackendModuleHandles | void>;
  stop?(): Promise<void>;
}
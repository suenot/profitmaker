import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/ccxtCache', () => ({
  getCCXTInstance: vi.fn(async (config: { exchangeId: string }) => ({ id: config.exchangeId })),
}));
vi.mock('../providers/demoMode', () => ({ isDemoMode: vi.fn(() => false) }));
vi.mock('../providers/registry', () => ({
  providerRegistry: {
    register: vi.fn(),
    unregister: vi.fn(() => true),
    unregisterModule: vi.fn(() => []),
  },
}));

import type { ModulePermission, ServerProviderFactory } from '@profitmaker/module-sdk';
import { buildBackendModuleContext, ModulePermissionError } from './context';
import { getCCXTInstance } from '../services/ccxtCache';
import { isDemoMode } from '../providers/demoMode';
import { providerRegistry } from '../providers/registry';

let dir: string;

function build(permissions: ModulePermission[]) {
  return buildBackendModuleContext('demo', '1.0.0', dir, permissions);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pm-ctx-'));
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('module context permissions (#101)', () => {
  it('denies storage and jobs a module did not declare', async () => {
    const { ctx } = build([]);
    expect(() => ctx.storage.get('k')).toThrow(ModulePermissionError);
    expect(() => ctx.jobs.every(1000, () => {})).toThrow(/'jobs' permission/);
  });

  it('grants storage and jobs when declared', async () => {
    const { ctx, clearJobs } = build(['storage', 'jobs']);
    // Reads only: the debounced write path uses Bun APIs vitest (node) lacks.
    expect(await ctx.storage.get('k')).toBeNull();
    const job = ctx.jobs.every(60_000, () => {});
    job.dispose();
    clearJobs();
  });

  it('counts the jobs that are set or run', async () => {
    const { ctx, clearJobs, liveJobs } = build(['jobs']);
    expect(liveJobs()).toBe(0);
    const every = ctx.jobs.every(60_000, () => {});
    let finish = () => {};
    let started = () => {};
    const running = new Promise<void>((resolve) => { started = resolve; });
    ctx.jobs.once(0, () => { started(); return new Promise<void>((resolve) => { finish = resolve; }); });
    expect(liveJobs()).toBe(2);
    await running;
    every.dispose();
    expect(liveJobs()).toBe(1);
    finish();
    await vi.waitFor(() => expect(liveJobs()).toBe(0));
    ctx.jobs.once(60_000, () => {});
    clearJobs();
    expect(liveJobs()).toBe(0);
  });

  it('gates public ccxt access on market-data', async () => {
    await expect(build([]).ctx.ccxt.getInstance({ exchangeId: 'binance' })).rejects.toThrow(/'market-data'/);
    await expect(build(['market-data']).ctx.ccxt.getInstance({ exchangeId: 'binance' })).resolves.toEqual({ id: 'binance' });
  });

  it('needs private-data or orders for ccxt with credentials', async () => {
    const creds = { exchangeId: 'binance', apiKey: 'k', secret: 's' };
    await expect(build(['market-data']).ctx.ccxt.getInstance(creds)).rejects.toThrow(/'private-data'/);
    expect(getCCXTInstance).not.toHaveBeenCalled();
    await expect(build(['private-data']).ctx.ccxt.getInstance(creds)).resolves.toEqual({ id: 'binance' });
    await expect(build(['orders']).ctx.ccxt.getInstance(creds)).resolves.toEqual({ id: 'binance' });
  });

  it('keeps real exchanges out of reach in demo mode (#201)', async () => {
    vi.mocked(isDemoMode).mockReturnValueOnce(true);
    await expect(build(['market-data']).ctx.ccxt.getInstance({ exchangeId: 'binance' })).rejects.toMatchObject({ name: 'NotSupported' });
    expect(getCCXTInstance).not.toHaveBeenCalled();
  });

  it('gates provider registration on provider', () => {
    const factory = { id: 'rust-feed' } as unknown as ServerProviderFactory;
    expect(() => build(['market-data']).ctx.providers.register(factory)).toThrow(/'provider'/);
    expect(providerRegistry.register).not.toHaveBeenCalled();
    build(['provider']).ctx.providers.register(factory);
    expect(providerRegistry.register).toHaveBeenCalledWith(factory, 'demo');
  });

  it('refuses provider registration in demo mode whatever the permissions, so no request keys reach a module (#201)', () => {
    vi.mocked(isDemoMode).mockReturnValueOnce(true).mockReturnValueOnce(true);
    const factory = { id: 'rust-feed' } as unknown as ServerProviderFactory;
    expect(() => build(['provider']).ctx.providers.register(factory)).toThrow(/demo mode/);
    // Without the permission it is the same refusal, not a permission error.
    expect(() => build([]).ctx.providers.register(factory)).toThrow(/demo mode/);
    expect(providerRegistry.register).not.toHaveBeenCalled();
  });

  it('leaves a denied api readable so passing ctx around does not throw', () => {
    const { ctx } = build([]);
    expect(ctx.storage).toBeDefined();
    expect(ctx.storage instanceof Promise).toBe(false);
  });
});

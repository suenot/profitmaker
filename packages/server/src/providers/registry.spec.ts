import { describe, expect, it } from 'vitest';
import type { ServerProviderFactory } from '@profitmaker/types';
import { ServerProviderRegistry } from './registry';

const factory = (id: string): ServerProviderFactory => ({
  id,
  displayName: id,
  supportedExchanges: ['mockex'],
  priority: 150,
  create: async () => ({}) as never,
});

describe('the priority of a provider of a module', () => {
  const register = (priority: number) => () => new ServerProviderRegistry().register({ ...factory('mod'), priority }, 'alpha');

  it('comes after that of the server', () => {
    expect(register(100)).toThrow('must be >= 101');
    for (const priority of [101, 2 ** 32 - 1]) expect(register(priority)).not.toThrow();
  });

  it('is a number that both servers can read', () => {
    for (const priority of [150.5, 2 ** 32, Number.NaN, Number.POSITIVE_INFINITY]) expect(register(priority)).toThrow('must be a whole number up to 4294967295');
  });
});

describe('ServerProviderRegistry removal signals', () => {
  it('aborts only the removed provider registration, scoped to its module', () => {
    const registry = new ServerProviderRegistry();
    const mod = factory('mod');
    registry.register(mod, 'alpha');
    const first = registry.entries()[0]!;
    expect(first).toMatchObject({ factory: mod, moduleId: 'alpha' });
    expect(first.removed.aborted).toBe(false);

    expect(registry.unregister('mod', 'beta')).toBe(false);
    expect(first.removed.aborted).toBe(false);
    expect(registry.unregisterModule('beta')).toEqual([]);
    expect(first.removed.aborted).toBe(false);

    expect(registry.unregister('mod', 'alpha')).toBe(true);
    expect(first.removed.aborted).toBe(true);
    expect(registry.has('mod')).toBe(false);
  });

  it('aborts every provider of a stopped module and starts a fresh signal on re-register', () => {
    const registry = new ServerProviderRegistry();
    registry.register(factory('mod-a'), 'alpha');
    registry.register(factory('mod-b'), 'alpha');
    registry.register(factory('other'), 'beta');
    const before = registry.entries();
    const alpha = before.filter((entry) => entry.moduleId === 'alpha');
    const beta = before.find((entry) => entry.moduleId === 'beta')!;

    expect(registry.unregisterModule('alpha')).toEqual(['mod-a', 'mod-b']);
    expect(alpha.every((entry) => entry.removed.aborted)).toBe(true);
    expect(beta.removed.aborted).toBe(false);
    expect(registry.has('other')).toBe(true);

    // A module can be enabled again with the same factory object; the new registration must not inherit an aborted signal.
    registry.register(alpha[0]!.factory, 'alpha');
    const again = registry.entries().find((entry) => entry.factory === alpha[0]!.factory)!;
    expect(again.removed.aborted).toBe(false);
    expect(again.removed).not.toBe(alpha[0]!.removed);
  });
});

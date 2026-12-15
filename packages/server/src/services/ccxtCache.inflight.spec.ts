import { describe, it, expect, vi, afterEach } from 'vitest';
import ccxt from 'ccxt';
import {
  getCCXTInstance,
  releaseCCXTInstance,
  disposeCCXTInstance,
  type CCXTInstanceConfig,
} from './ccxtCache';

/**
 * In-flight coalescing (#69): concurrent requests for one config must share one
 * instance and one loadMarkets. loadMarkets is stubbed, so nothing touches the
 * network.
 */

const config: CCXTInstanceConfig = { exchangeId: 'kraken', marketType: 'spot', ccxtType: 'regular' };
const KrakenProto = (ccxt as any).kraken.prototype;

afterEach(async () => {
  await disposeCCXTInstance(config);
  vi.restoreAllMocks();
});

const gatedLoadMarkets = () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const spy = vi.spyOn(KrakenProto, 'loadMarkets').mockImplementation(async () => {
    await gate;
    return {};
  });
  return { spy, release };
};

describe('getCCXTInstance — in-flight coalescing', () => {
  it('shares one instance and one loadMarkets across concurrent callers', async () => {
    const { spy, release } = gatedLoadMarkets();
    const calls = Array.from({ length: 5 }, () => getCCXTInstance(config));
    release();
    const instances = await Promise.all(calls);
    expect(new Set(instances).size).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('counts a lease for every concurrent leasing caller', async () => {
    const { release } = gatedLoadMarkets();
    const calls = [getCCXTInstance(config, { lease: true }), getCCXTInstance(config, { lease: true })];
    release();
    const [first] = await Promise.all(calls);

    await releaseCCXTInstance(config, first);
    expect(await getCCXTInstance(config)).toBe(first); // one lease left: still cached

    await releaseCCXTInstance(config, first);
    expect(await getCCXTInstance(config)).not.toBe(first); // last lease gone: replaced
  });

  it('keeps the instance cached when the last lease is released with close: false', async () => {
    const { spy, release } = gatedLoadMarkets();
    release();
    const first = await getCCXTInstance(config, { lease: true });
    await releaseCCXTInstance(config, first, { close: false });
    expect(await getCCXTInstance(config)).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not keep a finished creation in flight: a later miss builds a new instance', async () => {
    const { spy, release } = gatedLoadMarkets();
    release();
    const first = await getCCXTInstance(config);
    await disposeCCXTInstance(config, first);
    const second = await getCCXTInstance(config);
    expect(second).not.toBe(first);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Minimal Web Audio stand-in: records contexts and the tones they play. */
class FakeContext {
  static made: FakeContext[] = [];
  state: 'running' | 'suspended' | 'closed' = 'running';
  currentTime = 0;
  destination = {};
  tones: number[] = [];
  resume = vi.fn(async () => { this.state = 'running'; });
  constructor() {
    FakeContext.made.push(this);
  }
  createOscillator() {
    const osc = {
      frequency: { value: 0 },
      connect: (node: unknown) => node,
      disconnect: vi.fn(),
      start: () => this.tones.push(osc.frequency.value),
      stop: vi.fn(),
      onended: null as null | (() => void),
    };
    return osc;
  }
  createGain() {
    return {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: (node: unknown) => node,
      disconnect: vi.fn(),
    };
  }
}

async function load() {
  vi.resetModules();
  return (await import('./tradeBlip')).playTradeBlip;
}

describe('playTradeBlip (#116)', () => {
  beforeEach(() => {
    FakeContext.made = [];
    vi.stubGlobal('window', { AudioContext: FakeContext });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('plays every blip through one shared context', async () => {
    const playTradeBlip = await load();
    playTradeBlip('buy');
    playTradeBlip('sell');
    playTradeBlip('buy');
    expect(FakeContext.made).toHaveLength(1);
    expect(FakeContext.made[0].tones).toEqual([880, 440, 880]);
  });

  it('resumes a context the autoplay policy suspended', async () => {
    const playTradeBlip = await load();
    playTradeBlip('buy');
    const [ctx] = FakeContext.made;
    ctx.state = 'suspended';
    playTradeBlip('sell');
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(FakeContext.made).toHaveLength(1);
  });

  it('makes a new context only after the browser closed the old one', async () => {
    const playTradeBlip = await load();
    playTradeBlip('buy');
    FakeContext.made[0].state = 'closed';
    playTradeBlip('buy');
    expect(FakeContext.made).toHaveLength(2);
  });

  it('stays silent without Web Audio', async () => {
    vi.stubGlobal('window', {});
    const playTradeBlip = await load();
    expect(() => playTradeBlip('buy')).not.toThrow();
  });
});

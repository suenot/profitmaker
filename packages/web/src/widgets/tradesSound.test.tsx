import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Trade } from '@profitmaker/types/contract';
import { envFor, fakeData, tick } from './testing';
import Trades from './trades/Trades';

const blip = vi.hoisted(() => vi.fn());
vi.mock('./trades/blip', () => ({ playTradeBlip: blip }));

afterEach(cleanup);
beforeEach(() => blip.mockClear());

const t = (id: string, ts: number, price: number, amount: number, side: 'buy' | 'sell'): Trade => ({ id, ts_us: ts as Trade['ts_us'], price, amount, side });

async function step(f: ReturnType<typeof fakeData>, trades: Trade[]) {
  f.setTrades(trades);
  flush();
  await tick();
}

it('stays silent for the prints on screen when the tape opens, then blips once per update for a new large print', async () => {
  const f = fakeData();
  const { env } = envFor('trades', { soundOnLarge: true, largeTradeValue: 100 }, f.data);
  render(() => <Trades {...env} />);
  const old = t('a', 5, 50, 3, 'buy');
  await step(f, [old]);
  expect(blip).not.toHaveBeenCalled();
  await step(f, [old]);
  expect(blip).not.toHaveBeenCalled();
  // a large print followed by a newer small one in the same update: the large one sounds
  await step(f, [old, t('b', 6, 50, 3, 'sell'), t('c', 7, 50, 1, 'buy')]);
  expect(blip).toHaveBeenCalledTimes(1);
  expect(blip).toHaveBeenCalledWith('sell');
  // two prints sharing a time are both new
  await step(f, [old, t('b', 6, 50, 3, 'sell'), t('c', 7, 50, 1, 'buy'), t('d', 7, 50, 4, 'buy')]);
  expect(blip).toHaveBeenCalledTimes(2);
});

it('checks live prints after an empty history', async () => {
  const f = fakeData();
  const { env } = envFor('trades', { soundOnLarge: true, largeTradeValue: 100 }, f.data);
  render(() => <Trades {...env} />);
  await step(f, []);
  await step(f, [t('a', 5, 50, 3, 'buy')]);
  expect(blip).toHaveBeenCalledTimes(1);
});

it('blips for a large print that merges into a row already shown', async () => {
  const f = fakeData();
  const { env } = envFor('trades', { soundOnLarge: true, largeTradeValue: 100, mergeSamePrice: true }, f.data);
  render(() => <Trades {...env} />);
  await step(f, [t('a', 5, 50, 1, 'buy')]);
  await step(f, [t('a', 5, 50, 1, 'buy'), t('b', 6, 50, 3, 'buy')]);
  expect(document.querySelectorAll('.pm-tape-row')).toHaveLength(1);
  expect(blip).toHaveBeenCalledTimes(1);
});

it('does not blip for prints that came while the sound was off', async () => {
  const f = fakeData();
  const { env } = envFor('trades', { soundOnLarge: false, largeTradeValue: 100 }, f.data);
  render(() => <Trades {...env} />);
  await step(f, [t('a', 5, 50, 1, 'buy')]);
  await step(f, [t('a', 5, 50, 1, 'buy'), t('b', 6, 50, 3, 'buy')]);
  env.setConfig({ soundOnLarge: true });
  flush();
  await tick();
  expect(blip).not.toHaveBeenCalled();
  await step(f, [t('a', 5, 50, 1, 'buy'), t('b', 6, 50, 3, 'buy'), t('c', 7, 50, 3, 'buy')]);
  expect(blip).toHaveBeenCalledTimes(1);
});

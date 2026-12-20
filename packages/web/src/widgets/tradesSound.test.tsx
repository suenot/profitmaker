import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Trade } from '@profitmaker/types/contract';
import { envFor, fakeData, tick } from './testing';
import Trades from './trades/Trades';

const blip = vi.hoisted(() => vi.fn());
vi.mock('./trades/blip', () => ({ playTradeBlip: blip }));

afterEach(cleanup);

it('blips once for a new large print when asked to, not again on a re-render', async () => {
  const f = fakeData();
  const { env } = envFor('trades', { soundOnLarge: true, largeTradeValue: 100 }, f.data);
  render(() => <Trades {...env} />);
  const print: Trade = { id: 'a', ts_us: 5 as Trade['ts_us'], price: 50, amount: 3, side: 'buy' };
  f.setTrades([print]);
  flush();
  await tick();
  f.setTrades([print]);
  flush();
  await tick();
  expect(blip).toHaveBeenCalledTimes(1);
  expect(blip).toHaveBeenCalledWith('buy');
  f.setTrades([print, { id: 'b', ts_us: 6 as Trade['ts_us'], price: 50, amount: 1, side: 'sell' }]);
  flush();
  await tick();
  expect(blip).toHaveBeenCalledTimes(1);
});

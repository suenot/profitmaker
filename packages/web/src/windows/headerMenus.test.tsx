import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ExchangeAccount, Group, Widget } from '@profitmaker/types/contract';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createStores } from '../state/stores';
import type { Bus } from '../sync/bus';
import { GroupMenu } from './GroupMenu';
import { InstrumentPicker, resetInstrumentCatalogs } from './InstrumentPicker';

const T = 1 as never;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const paper: ExchangeAccount = { id: 'acc-1', exchange: 'binance', label: 'Paper Binance', read_only: false, access_level: 'trade', shared: false };
const widget: Widget = {
  id: 'w1', dashboard_id: 'd1', type: 'chart', default_title: 'Chart', user_title: null,
  position: { x: 0, y: 0, width: 300, height: 200, z_index: 1 }, pre_collapse_position: null, config: {},
  group_id: 'gT', show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
};
const group = (id: string, name: string, color: string, over: Partial<Group> = {}): Group => ({
  id, name, color, trading_pair: null, account: null, exchange: null, market: null, description: null, created_ts_us: T, updated_ts_us: T, ...over,
});
const anchor = { left: 10, bottom: 20 } as DOMRect;

let log: unknown[][];
function fakeBus(): Bus {
  return {
    widgets: { update: (id: string, patch: unknown) => void log.push(['widget', id, patch]) },
    groups: { update: (id: string, patch: unknown) => void log.push(['group', id, patch]) },
    query: async (name: string, input: { exchange?: string; market?: string }) => {
      log.push(['query', name, input]);
      if (name === 'market.exchanges') return { exchanges: ['binance', 'bybit'] };
      if (name === 'market.symbols') {
        const lists: Record<string, string[]> = { 'binance:spot': ['BTC/USDT', 'ETH/USDT'], 'binance:futures': ['BTC/USDT:USDT'] };
        const symbols = lists[`${input.exchange}:${input.market}`];
        if (!symbols) throw new Error('not supported');
        return { exchange: input.exchange, market: input.market, symbols };
      }
      throw new Error(name);
    },
  } as unknown as Bus;
}

beforeEach(() => {
  log = [];
  resetInstrumentCatalogs();
});
afterEach(cleanup);

describe('group menu', () => {
  it('names a configured group by its account name and puts the widget in a group', () => {
    const stores = createStores(createDocHost({ backend: memoryBackend() }));
    stores.groups.setAll([
      group('gT', 'Transparent', 'transparent', { exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }),
      group('gR', 'Red', '#F44336', { account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }),
      group('gB', 'Blue', '#2196F3', { account: 'acc-gone', exchange: 'okx', market: 'spot', trading_pair: 'ETH/USDT' }),
    ]);
    flush();
    let closed = 0;
    render(() => <GroupMenu widget={widget} anchor={anchor} groups={stores.groups} accounts={() => [paper]} bus={fakeBus()} onClose={() => closed++} />);
    const red = document.querySelector('[data-pm-group="Red"]')!;
    expect(red.textContent).toContain('Red - Configured');
    expect(red.textContent).toContain('Paper Binance');
    expect(red.textContent).not.toContain('acc-1');
    // An account this sign-in does not know keeps its id.
    expect(document.querySelector('[data-pm-group="Blue"]')!.textContent).toContain('acc-gone');
    fireEvent.click(red);
    expect(log).toEqual([['widget', 'w1', { group_id: 'gR' }]]);
    expect(closed).toBe(1);
  });

  it('clears a configured group with its cross, without picking it', () => {
    const stores = createStores(createDocHost({ backend: memoryBackend() }));
    stores.groups.setAll([group('gR', 'Red', '#F44336', { exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' })]);
    flush();
    render(() => <GroupMenu widget={widget} anchor={anchor} groups={stores.groups} accounts={() => []} bus={fakeBus()} onClose={() => undefined} />);
    fireEvent.click(screen.getByTitle('Reset group settings'));
    expect(log).toEqual([['group', 'gR', { account: null, exchange: null, market: null, trading_pair: null }]]);
  });

  it('shows a Sandbox mark in the group menu for sandbox accounts only (#505)', () => {
    const sandboxAccount: ExchangeAccount = { ...paper, id: 'acc-sb', label: 'Virtual Binance', sandbox: true };
    const stores = createStores(createDocHost({ backend: memoryBackend() }));
    stores.groups.setAll([
      group('gR', 'Red', '#F44336', { account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }),
      group('gB', 'Blue', '#2196F3', { account: 'acc-sb', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }),
    ]);
    flush();
    render(() => <GroupMenu widget={widget} anchor={anchor} groups={stores.groups} accounts={() => [paper, sandboxAccount]} bus={fakeBus()} onClose={() => undefined} />);
    expect(document.querySelector('[data-pm-group="Red"] [data-pm-sandbox]')).toBeNull();
    expect(document.querySelector('[data-pm-group="Blue"] [data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });
});

describe('instrument picker', () => {
  const red = group('gR', 'Red', '#F44336');

  it('searches the account exchange per market and sets the group instrument', async () => {
    let closed = 0;
    render(() => <InstrumentPicker widget={widget} group={red} anchor={anchor} accounts={() => [paper]} bus={fakeBus()} onClose={() => closed++} />);
    await tick(10);
    flush();
    const search = document.querySelector<HTMLInputElement>('[data-pm-instrument-search]')!;
    fireEvent.input(search, { target: { value: 'paper spot btc' } });
    flush();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-pm-instrument-row]')].map((r) => r.dataset.pmInstrumentRow);
    expect(rows).toEqual(['acc-1|binance|spot|BTC/USDT']);
    expect(document.body.textContent).toContain('Showing 1 of 1 instruments');
    fireEvent.click(document.querySelector('[data-pm-instrument-row]')!);
    expect(log.filter((l) => l[0] === 'group')).toEqual([['group', 'gR', { account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }]]);
    expect(closed).toBe(1);
  });

  it('finds a pair at the end of a long market list', async () => {
    const bus = fakeBus();
    const symbols = [...Array.from({ length: 900 }, (_, i) => `C${i}/USDT:USDT`), 'SPY/USDT:USDT'];
    (bus as { query: unknown }).query = async (name: string, q: { market?: string }) => (name === 'market.exchanges' ? { exchanges: ['binance'] } : { symbols: q.market === 'futures' ? symbols : [] });
    render(() => <InstrumentPicker widget={widget} group={red} anchor={anchor} accounts={() => []} bus={bus} onClose={() => undefined} />);
    await tick(10);
    flush();
    fireEvent.input(document.querySelector('[data-pm-instrument-search]')!, { target: { value: 'spy' } });
    flush();
    expect([...document.querySelectorAll<HTMLElement>('[data-pm-instrument-row]')].map((r) => r.dataset.pmInstrumentRow)).toEqual(['-|binance|futures|SPY/USDT:USDT']);
  });

  it('shows the current choice first, clears it, and picks with the keyboard', async () => {
    const configured = { ...red, account: 'acc-1', exchange: 'binance', market: 'futures', trading_pair: 'BTC/USDT:USDT' };
    render(() => <InstrumentPicker widget={widget} group={configured} anchor={anchor} accounts={() => [paper]} bus={fakeBus()} onClose={() => undefined} />);
    await tick(10);
    flush();
    const first = document.querySelector<HTMLElement>('[data-pm-instrument-row]')!;
    expect(first.dataset.pmInstrumentRow).toBe('acc-1|binance|futures|BTC/USDT:USDT');
    expect(first.textContent).toContain('Current Selection');
    fireEvent.click(screen.getByTitle('Clear selection'));
    expect(log.filter((l) => l[0] === 'group').at(-1)).toEqual(['group', 'gR', { account: null, exchange: null, market: null, trading_pair: null }]);

    const search = document.querySelector<HTMLInputElement>('[data-pm-instrument-search]')!;
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    flush();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(log.filter((l) => l[0] === 'group').at(-1)).toEqual(['group', 'gR', { account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }]);
  });

  it('for a widget without a color it sets the shared group, and says which widgets follow', async () => {
    const stores = createStores(createDocHost({ backend: memoryBackend() }));
    stores.groups.setAll([group('gT', 'Transparent', 'transparent', { exchange: 'binance', market: 'spot', trading_pair: 'ETH/USDT' }), red]);
    flush();
    const plain = { ...widget, group_id: null };
    let closed = 0;
    render(() => <InstrumentPicker widget={plain} group={stores.groups.of(plain)} anchor={anchor} accounts={() => [paper]} bus={fakeBus()} onClose={() => closed++} />);
    await tick(10);
    flush();
    expect(document.body.textContent).toContain('Changes every widget without a group color');
    fireEvent.click(document.querySelector('[data-pm-instrument-row="acc-1|binance|spot|BTC/USDT"]')!);
    expect(log.filter((l) => l[0] === 'group')).toEqual([['group', 'gT', { account: 'acc-1', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' }]]);
    expect(closed).toBe(1);
  });

  it('for a widget in a color group it says nothing about the others', async () => {
    render(() => <InstrumentPicker widget={widget} group={red} anchor={anchor} accounts={() => [paper]} bus={fakeBus()} onClose={() => undefined} />);
    await tick(10);
    flush();
    expect(document.body.textContent).not.toContain('without a group color');
  });

  it('shows a Sandbox mark in the instrument picker for sandbox accounts only (#505)', async () => {
    const sandboxAccount: ExchangeAccount = { ...paper, id: 'acc-sb', label: 'Virtual Binance', sandbox: true };
    render(() => <InstrumentPicker widget={widget} group={red} anchor={anchor} accounts={() => [paper, sandboxAccount]} bus={fakeBus()} onClose={() => undefined} />);
    await tick(10);
    flush();
    expect(document.querySelector('[data-pm-instrument-row="acc-1|binance|spot|BTC/USDT"] [data-pm-sandbox]')).toBeNull();
    expect(document.querySelector('[data-pm-instrument-row="acc-sb|binance|spot|BTC/USDT"] [data-pm-sandbox]')?.textContent).toBe('Sandbox');
  });
});

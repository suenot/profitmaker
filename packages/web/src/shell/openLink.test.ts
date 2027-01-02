import { describe, expect, it, vi } from 'vitest';
import type { DashboardWithWidgets, Group } from '@profitmaker/types/contract';
import { MIN_HEIGHT, MIN_WIDTH } from '@profitmaker/wm-core';
import { asUs } from '../lib/time';
import { buildOpenLink, copyOpenLink, layoutPairWidgets, openFromLink, parseOpenLink, symbolForPair, type OpenLinkDeps } from './openLink';

const T = asUs(1);

function makeGroup(overrides: Partial<Group> & { id: string }): Group {
  return {
    name: overrides.id,
    color: '#00BCD4',
    trading_pair: null,
    account: null,
    exchange: null,
    market: null,
    description: null,
    created_ts_us: T,
    updated_ts_us: T,
    ...overrides,
  };
}

function makeDashboard(widgets: DashboardWithWidgets['widgets']): DashboardWithWidgets {
  return {
    id: 'd1',
    title: 'ETH/BTC',
    description: null,
    is_default: false,
    layout: {},
    created_ts_us: T,
    updated_ts_us: T,
    widgets,
  };
}

function makeWidget(id: string, type: string, group_id: string | null, show_group_selector = true): DashboardWithWidgets['widgets'][number] {
  return {
    id,
    dashboard_id: 'd1',
    type,
    default_title: type,
    user_title: null,
    position: { x: 0, y: 0, width: 400, height: 300, z_index: 1 },
    pre_collapse_position: null,
    config: {},
    group_id,
    show_group_selector,
    is_visible: true,
    is_minimized: false,
    created_ts_us: T,
    updated_ts_us: T,
  };
}

function fakeDeps(overrides: {
  exchanges?: string[] | Error;
  symbols?: Record<string, string[] | Error>;
  viewport?: { width: number; height: number };
} = {}) {
  const calls = {
    dashboards: [] as Array<{ title: string; opts?: unknown }>,
    groups: [] as Array<Record<string, unknown>>,
    widgets: [] as Array<{ dashboardId: string; input: Record<string, unknown> }>,
    notifications: [] as Array<{ type: string; title: string; message?: string }>,
    urls: [] as string[],
  };
  let seq = 0;
  const deps: OpenLinkDeps = {
    bus: {
      query: vi.fn(async (name: string, input: { exchange?: string; market?: string }) => {
        if (name === 'market.exchanges') {
          if (overrides.exchanges instanceof Error) throw overrides.exchanges;
          return { exchanges: overrides.exchanges ?? ['binance', 'kucoin', 'bybit'] } as never;
        }
        if (name === 'market.symbols') {
          const ex = input.exchange ?? '';
          const val = overrides.symbols?.[ex];
          if (val instanceof Error) throw val;
          return { exchange: ex, market: input.market, symbols: val ?? ['ETH/BTC', 'BTC/USDT'] } as never;
        }
        throw new Error(`unexpected query ${name}`);
      }),
      dashboards: {
        create: (title: string, opts?: unknown) => {
          calls.dashboards.push({ title, opts });
          return `dash-${++seq}`;
        },
      },
      groups: {
        create: (input: Record<string, unknown>) => {
          calls.groups.push(input);
          return `grp-${++seq}`;
        },
      },
      widgets: {
        add: (dashboardId: string, input: Record<string, unknown>) => {
          calls.widgets.push({ dashboardId, input });
          return `wid-${++seq}`;
        },
      },
    } as unknown as OpenLinkDeps['bus'],
    notify: (n) => calls.notifications.push(n),
    viewport: () => overrides.viewport ?? { width: 1440, height: 900 },
    replaceUrl: (url) => calls.urls.push(url),
    pathname: '/',
    hash: '',
  };
  return { deps, calls };
}

describe('parseOpenLink', () => {
  it('returns null when no link parameters are present', () => {
    expect(parseOpenLink('')).toBeNull();
    expect(parseOpenLink('?')).toBeNull();
    expect(parseOpenLink('?utm_source=chat&foo=bar')).toBeNull();
  });

  it('parses the example link and defaults market to spot', () => {
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=binance,kucoin')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' },
    });
  });

  it('accepts URL-encoded pair and commas, normalizes case, and deduplicates exchanges', () => {
    expect(parseOpenLink('?pair=eth%2Fbtc&exchanges=Binance%2Ckucoin,binance,KuCoin')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' },
    });
  });

  it('accepts swaps/futures symbols with colon and hyphen and market=futures or margin', () => {
    expect(parseOpenLink('?pair=BTC/USDT:USDT-261225&exchanges=bybit&market=futures')).toEqual({
      ok: true,
      value: { pair: 'BTC/USDT:USDT-261225', exchanges: ['bybit'], market: 'futures' },
    });
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=binance&market=margin')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance'], market: 'margin' },
    });
  });

  it('ignores unknown parameters that try to pass account or order fields', () => {
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=binance&account=acc1&side=buy&amount=10')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance'], market: 'spot' },
    });
  });

  it('drops repeated exchanges before checking the 6-exchange limit', () => {
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=binance,binance,binance,binance,binance,binance,kucoin')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' },
    });
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=a,b,c,d,e,f')).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['a', 'b', 'c', 'd', 'e', 'f'], market: 'spot' },
    });
  });

  it('refuses missing pair, missing exchanges, and empty values', () => {
    expect(parseOpenLink('?exchanges=binance')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=ETH/BTC')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=&exchanges=binance')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=,,,')).toMatchObject({ ok: false });
    expect(parseOpenLink('?market=futures')).toMatchObject({ ok: false });
  });

  it('refuses more than 6 distinct exchanges', () => {
    const res = parseOpenLink('?pair=ETH/BTC&exchanges=a,b,c,d,e,f,g');
    expect(res).toMatchObject({ ok: false });
    if (res && !res.ok) expect(res.error).toContain('6');
  });

  it('refuses malformed pair shapes', () => {
    expect(parseOpenLink('?pair=ETHBTC&exchanges=binance')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=ETH/&exchanges=binance')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=/BTC&exchanges=binance')).toMatchObject({ ok: false });
    expect(parseOpenLink('?pair=A/B/C&exchanges=binance')).toMatchObject({ ok: false });
  });

  it('refuses markup, spaces, double-encoding, and disallowed characters without echoing raw HTML', () => {
    for (const q of [
      '?pair=%3Cscript%3Ealert(1)%3C/script%3E&exchanges=binance',
      '?pair=ETH/BTC&exchanges=binance,%3Cimg%20src=x%3E',
      '?pair=ETH/BTC&exchanges=binance&market=%3Cb%3Espot%3C/b%3E',
      '?pair=ETH%20BTC/USDT&exchanges=binance',
      '?pair=ETH%252FBTC&exchanges=binance',
    ]) {
      const res = parseOpenLink(q);
      expect(res).toMatchObject({ ok: false });
      if (res && !res.ok) {
        expect(res.error).not.toContain('<');
        expect(res.error).not.toContain('>');
      }
    }
  });

  it('refuses unsupported market values', () => {
    expect(parseOpenLink('?pair=ETH/BTC&exchanges=binance&market=options')).toMatchObject({ ok: false });
  });

  it('refuses overly long query strings and field values', () => {
    expect(parseOpenLink(`?pair=${'A'.repeat(100)}/BTC&exchanges=binance`)).toMatchObject({ ok: false });
    expect(parseOpenLink(`?pair=ETH/BTC&exchanges=${'a'.repeat(100)}`)).toMatchObject({ ok: false });
    expect(parseOpenLink(`?pair=ETH/BTC&exchanges=${'binance,'.repeat(80)}`)).toMatchObject({ ok: false });
    expect(parseOpenLink(`?pair=ETH/BTC&exchanges=binance&pad=${'x'.repeat(1100)}`)).toMatchObject({ ok: false });
  });
});

describe('layoutPairWidgets', () => {
  it.each([1, 2, 3, 4, 5, 6])('lays out %i exchange(s) inside a 1440x900 window without overlap', (count) => {
    const frames = layoutPairWidgets(count, { width: 1440, height: 900 });
    expect(frames).toHaveLength(count);
    const rects = frames.flatMap((f) => [f.chart, f.orderbook]);
    for (const r of rects) {
      expect(r.width).toBeGreaterThanOrEqual(MIN_WIDTH);
      expect(r.height).toBeGreaterThanOrEqual(MIN_HEIGHT);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(1440);
      expect(r.y + r.height).toBeLessThanOrEqual(900 - 86);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlap).toBe(false);
      }
    }
  });

  const SMALL_WINDOWS = [
    { width: 800, height: 600 },
    { width: 1024, height: 768 },
  ];
  it.each(SMALL_WINDOWS.flatMap((v) => [1, 2, 3, 4, 5, 6].map((count) => [count, v.width, v.height] as const)))(
    'keeps %i exchange(s) inside a %ix%i window with every header visible',
    (count, width, height) => {
      const HEADER_HEIGHT = 40;
      const frames = layoutPairWidgets(count, { width, height });
      expect(frames).toHaveLength(count);
      for (const r of frames.flatMap((f) => [f.chart, f.orderbook])) {
        expect(r.width).toBeGreaterThanOrEqual(MIN_WIDTH);
        expect(r.height).toBeGreaterThanOrEqual(MIN_HEIGHT);
        expect(r.x + r.width).toBeLessThanOrEqual(width);
        expect(r.y + r.height).toBeLessThanOrEqual(height - 86);
      }
      const rowTops = [...new Set(frames.map((f) => f.chart.y))].sort((a, b) => a - b);
      expect(rowTops).toHaveLength(count);
      for (let i = 1; i < rowTops.length; i++) expect(rowTops[i]! - rowTops[i - 1]!).toBeGreaterThanOrEqual(HEADER_HEIGHT);
      // A later row lies over an earlier one, so the covered part is never a header.
      const zs = frames.flatMap((f) => [f.chart.z_index ?? 0, f.orderbook.z_index ?? 0]);
      expect(zs).toEqual([...zs].sort((a, b) => a - b));
    },
  );

  it('falls back to one column when the viewport is too narrow for two columns', () => {
    const frames = layoutPairWidgets(4, { width: 800, height: 900 });
    const xs = new Set(frames.map((f) => f.chart.x));
    expect(xs.size).toBe(1);
  });
});

describe('symbolForPair', () => {
  const contracts = ['BTC/USD:BTC', 'BTC/USDC:USDC', 'BTC/USDT:USDT', 'BTC/USDT:USDT-270326'];

  it('finds the perpetual of a plain pair on futures, settled in the quote coin first', () => {
    expect(symbolForPair('BTC/USDT', 'futures', contracts)).toBe('BTC/USDT:USDT');
    expect(symbolForPair('BTC/USD', 'futures', contracts)).toBe('BTC/USD:BTC');
    expect(symbolForPair('BTC/USD', 'futures', ['BTC/USD:BTC', 'BTC/USD:USD'])).toBe('BTC/USD:USD');
    expect(symbolForPair('ETH/USDT', 'futures', contracts)).toBeUndefined();
  });

  it('keeps an exact contract name and never swaps one contract for another', () => {
    expect(symbolForPair('BTC/USDT:USDT-270326', 'futures', contracts)).toBe('BTC/USDT:USDT-270326');
    expect(symbolForPair('BTC/USDT:USDT-270625', 'futures', contracts)).toBeUndefined();
    expect(symbolForPair('BTC/USDT:USDC', 'futures', contracts)).toBeUndefined();
  });

  it('does not open a contract for a spot or margin link', () => {
    expect(symbolForPair('BTC/USDT', 'spot', contracts)).toBeUndefined();
    expect(symbolForPair('BTC/USDT', 'margin', contracts)).toBeUndefined();
  });
});

describe('openFromLink', () => {
  it('opens the perpetual for a plain pair on futures', async () => {
    const { deps, calls } = fakeDeps({ symbols: { binance: ['BTC/USDT:USDT'], bybit: ['BTC/USDT:USDT', 'BTC/USDT:USDT-270326'] } });
    const res = await openFromLink({ pair: 'BTC/USDT', exchanges: ['binance', 'bybit'], market: 'futures' }, deps);
    expect(res.errors).toEqual([]);
    expect(calls.groups.map((g) => [g.exchange, g.market, g.trading_pair])).toEqual([
      ['binance', 'futures', 'BTC/USDT:USDT'],
      ['bybit', 'futures', 'BTC/USDT:USDT'],
    ]);
  });

  it('creates one dashboard, one group per exchange (without account), chart and order book, and replaces the URL', async () => {
    const { deps, calls } = fakeDeps();
    const res = await openFromLink({ pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' }, deps);
    expect(res.created).toBe(true);
    expect(res.errors).toEqual([]);
    expect(calls.dashboards).toHaveLength(1);
    expect(calls.dashboards[0]!.title).toBe('ETH/BTC');
    expect(calls.groups).toHaveLength(2);
    expect(calls.groups[0]).toMatchObject({ exchange: 'binance', market: 'spot', trading_pair: 'ETH/BTC' });
    expect(calls.groups[1]).toMatchObject({ exchange: 'kucoin', market: 'spot', trading_pair: 'ETH/BTC' });
    expect(calls.groups[0]).not.toHaveProperty('account');
    expect(calls.groups[1]).not.toHaveProperty('account');
    expect(calls.groups[0]!.color).not.toBe(calls.groups[1]!.color);
    expect(calls.widgets).toHaveLength(4);
    expect(calls.widgets.map((w) => w.input.type)).toEqual(['chart', 'orderbook', 'chart', 'orderbook']);
    expect(calls.urls).toEqual([`/#dashboard/${res.dashboardId}`]);
    expect(calls.notifications).toEqual([]);
  });

  it('reports an unknown exchange by name and still opens the valid ones', async () => {
    const { deps, calls } = fakeDeps({ exchanges: ['binance'] });
    const res = await openFromLink({ pair: 'ETH/BTC', exchanges: ['no_such_ex', 'binance'], market: 'spot' }, deps);
    expect(res.created).toBe(true);
    expect(calls.groups).toHaveLength(1);
    expect(calls.groups[0]).toMatchObject({ exchange: 'binance' });
    expect(calls.widgets).toHaveLength(2);
    expect(calls.notifications).toHaveLength(1);
    expect(calls.notifications[0]!.type).toBe('warning');
    expect(calls.notifications[0]!.message).toContain('no_such_ex');
  });

  it('reports a missing pair on an exchange by name and still opens the others', async () => {
    const { deps, calls } = fakeDeps({
      exchanges: ['binance', 'kucoin'],
      symbols: { binance: ['ETH/BTC'], kucoin: ['BTC/USDT'] },
    });
    const res = await openFromLink({ pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' }, deps);
    expect(res.created).toBe(true);
    expect(calls.groups).toHaveLength(1);
    expect(calls.groups[0]).toMatchObject({ exchange: 'binance' });
    expect(calls.notifications).toHaveLength(1);
    expect(calls.notifications[0]!.message).toContain('kucoin');
    expect(calls.notifications[0]!.message).toContain('ETH/BTC');
  });

  it('creates nothing and strips query when no exchange has the pair', async () => {
    const { deps, calls } = fakeDeps({ exchanges: ['binance'], symbols: { binance: ['BTC/USDT'] } });
    const res = await openFromLink({ pair: 'NOPE/BTC', exchanges: ['binance'], market: 'spot' }, deps);
    expect(res.created).toBe(false);
    expect(calls.dashboards).toHaveLength(0);
    expect(calls.groups).toHaveLength(0);
    expect(calls.widgets).toHaveLength(0);
    expect(calls.urls).toEqual(['/']);
    expect(calls.notifications[0]!.type).toBe('error');
    expect(calls.notifications[0]!.message).toContain('NOPE/BTC');
  });

  it('creates nothing and keeps the URL when market.exchanges fails', async () => {
    const { deps, calls } = fakeDeps({ exchanges: new Error('network down') });
    const res = await openFromLink({ pair: 'ETH/BTC', exchanges: ['binance'], market: 'spot' }, deps);
    expect(res.created).toBe(false);
    expect(calls.dashboards).toHaveLength(0);
    expect(calls.urls).toEqual([]);
    expect(calls.notifications[0]!.type).toBe('error');
  });
});

describe('buildOpenLink & copyOpenLink', () => {
  it('round-trips a multi-exchange dashboard link and omits account ids and default spot market', () => {
    const g1 = makeGroup({ id: 'g1', exchange: 'binance', market: 'spot', trading_pair: 'ETH/BTC', account: 'secret-acc' });
    const g2 = makeGroup({ id: 'g2', exchange: 'kucoin', market: 'spot', trading_pair: 'ETH/BTC' });
    const d = makeDashboard([makeWidget('w1', 'chart', 'g1'), makeWidget('w2', 'orderbook', 'g1'), makeWidget('w3', 'chart', 'g2'), makeWidget('w4', 'orderbook', 'g2')]);
    const url = buildOpenLink(d, [g1, g2], null, 'https://terminal.marketmaker.cc', '/');
    expect(url).toBe('https://terminal.marketmaker.cc/?pair=ETH/BTC&exchanges=binance,kucoin');
    expect(url).not.toContain('secret-acc');
    expect(parseOpenLink(new URL(url!).search)).toEqual({
      ok: true,
      value: { pair: 'ETH/BTC', exchanges: ['binance', 'kucoin'], market: 'spot' },
    });
  });

  it('includes non-spot market and picks the most common pair', () => {
    const g1 = makeGroup({ id: 'g1', exchange: 'bybit', market: 'futures', trading_pair: 'BTC/USDT:USDT' });
    const g2 = makeGroup({ id: 'g2', exchange: 'binance', market: 'spot', trading_pair: 'SOL/USDT' });
    const d = makeDashboard([makeWidget('w1', 'chart', 'g1'), makeWidget('w2', 'orderbook', 'g1'), makeWidget('w3', 'chart', 'g2')]);
    const url = buildOpenLink(d, [g1, g2], null, 'http://localhost:5173', '/');
    expect(url).toBe('http://localhost:5173/?pair=BTC/USDT:USDT&exchanges=bybit&market=futures');
  });

  it('falls back to transparent group for widgets without group_id and ignores non-instrument widgets', () => {
    const gT = makeGroup({ id: 'gT', color: 'transparent', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' });
    const d = makeDashboard([makeWidget('w1', 'portfolio', null, true), makeWidget('w2', 'chart', null, true)]);
    expect(buildOpenLink(d, [gT], null, 'http://localhost:5173')).toBe('http://localhost:5173/?pair=BTC/USDT&exchanges=binance');
    const onlyPortfolio = makeDashboard([makeWidget('w1', 'portfolio', null, true)]);
    expect(buildOpenLink(onlyPortfolio, [gT], null, 'http://localhost:5173')).toBeNull();
  });

  it('takes the transparent group for a widget whose own group is gone, as the widget does on screen', () => {
    const gT = makeGroup({ id: 'gT', color: 'transparent', exchange: 'binance', market: 'spot', trading_pair: 'BTC/USDT' });
    const d = makeDashboard([makeWidget('w1', 'chart', 'removed')]);
    expect(buildOpenLink(d, [gT], null, 'http://localhost:5173')).toBe('http://localhost:5173/?pair=BTC/USDT&exchanges=binance');
  });

  it('returns null when no group has both pair and exchange', () => {
    const g = makeGroup({ id: 'g1', exchange: 'binance', market: 'spot', trading_pair: null });
    expect(buildOpenLink(makeDashboard([makeWidget('w1', 'chart', 'g1')]), [g], null, 'http://localhost:5173')).toBeNull();
    expect(buildOpenLink(undefined, [g], null, 'http://localhost:5173')).toBeNull();
  });

  it('copies via clipboard API and falls back to an info toast when unavailable', async () => {
    const notes: Array<{ type: string; title: string; message?: string }> = [];
    const writeText = vi.fn(async () => undefined);
    expect(await copyOpenLink('https://example.com/?pair=ETH/BTC&exchanges=binance', (n) => notes.push(n), { writeText })).toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://example.com/?pair=ETH/BTC&exchanges=binance');
    expect(notes[0]).toMatchObject({ type: 'success', title: 'Link copied' });

    notes.length = 0;
    expect(await copyOpenLink('https://example.com/?pair=ETH/BTC&exchanges=binance', (n) => notes.push(n), undefined)).toBe(false);
    expect(notes[0]).toMatchObject({ type: 'info', title: 'Copy this link', message: 'https://example.com/?pair=ETH/BTC&exchanges=binance' });
  });
});

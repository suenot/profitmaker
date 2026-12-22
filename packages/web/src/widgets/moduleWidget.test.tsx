import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import ModuleWidgetBody from './module/ModuleWidget';
import { setModuleWidgets } from './moduleRegistry';
import { envFor, fakeData, tick } from './testing';

afterEach(() => {
  cleanup();
  setModuleWidgets(new Map());
});

/** A request per symbol whose answer the test releases. */
function deferredQuery() {
  const pending = new Map<string, (v: unknown) => void>();
  const query = vi.fn((_name: string, input: Record<string, unknown>) => new Promise((resolve) => pending.set(String(input.symbol), resolve)));
  return { query, answer: (symbol: string, v: unknown) => pending.get(symbol)?.(v) };
}

describe('module widget (SDK 2)', () => {
  it('#207: a group change aborts the request for the old symbol, so its late answer never shows', async () => {
    const { query, answer } = deferredQuery();
    let ctx!: WidgetContext;
    const signals: AbortSignal[] = [];
    setModuleWidgets(
      new Map([
        [
          'news.feed',
          {
            moduleId: 'news',
            def: {
              type: 'news.feed',
              title: 'News',
              defaultSize: { width: 300, height: 200 },
              mount(el, c) {
                ctx = c;
                const off = c.group.subscribe((g, signal) => {
                  signals.push(signal);
                  el.textContent = `loading ${g?.symbol}`;
                  c.command<{ headline: string }>('market.ticker', { exchange: 'binance', symbol: g?.symbol }, { signal }).then(
                    (r) => (el.textContent = r.headline),
                    () => undefined,
                  );
                });
                return off;
              },
            },
          },
        ],
      ]),
    );
    const f = fakeData();
    const [symbol, setSymbol] = createSignal('BTC/USDT');
    const r = envFor('news.feed', {}, f.data, { bus: { query } as never });
    const env = { ...r.env, instrument: () => ({ exchange: 'binance', market: 'spot' as const, symbol: symbol() }) };
    const view = render(() => <ModuleWidgetBody {...env} />);
    flush();
    await tick();
    const body = () => document.querySelector('[data-pm-module-widget] > div:last-child')!.textContent;
    expect(body()).toBe('loading BTC/USDT');
    expect(ctx.group.current).toMatchObject({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' });
    setSymbol('ETH/USDT');
    flush();
    expect(signals[0]!.aborted).toBe(true);
    expect(body()).toBe('loading ETH/USDT');
    answer('BTC/USDT', { headline: 'BTC news' });
    await tick();
    expect(body()).toBe('loading ETH/USDT');
    answer('ETH/USDT', { headline: 'ETH news' });
    await tick();
    expect(body()).toBe('ETH news');
    view.unmount();
    expect(signals[1]!.aborted).toBe(true);
  });

  it('refuses trade commands, releases market data on close and saves config', async () => {
    let ctx!: WidgetContext;
    const data: unknown[] = [];
    setModuleWidgets(new Map([['news.feed', { moduleId: 'news', def: { type: 'news.feed', title: 'News', defaultSize: { width: 300, height: 200 }, mount: (_el, c) => void (ctx = c) } }]]));
    const f = fakeData();
    const r = envFor('news.feed', { lang: 'en' }, f.data);
    const view = render(() => <ModuleWidgetBody {...r.env} />);
    flush();
    await tick();
    await expect(ctx.command('orders.place', {})).rejects.toThrow('modules cannot place orders or move funds');
    await expect(ctx.command('assetfeed.setKey', { api_key: 'a-key-of-a-module' })).rejects.toThrow('modules cannot call it');
    await expect(ctx.command('no.such', {})).rejects.toThrow('unknown command');
    expect(ctx.config()).toEqual({ lang: 'en' });
    ctx.setConfig({ lang: 'ru' });
    expect(r.writes).toEqual([{ lang: 'ru' }]);
    ctx.market({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'orderbook' }, (s) => data.push(s));
    flush();
    expect(f.keys).toEqual([{ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'orderbook' }]);
    expect(data.length).toBeGreaterThan(0);
    view.unmount();
    expect(f.released).toEqual(['binance:spot:BTC/USDT:orderbook']);
  });

  it('notifies, reveals a collapsed window and mounts the settings panel', async () => {
    let ctx!: WidgetContext;
    const def = {
      type: 'news.feed',
      title: 'News',
      defaultSize: { width: 300, height: 200 },
      mount: (_el: HTMLElement, c: WidgetContext) => void (ctx = c),
      settings: (el: HTMLElement) => void (el.textContent = 'news settings'),
    };
    setModuleWidgets(new Map([['news.feed', { moduleId: 'news', def }]]));
    const f = fakeData();
    const update = vi.fn(async () => undefined);
    const r = envFor('news.feed', {}, f.data, { bus: { widgets: { update } } as never });
    const notices: unknown[] = [];
    const env = { ...r.env, notify: (n: unknown) => void notices.push(n), widget: () => ({ ...r.env.widget(), is_minimized: true, pre_collapse_position: { x: 10, y: 20, width: 300, height: 200, z_index: 1 } }) };
    render(() => <ModuleWidgetBody {...env} />);
    flush();
    await tick();
    ctx.notify('info', 'Listing: XYZ', 'on binance');
    expect(notices).toEqual([{ type: 'info', title: 'Listing: XYZ', message: 'on binance' }]);
    ctx.reveal();
    expect(update).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ is_minimized: false }));
    cleanup();
    render(() => <ModuleWidgetBody {...env} part="settings" />);
    flush();
    expect(document.body.textContent).toContain('news settings');
  });

  it('says the module is not loaded when no module registered the type', () => {
    const f = fakeData();
    const r = envFor('gone.widget', {}, f.data);
    render(() => <ModuleWidgetBody {...r.env} />);
    expect(document.body.textContent).toContain('The module of this widget is not loaded');
  });
});

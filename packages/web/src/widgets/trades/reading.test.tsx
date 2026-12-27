import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Trade } from '@profitmaker/types/contract';
import type { TradeGap } from '../../data/tape';
import { envFor, fakeData, tick } from '../testing';
import { keptScrollTop, standsAtEdge } from './reading';
import Trades from './Trades';

const ROW = 20;
const VIEW = 100;
const print = (n: number, more: Partial<Trade> = {}): Trade => ({ id: `t${n}`, ts_us: (n * 1_000_000) as Trade['ts_us'], price: 100 + n, amount: 1, side: 'buy', ...more });
const prints = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => print(from + i));

describe('standsAtEdge', () => {
  it('allows for a rounded scroll position at either edge', () => {
    const s = { scrollHeight: 1000, clientHeight: 100 };
    expect([0, 1, 20, 900].map((scrollTop) => standsAtEdge('top', { ...s, scrollTop }))).toEqual([true, true, false, false]);
    expect([0, 880, 899.4, 900].map((scrollTop) => standsAtEdge('bottom', { ...s, scrollTop }))).toEqual([false, false, true, true]);
  });
});

describe('keptScrollTop', () => {
  const at = (rowH: number, ...ids: number[]) => ({ rowH, lines: ids.map((n) => print(n)) });

  it('moves with the first line in view, part of a row included', () => {
    expect(keptScrollTop(at(20, 5, 4, 3, 2, 1), at(20, 7, 6, 5, 4, 3, 2, 1), 45)).toBe(85);
    expect(keptScrollTop(at(20, 1, 2, 3, 4, 5), at(20, 3, 4, 5, 6), 45)).toBe(5);
  });

  it('goes by the next line in view when the first is gone, then by the one above', () => {
    expect(keptScrollTop(at(20, 5, 4, 3, 2, 1), at(20, 6, 5, 4, 2, 1), 40)).toBe(40);
    expect(keptScrollTop(at(20, 5, 4, 3, 2, 1), at(20, 7, 6, 5, 4), 40)).toBe(80);
  });

  it('never leaves the list, and says when no line was kept', () => {
    expect(keptScrollTop(at(20, 1, 2, 3, 4, 5), at(20, 5, 6, 7), 40)).toBe(0);
    expect(keptScrollTop(at(20, 1, 2, 3), at(20, 7, 8, 9), 20)).toBeNull();
    expect(keptScrollTop(at(20), at(20, 1), 0)).toBeNull();
  });

  it('keeps the place when the rows get another height', () => {
    expect(keptScrollTop(at(20, 3, 2, 1), at(30, 3, 2, 1), 30)).toBe(45);
  });
});

describe('the Trades tape while its reader scrolls', () => {
  // jsdom has no layout: a scroller of 100 px that keeps its position inside its content, as a browser does.
  let viewH = VIEW;
  let resized: (() => void)[] = [];
  const positions = new WeakMap<Element, number>();
  const height = (el: Element) => parseFloat((el.firstElementChild as HTMLElement | null)?.style.height ?? '') || 0;
  beforeEach(() => {
    viewH = VIEW;
    resized = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(changed: () => void) {
        resized.push(changed);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => viewH);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return Math.max(viewH, height(this));
    });
    const inside = (el: Element, top: number) => Math.min(Math.max(0, top), Math.max(0, height(el) - viewH));
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return inside(this, positions.get(this) ?? 0);
    });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
      positions.set(this, inside(this, top));
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function tape(config: Record<string, unknown>, first: Trade[], gaps?: TradeGap[]) {
    const f = fakeData();
    const { env } = envFor('trades', config, f.data);
    render(() => <Trades {...env} />);
    const settle = async () => {
      flush();
      await tick();
      flush();
    };
    const show = async (trades: Trade[], g?: TradeGap[]) => {
      f.setTrades(trades, g);
      await settle();
    };
    await show(first, gaps);
    const scroller = () => document.querySelector<HTMLElement>('.overflow-auto')!;
    return {
      env,
      settle,
      show,
      scroller,
      async scroll(top: number) {
        scroller().scrollTop = top;
        fireEvent.scroll(scroller());
        await settle();
      },
      /** What stands in view: the price of each line and its distance from the top of the view. */
      inView() {
        const lines = [...scroller().querySelectorAll<HTMLElement>('[style*="translateY"]')].map((el) => {
          const y = Number(/translateY\((.*)px\)/.exec(el.style.transform)![1]) - scroller().scrollTop;
          return [y, el.querySelector('[data-pm-tape-gap]') ? 'gap' : el.querySelector('.pm-tape-row')!.children[1]!.textContent] as const;
        });
        return lines.filter(([y]) => y > -ROW && y < VIEW).sort((a, b) => a[0] - b[0]);
      },
      newest: () => screen.queryByRole('button', { name: 'Newest' }),
    };
  }

  /** Both orders: where the newest print stands, and a place in the middle. */
  const orders = [
    { order: 'desc', edge: () => 0 },
    { order: 'asc', edge: (el: HTMLElement) => el.scrollHeight - VIEW },
  ];

  it.each(orders)('follows new prints at the edge ($order)', async ({ order, edge }) => {
    const t = await tape({ sortOrder: order }, prints(1, 30));
    for (const last of [31, 40]) {
      await t.show(prints(1, last));
      expect(t.scroller().scrollTop).toBe(edge(t.scroller()));
      expect(t.inView().map(([, price]) => price)).toContain(`${100 + last}.00`);
      expect(t.newest()).toBeNull();
    }
  });

  it.each(orders)('keeps the rows in view while the reader is away from it ($order)', async ({ order }) => {
    const t = await tape({ sortOrder: order }, prints(1, 30));
    await t.scroll(207);
    const seen = t.inView();
    expect(seen).toHaveLength(6);
    // More prints at once than there are rows drawn around the view.
    for (const last of [31, 60]) {
      await t.show(prints(1, last));
      expect(t.inView()).toEqual(seen);
    }
    expect(t.newest()).toBeTruthy();
  });

  it.each(orders)('keeps them when the limit drops old prints ($order)', async ({ order }) => {
    const t = await tape({ sortOrder: order, tradesLimit: 30 }, prints(1, 30));
    await t.scroll(207);
    const seen = t.inView();
    await t.show(prints(1, 35));
    expect(t.scroller().scrollHeight).toBe(30 * ROW);
    expect(t.inView()).toEqual(seen);
  });

  it.each(orders)('stops at the oldest print when all rows in view were dropped ($order)', async ({ order }) => {
    const t = await tape({ sortOrder: order, tradesLimit: 30 }, prints(1, 30));
    await t.scroll(order === 'desc' ? 480 : 20);
    await t.show(prints(1, 50));
    expect(t.inView().map(([, price]) => price)).toContain('121.00');
    expect(t.newest()).toBeTruthy();
  });

  it.each(orders)('counts the mark of a break as a line ($order)', async ({ order }) => {
    const gap = { from_us: 30_000_000, to_us: 40_000_000 };
    const t = await tape({ sortOrder: order }, prints(1, 30));
    await t.scroll(207);
    const seen = t.inView();
    await t.show([...prints(1, 30), ...prints(40, 45)], [gap]);
    expect(t.inView()).toEqual(seen);
    // The mark itself in view stays there too.
    await t.scroll(order === 'desc' ? 80 : 580);
    const marked = t.inView();
    expect(marked.map(([, line]) => line)).toContain('gap');
    await t.show([...prints(1, 30), ...prints(40, 50)], [gap]);
    expect(t.inView()).toEqual(marked);
  });

  it.each(orders)('follows again once the reader is back at the edge ($order)', async ({ order, edge }) => {
    const t = await tape({ sortOrder: order }, prints(1, 30));
    await t.scroll(207);
    await t.scroll(edge(t.scroller()));
    expect(t.newest()).toBeNull();
    await t.show(prints(1, 40));
    expect(t.scroller().scrollTop).toBe(edge(t.scroller()));
  });

  it.each(orders)('follows again after a press of Newest ($order)', async ({ order, edge }) => {
    const t = await tape({ sortOrder: order }, prints(1, 30));
    await t.scroll(207);
    fireEvent.click(t.newest()!);
    await t.settle();
    expect(t.scroller().scrollTop).toBe(edge(t.scroller()));
    expect(t.newest()).toBeNull();
    await t.show(prints(1, 40));
    expect(t.scroller().scrollTop).toBe(edge(t.scroller()));
  });

  it('keeps the rows of a merged tape, whose newest row grows', async () => {
    const pairs = (to: number) => prints(1, to).map((t) => ({ ...t, price: 100 + Math.floor((t.ts_us / 1_000_000 - 1) / 3) }));
    const t = await tape({ mergeSamePrice: true }, pairs(88));
    await t.scroll(207);
    const seen = t.inView();
    for (const last of [89, 90, 95]) {
      await t.show(pairs(last));
      expect(t.inView()).toEqual(seen);
    }
  });

  it.each(orders)('keeps the place when a filter makes the list shorter ($order)', async ({ order }) => {
    const mixed = prints(1, 100).map((t, i) => ({ ...t, side: i % 2 ? ('sell' as const) : ('buy' as const) }));
    const t = await tape({ sortOrder: order }, mixed);
    // The place lies past the end of the shorter list; print 25 or 76 is the first in view.
    await t.scroll(1500);
    const [y, price] = t.inView()[0]!;
    expect([y, price]).toEqual([0, order === 'desc' ? '125.00' : '176.00']);
    t.env.setConfig({ filters: { side: order === 'desc' ? 'buy' : 'sell' } });
    await t.settle();
    expect(t.scroller().scrollHeight).toBe(50 * ROW);
    expect(t.inView()[0]).toEqual([y, price]);
  });

  it('follows again when a taller widget brings the reader to the edge', async () => {
    const t = await tape({ sortOrder: 'asc' }, prints(1, 30));
    await t.scroll(30 * ROW - VIEW - 40);
    expect(t.newest()).toBeTruthy();
    viewH = VIEW + 40;
    resized.forEach((changed) => changed());
    await t.settle();
    expect(t.newest()).toBeNull();
    await t.show(prints(1, 40));
    expect(t.scroller().scrollTop).toBe(40 * ROW - viewH);
  });

  it('starts at the newest print in another order', async () => {
    const t = await tape({}, prints(1, 30));
    await t.scroll(207);
    t.env.setConfig({ sortOrder: 'asc' });
    await t.settle();
    expect(t.scroller().scrollTop).toBe(30 * ROW - VIEW);
    expect(t.newest()).toBeNull();
  });

  it.each([{ autoScroll: false }, { sortBy: 'price' }])('leaves the scroll alone with %o', async (config) => {
    const t = await tape(config, prints(1, 30));
    await t.scroll(207);
    await t.show(prints(1, 40));
    expect(t.scroller().scrollTop).toBe(207);
    expect(t.newest()).toBeNull();
  });
});

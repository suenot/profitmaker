import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { VirtualList } from '../lib/VirtualList';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('VirtualList', () => {
  // jsdom has no layout: give every element a 300 x 400 client box (virtual-core reads clientWidth/clientHeight).
  const saved: [string, PropertyDescriptor | undefined][] = [];
  beforeEach(() => {
    for (const [key, value] of [['clientHeight', 400], ['clientWidth', 300]] as const) {
      saved.push([key, Object.getOwnPropertyDescriptor(Element.prototype, key)]);
      Object.defineProperty(Element.prototype, key, { configurable: true, get: () => value });
    }
  });
  afterEach(() => {
    for (const [key, d] of saved.splice(0)) if (d) Object.defineProperty(Element.prototype, key, d);
  });

  it('renders only the visible rows of 100 000 and follows scroll', async () => {
    const items = Array.from({ length: 100_000 }, (_, i) => i);
    const { getByTestId } = render(() => (
      <VirtualList items={items} rowHeight={20}>
        {(n) => <span>row {n}</span>}
      </VirtualList>
    ));
    await tick();
    flush();
    const list = getByTestId('vlist');
    const rows = () => Array.from(list.querySelectorAll('[data-index]'), (el) => Number(el.getAttribute('data-index')));
    expect(rows()[0]).toBe(0);
    expect(rows().length).toBeGreaterThan(10);
    expect(rows().length).toBeLessThan(100);

    Object.defineProperty(list, 'scrollTop', { configurable: true, value: 50_000 * 20 });
    fireEvent.scroll(list);
    await tick();
    flush();
    expect(rows()).toContain(50_000);
    expect(rows().length).toBeLessThan(100);
  });
});

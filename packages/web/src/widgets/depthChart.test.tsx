import { afterEach, expect, it } from 'vitest';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { BookLevel } from '@profitmaker/types/contract';
import { DepthChart } from './orderbook/DepthChart';

afterEach(cleanup);

it('draws once the book has levels, even when it mounted empty', async () => {
  const [bids, setBids] = createSignal<BookLevel[]>([]);
  const [asks, setAsks] = createSignal<BookLevel[]>([]);
  render(() => <DepthChart bids={bids()} asks={asks()} priceDecimals={2} amountDecimals={2} />);
  expect(document.body.textContent).toContain('No depth yet');
  setBids([[99, 1], [98, 2]]);
  setAsks([[101, 1], [102, 3]]);
  flush();
  await new Promise((r) => setTimeout(r, 0));
  const header = document.querySelector('[data-pm-depth]')!.textContent;
  expect(header).toContain('Bids 3.00');
  expect(header).toContain('Mid 100.00');
  expect(header).toContain('Asks 4.00');
});

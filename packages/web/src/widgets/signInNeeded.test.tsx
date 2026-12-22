import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { WidgetEnv } from './env';
import DomLadder from './dom/DomLadder';
import Footprint from './footprint/Footprint';
import Heatmap from './heatmap/Heatmap';
import OrderBook from './orderbook/OrderBook';
import Scalper from './scalper/Scalper';
import Trades from './trades/Trades';
import { envFor, fakeData, tick } from './testing';

// jsdom has no canvas: the bodies draw nothing and say so quietly.
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(cleanup);

const REFUSED = { code: 'UNAUTHORIZED', message: 'Access token required' };

const BODIES: [type: string, Body: (p: WidgetEnv) => JSX.Element, text: string][] = [
  ['orderbook', OrderBook, 'Sign in to view the order book'],
  ['trades', Trades, 'Sign in to view trades'],
  ['dom', DomLadder, 'Sign in to view the order book'],
  ['scalper', Scalper, 'Sign in to view the order book'],
  ['heatmap', Heatmap, 'Sign in to view the heatmap'],
  ['footprint', Footprint, 'Sign in to view the footprint'],
];

describe('market data that needs a sign-in', () => {
  it.each(BODIES)('%s sends a guest to the sign-in and shows its body once the data is given', async (type, Body, text) => {
    const f = fakeData();
    const { env } = envFor(type as never, {}, f.data);
    render(() => <Body {...env} />);
    f.setError(REFUSED);
    flush();
    await tick();
    expect(screen.getByText('Not signed in')).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(REFUSED.message)).toBeNull();
    f.setError(null);
    flush();
    await tick();
    expect(screen.queryByText('Not signed in')).toBeNull();
  });

  it.each(BODIES)('%s shows the answer of the server to somebody signed in', async (type, Body) => {
    const f = fakeData();
    const { env } = envFor(type as never, {}, f.data);
    env.portfolio = { ...env.portfolio, signedIn: () => true };
    render(() => <Body {...env} />);
    f.setError(REFUSED);
    flush();
    await tick();
    expect(screen.queryByText('Not signed in')).toBeNull();
    expect(screen.getAllByText(REFUSED.message).length).toBeGreaterThan(0);
  });
});

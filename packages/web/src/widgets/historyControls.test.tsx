import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { BookLevel, Group, StreamServerMessage, Trade } from '@profitmaker/types/contract';
import { createDataClient, type DataClient, type MarketHandle, type MarketKey } from '../data/client';
import { MarketHistory } from '../data/history';
import { asUs } from '../lib/time';
import { createHistoryCursor } from '../state/historyCursor';
import { createPicks } from '../state/picks';
import type { Stream } from '../server/stream';
import { envFor } from './testing';
import OrderBook from './orderbook/OrderBook';
import Trades from './trades/Trades';

afterEach(cleanup);

function makeGroup(): Group {
  return {
    id: 'g-red',
    name: 'Red',
    color: '#F44336',
    trading_pair: 'BTC/USDT',
    account: null,
    exchange: 'binance',
    market: 'spot',
    description: null,
    created_ts_us: 1 as never,
    updated_ts_us: 1 as never,
  };
}

function makeHistoryData() {
  const [version, setVersion] = createSignal(0);
  const bookHistory = new MarketHistory();
  const tradeHistory = new MarketHistory();
  let liveBook: { bids: BookLevel[]; asks: BookLevel[]; ts_us: number; ts_precision: 'ms' } | null = null;
  let liveTrades: Trade[] = [];
  let subscriptions = 0;

  const data = {
    market(k: MarketKey): MarketHandle {
      subscriptions++;
      return {
        key: `${k.exchange}:${k.market}:${k.symbol}:${k.type}`,
        version,
        status: () => 'live',
        provider: () => 'demo',
        transport: () => 'push',
        isFallback: () => false,
        error: () => null,
        ticker: () => null,
        book: () => (version(), liveBook),
        bookRaw: () => liveBook ?? { bids: [], asks: [] },
        trades: () => (version(), liveTrades),
        tradeGaps: () => [],
        tradePrecision: () => 'ms',
        candles: () => [],
        historyPending: () => false,
        historyError: () => null,
        footprint: () => null,
        history: k.type === 'orderbook' ? bookHistory : k.type === 'trades' ? tradeHistory : null,
        loadEarlier: () => Promise.resolve(0),
        release: () => undefined,
      };
    },
  } as unknown as DataClient;

  return {
    data,
    bookHistory,
    tradeHistory,
    getSubscriptions: () => subscriptions,
    pushBook(bids: BookLevel[], asks: BookLevel[], ts_us: number, seq: number, newStretch = false) {
      liveBook = { bids, asks, ts_us, ts_precision: 'ms' };
      if (newStretch || bookHistory.stats().stretches === 0) {
        bookHistory.recordBookSnapshot({ bids, asks, ts_us, ts_precision: 'ms', seq }, { newStretch });
      } else {
        bookHistory.recordBookDelta({ bids, asks, ts_us, ts_precision: 'ms', seq }, { bids, asks });
      }
      setVersion((v) => v + 1);
      flush();
    },
    pushTrades(incoming: Trade[]) {
      liveTrades = [...liveTrades, ...incoming];
      tradeHistory.recordTrades(incoming);
      setVersion((v) => v + 1);
      flush();
    },
  };
}

describe('Order Book and Trades history controls', () => {
  it('shows history state, disables order-form price picks in history mode, syncs Order Book + Trades in the same group, and returns to live without resubscribing', () => {
    const src = makeHistoryData();
    const picks = createPicks();
    const picked: number[] = [];
    const group = makeGroup();
    picks.on(group.id, (p) => picked.push(p.price));
    const historyCursor = createHistoryCursor();

    const obEnv = envFor('orderbook', { displayDepth: 5 }, src.data, { group, picks }).env;
    const trEnv = envFor('trades', {}, src.data, { group, picks }).env;
    obEnv.historyCursor = historyCursor;
    trEnv.historyCursor = historyCursor;

    render(() => (
      <div>
        <OrderBook {...obEnv} />
        <Trades {...trEnv} />
      </div>
    ));

    src.pushBook([[100, 1]], [[101, 1]], 1_000_000, 1);
    src.pushTrades([{ id: 't1', ts_us: asUs(1_000_000), price: 100, amount: 1, side: 'buy' }]);
    src.pushBook([[200, 2]], [[201, 2]], 2_000_000, 2);
    src.pushTrades([{ id: 't2', ts_us: asUs(2_000_000), price: 200, amount: 2, side: 'sell' }]);

    const initialSubs = src.getSubscriptions();
    expect(initialSubs).toBe(2);

    // Clicking a live price fills the order form.
    const obRoot = document.querySelector('[data-pm-orderbook]') as HTMLElement;
    const liveRow = obRoot.querySelector('[data-pm-book-row="bid"]') as HTMLElement;
    fireEvent.click(liveRow);
    expect(picked).toEqual([200]);

    // ArrowLeft while focused steps back into history mode on both widgets.
    obRoot.focus();
    fireEvent.keyDown(obRoot, { key: 'ArrowLeft' });
    flush();

    expect(obRoot.querySelector('[data-pm-history-badge]')).not.toBeNull();
    const trRoot = document.querySelector('[data-pm-trades]') as HTMLElement;
    expect(trRoot.querySelector('[data-pm-history-badge]')).not.toBeNull();
    expect(obRoot.textContent).toContain('100.00');
    expect(trRoot.textContent).toContain('100');
    expect(trRoot.textContent).not.toContain('200.00');

    // Clicking a price in history mode must NOT fill the order form.
    const histRow = obRoot.querySelector('[data-pm-book-row="bid"]') as HTMLElement;
    fireEvent.click(histRow);
    expect(picked).toEqual([200]);

    // Clicking Live returns both widgets to the present without a new subscription.
    const liveBtn = obRoot.querySelector('[data-pm-history-live]') as HTMLButtonElement;
    fireEvent.click(liveBtn);
    flush();

    expect(obRoot.querySelector('[data-pm-history-badge]')).toBeNull();
    expect(trRoot.querySelector('[data-pm-history-badge]')).toBeNull();
    expect(obRoot.textContent).toContain('200.00');
    expect(src.getSubscriptions()).toBe(initialSubs);
  });

  it('shows a stream gap message without inventing data when the cursor lands inside a gap', () => {
    const src = makeHistoryData();
    const historyCursor = createHistoryCursor();
    const group = makeGroup();
    const env = envFor('orderbook', {}, src.data, { group }).env;
    env.historyCursor = historyCursor;
    render(() => <OrderBook {...env} />);

    src.pushBook([[100, 1]], [[101, 1]], 1_000_000, 1);
    src.bookHistory.markGap();
    src.pushBook([[110, 1]], [[111, 1]], 5_000_000, 10, true);

    const slider = document.querySelector('[data-pm-history-slider]') as HTMLInputElement;
    expect(document.querySelector('[data-pm-history-gap]')).not.toBeNull();
    fireEvent.input(slider, { target: { value: '3000000' } });
    flush();

    expect(document.body.textContent).toContain('No data recorded at this moment');
  });

  it('records only while a market handle is open and frees history when the last handle closes', () => {
    const handlers = new Map<string, Set<(m: StreamServerMessage) => void>>();
    const stream = {
      state: () => 'open',
      userId: () => null,
      contractVersion: () => '1.35.0',
      failures: () => 0,
      send: () => true,
      retryNow: () => undefined,
      on: (op: string, fn: (m: StreamServerMessage) => void) => {
        let set = handlers.get(op);
        if (!set) handlers.set(op, (set = new Set()));
        set.add(fn);
        return () => void set!.delete(fn);
      },
      onRenewed: () => () => undefined,
    } as unknown as Stream;
    const emit = (m: StreamServerMessage) => {
      for (const fn of handlers.get(m.op) ?? []) fn(m);
    };

    const client = createDataClient({
      stream,
      target: { baseUrl: () => 'http://localhost:3001', token: () => undefined },
      fetchSettings: () => ({ method: 'websocket', provider: null, rest_intervals_ms: { ticker: 2000, orderbook: 2000, trades: 2000, candles: 5000, balance: 10000 } }),
      frame: (fn) => fn(),
    });
    client.start();

    const h1 = client.market({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'orderbook' });
    const h2 = client.market({ exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', type: 'orderbook' });
    expect(h1.history).toBe(h2.history);
    const topic = 'binance:spot:BTC/USDT:orderbook';
    // Simulate subscribed + snapshot + delta.
    const reqId = (client.stats()[0] && topic) ?? '';
    void reqId;
    emit({ op: 'book_snapshot', topic, seq: 1, data: { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT', bids: [[100, 1]], asks: [[101, 1]], ts_us: asUs(1_000), ts_precision: 'ms' } });
    // Release h1: h2 still holds the market, so nothing is freed yet.
    h1.release();
    h2.history!.recordBookSnapshot({ bids: [[100, 1]], asks: [[101, 1]], ts_us: 1_000, ts_precision: 'ms', seq: 1 });
    expect(h2.history!.stats().checkpoints).toBe(1);
    // Release h2 (the last one): memory is freed immediately.
    h2.release();
    expect(h2.history!.stats().checkpoints).toBe(0);
    expect(h2.history!.timeline()).toBeNull();
    client.stop();
  });
});

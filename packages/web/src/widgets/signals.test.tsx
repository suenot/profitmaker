import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { RuntimeInfo, Signal, SignalList } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import type { Bus } from '../sync/bus';
import Signals from './signals/Signals';
import { formatSession, groupSignals, lastSession, readSignalsConfig, signalMarks, testNumbers, testSummary, tickerOf } from './signals/model';
import { envFor, fakeData, tick } from './testing';

/** The US close of a December day: 21:00 UTC. */
const close = (day: string) => Date.parse(`${day}T21:00:00Z`) * 1000;
const signal = (id: string, over: Partial<Signal> = {}): Signal =>
  ({ id, title: `Rule ${id}`, symbol: 'SPY', interval: '1D', state: 'inactive', reasons: [], session: '2026-12-17', ts_us: close('2026-12-17'), since: null, detail: null, events: [], ...over }) as Signal;
const event = (session: string, state: 'confirmed' | 'invalidated' = 'confirmed', detail: string | null = null) => ({ session, ts_us: close(session) as Signal['events'][number]['ts_us'], state, detail });
const tested = (verdict: 'passed' | 'not_passed' | 'too_few_trades' | 'not_tested', trades = 0, net_bp: number | null = null, chance_bp: number | null = null): Partial<Signal> => ({ test: { verdict, trades, net_bp, chance_bp } });
const listOf = (...signals: Signal[]): SignalList => ({ signals, from: '2026-06-20', validated_on: 'synthetic' }) as unknown as SignalList;

afterEach(cleanup);

async function settle() {
  for (let i = 0; i < 3; i++) {
    flush();
    await tick();
  }
  flush();
}

function mount(answer: (q: Record<string, unknown>) => SignalList, opts: { config?: Record<string, unknown>; pair?: string; features?: object; mode?: string } = {}) {
  const query = vi.fn(async (_n: string, q: Record<string, unknown>) => answer(q));
  const made = envFor('signals', opts.config ?? {}, fakeData().data, {
    bus: { query } as unknown as Partial<Bus>,
    group: { trading_pair: opts.pair ?? 'SPY/USDT:USDT' },
  });
  made.env.system.runtime = () => ({ mode: opts.mode ?? 'server', features: opts.features ?? { signals: true } }) as unknown as RuntimeInfo;
  render(() => <Signals {...made.env} />);
  return { query, writes: made.writes };
}
const groups = () => [...document.querySelectorAll('[data-pm-signal-group]')].map((g) => [g.getAttribute('data-pm-signal-group'), [...g.querySelectorAll('[data-pm-signal]')].map((r) => r.getAttribute('data-pm-signal'))]);
const row = (id: string) => document.querySelector(`[data-pm-signal="${id}"]`)!;

describe('signals model', () => {
  it('knows the US ticker behind a contract or a token', () => {
    const of = Object.fromEntries(['SPY/USDT:USDT', 'QQQ/USDC:USDC', 'SPYX/USDT', 'AAPLon/USDT', 'NVDAB/USDT', 'US500/USDT:USDT', 'SPX500/USDT:USDT'].map((s) => [s, tickerOf(s)]));
    expect(of).toEqual({ 'SPY/USDT:USDT': 'SPY', 'QQQ/USDC:USDC': 'QQQ', 'SPYX/USDT': 'SPY', 'AAPLon/USDT': 'AAPL', 'NVDAB/USDT': 'NVDA', 'US500/USDT:USDT': 'SPX', 'SPX500/USDT:USDT': 'SPX' });
  });

  it('takes no coin for a ticker', () => {
    // SPX is a memecoin everywhere; a bare GME or SPY on the spot market is a token of somebody's.
    expect(['BTC/USDT', 'SPX/USDT', 'SPX/USDT:USDT', 'GME/USDT', 'SPY/USDT', 'constructor/USDT:USDT', ''].map(tickerOf)).toEqual(Array(7).fill(null));
  });

  it('puts the pressing states first and the quiet ones apart', () => {
    const g = groupSignals([signal('a'), signal('b', { state: 'approaching', since: '2026-12-15' }), signal('c', { state: 'approaching', since: '2026-12-17' }), signal('d', { state: null }), signal('e', { state: 'confirmed' })]);
    expect(g.active.map((x) => [x.state, x.signals.map((s) => s.id)])).toEqual([['confirmed', ['e']], ['approaching', ['c', 'b']]]);
    expect(g.quiet.map((x) => [x.state, x.signals.map((s) => s.id)])).toEqual([['inactive', ['a']], [null, ['d']]]);
  });

  it('writes a trading day without its year beside a day of the same year', () => {
    expect([formatSession('2026-12-17'), formatSession('2026-12-17', '2026-01-02'), formatSession('2025-12-17', '2026-01-02')]).toEqual(['Dec 17, 2026', 'Dec 17', 'Dec 17, 2025']);
  });

  it('finds the last day read, and the events newest first', () => {
    const list = listOf(signal('a', { session: '2026-12-16', events: [event('2026-11-02'), event('2026-12-01', 'invalidated')] }), signal('b', { events: [event('2026-11-20')] }), signal('c', { session: null }));
    expect(lastSession(list)).toBe('2026-12-17');
    expect(signalMarks(list.signals).map((m) => [m.id, m.title])).toEqual([['a 2026-12-01 invalidated', 'Rule a'], ['b 2026-11-20 confirmed', 'Rule b'], ['a 2026-11-02 confirmed', 'Rule a']]);
  });

  it('puts the numbers of a test in words, and no mean of a few trades', () => {
    const numbers = (over: Partial<Signal>) => testNumbers(signal('a', over).test);
    expect(numbers(tested('not_passed', 1512, 12.4, -15))).toBe('Test on history: 1,512 trades. After costs a trade made +0.12% on average. The same signals on other dates made -0.15%.');
    expect(numbers(tested('too_few_trades', 1, 95, 60))).toBe('Test on history: 1 trade.');
    expect(numbers(tested('passed', 40))).toBe('Test on history: 40 trades.');
    expect(numbers(tested('not_passed', 40, 12))).toBe('Test on history: 40 trades. After costs a trade made +0.12% on average.');
    expect(numbers(tested('not_passed', 40, null, 15))).toBe('Test on history: 40 trades. The same signals on other dates made +0.15%.');
    expect([numbers(tested('not_tested')), numbers({})]).toEqual([null, null]);
  });

  it('sums up what is known about the rules shown', () => {
    const of = (...tests: Partial<Signal>[]) => testSummary(listOf(...tests.map((t, i) => signal(String(i), t))));
    expect(of(tested('passed', 40, 9, 1), tested('not_passed', 40, 1, 9), tested('not_tested'))).toBe('1 of 2 tested rules beat chance on market history.');
    expect(of(tested('not_passed', 40, 1, 9), tested('too_few_trades', 3))).toBe('No rule here beat chance in a test on market history.');
    // The rows say it: the rules were run, but nothing can be said of them.
    expect(of(tested('too_few_trades', 3), tested('not_tested'))).toBeNull();
    expect(of(tested('not_tested'), tested('not_tested'))).toBe('These rules were never tested on real market history.');
    // A source that says nothing about tests did not say that there were none.
    expect(of({}, {})).toBe('Nothing is known about how these rules did on market history.');
    expect([of(tested('not_tested'), {}), of()]).toEqual([null, null]);
  });

  it('reads its config', () => {
    expect([readSignalsConfig(null).all, readSignalsConfig({ all: true }).all, readSignalsConfig({ all: 'yes' }).all]).toEqual([false, true, false]);
  });
});

describe('Signals body', () => {
  it("shows the rules of the pair's ticker by where they stand", async () => {
    const { query } = mount(() => listOf(signal('a'), signal('b', { state: 'approaching', since: '2026-12-16' }), signal('c', { state: 'confirmed', since: '2026-12-15', detail: 'Buy above 600\nStop 590' })));
    await settle();
    expect(query).toHaveBeenCalledWith('signals.list', { symbol: 'SPY', days: 180 });
    expect(groups()).toEqual([['confirmed', ['c']], ['approaching', ['b']]]);
    expect(row('c').textContent).toContain('Buy above 600\nStop 590');
    expect(row('c').textContent).toContain('Since Dec 15');
    // The ticker is in the tab: the rows do not repeat it.
    expect(row('c').textContent).not.toContain('SPY');
    expect(document.body.textContent).toContain('As of the US close on Dec 17, 2026.');
    expect(document.body.textContent).toContain('Nothing is known about how these rules did on market history.');
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 rule without a signal' }));
    await settle();
    expect(groups()).toEqual([['confirmed', ['c']], ['approaching', ['b']], ['inactive', ['a']]]);
  });

  it('switches to every ticker', async () => {
    const { writes } = mount(() => listOf(signal('a', { state: 'confirmed' })));
    await settle();
    expect(screen.getByRole('radio', { name: 'SPY' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(writes).toEqual([{ all: true }]);
    cleanup();
    const all = mount(() => listOf(signal('a', { state: 'confirmed', symbol: 'QQQ' })), { config: { all: true } });
    await settle();
    expect(all.query).toHaveBeenCalledWith('signals.list', { days: 180 });
    expect(row('a').textContent).toContain('QQQ');
  });

  it('shows the whole list for a pair no rule follows, and says so', async () => {
    const { query } = mount(() => listOf(signal('a', { state: 'confirmed' })), { pair: 'BTC/USDT' });
    await settle();
    expect(query).toHaveBeenCalledWith('signals.list', { days: 180 });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByText('No rule follows BTC/USDT. These are for US stocks and indexes.')).toBeTruthy();
    expect(row('a').textContent).toContain('SPY');
  });

  it('says when there is nothing to act on', async () => {
    mount(() => listOf(signal('a'), signal('b', { state: null, session: null, reasons: ['No bars for SPY'] })));
    await settle();
    expect(screen.getByText('Nothing to act on now.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 rules without a signal' }));
    await settle();
    expect(row('b').textContent).toContain('No bars for SPY');
  });

  it('opens the history of a rule, newest first', async () => {
    mount(() => listOf(signal('a', { state: 'invalidated', since: '2026-12-10', events: [event('2025-12-30', 'confirmed', 'Buy above 580'), event('2026-12-10', 'invalidated')] })));
    await settle();
    expect(row('a').textContent).toContain('On Dec 10');
    const button = screen.getByRole('button', { name: 'History of Rule a' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    await settle();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect([...document.querySelectorAll('[data-pm-signal-history] li')].map((li) => li.textContent)).toEqual(['Dec 10Cancelled', 'Dec 30, 2025ConfirmedBuy above 580']);
  });

  it('says with every rule whether it beat chance, and gives the numbers under History', async () => {
    mount(() => listOf(signal('a', { state: 'confirmed', ...tested('not_passed', 512, 12, 15) }), signal('b', { state: 'confirmed' }), signal('c', { state: 'confirmed', ...tested('not_tested') })));
    await settle();
    expect(row('a').querySelector('[data-pm-signal-verdict]')!.textContent).toBe('No better than chance in a test');
    expect(row('b').querySelector('[data-pm-signal-verdict]')).toBeNull();
    expect(row('c').textContent).toContain('Not tested on history');
    expect(document.body.textContent).toContain('No rule here beat chance in a test on market history.');
    expect(document.body.textContent).not.toContain('never tested');
    // Only the rule with numbers has something to open; it has no events.
    expect(screen.getAllByRole('button', { name: /^History of/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['History of Rule a']);
    fireEvent.click(screen.getByRole('button', { name: 'History of Rule a' }));
    await settle();
    expect(document.querySelector('[data-pm-signal-test]')!.textContent).toBe('Test on history: 512 trades. After costs a trade made +0.12% on average. The same signals on other dates made +0.15%.');
    expect(document.querySelector('[data-pm-signal-history]')).toBeNull();
  });

  it('offers the whole list when the ticker has no rules', async () => {
    const { writes } = mount(() => listOf());
    await settle();
    expect(screen.getByText('No signals for SPY')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all signals' }));
    expect(writes).toEqual([{ all: true }]);
  });

  it('says what to do without a sign-in, without access and after a failure', async () => {
    const refuse = (code: ConstructorParameters<typeof ApiError>[0], message: string) => () => {
      throw new ApiError(code, message, 400, false);
    };
    mount(refuse('UNAUTHORIZED', 'x'));
    await settle();
    expect(screen.getByText('Sign in with your MarketMaker account to view signals')).toBeTruthy();
    cleanup();
    mount(refuse('FORBIDDEN', 'x'));
    await settle();
    expect(screen.getByText('No access to signals')).toBeTruthy();
    cleanup();
    const { query } = mount(refuse('UPSTREAM_UNAVAILABLE', 'The signals service cannot be reached.'));
    await settle();
    expect(document.body.textContent).toContain('The signals service cannot be reached.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('asks nothing of a server without signals', async () => {
    const { query } = mount(() => listOf(), { features: {} });
    await settle();
    expect(query).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('CONTROL_PANEL_URL');
    cleanup();
    mount(() => listOf(), { features: {}, mode: 'local' });
    await settle();
    expect(document.body.textContent).toContain('a local terminal has none');
  });
});

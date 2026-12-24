import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMANDS, signalListSchema, type CommandArgs } from '@profitmaker/types/contract';

// Tokens of this test: "token-of-<user>". Anything else is not a sign-in.
vi.mock('../middleware/requireUser', () => ({
  getSsoContextFromRequest: async (request: Request) => {
    const bearer = request.headers.get('authorization')?.slice(7) ?? '';
    return bearer.startsWith('token-of-') ? { ssoUserId: bearer.slice(9), bearer } : null;
  },
}));

const { SIGNALS_CACHE_MS, clearSignalsCache, listSignals, toSignal } = await import('./signals');
const { controlPanel, hasSignals } = await import('./signalsConfig');

const ENV = { CONTROL_PANEL_URL: 'https://panel.test/' };
const CLOSED = Date.parse('2026-12-17T21:00:00Z') * 1000;
const row = (over: Record<string, unknown> = {}) => ({
  strategy_id: 'R-1',
  strategy_version: '1.0.0',
  title: 'Close above the average',
  symbol: 'SPY',
  interval: '1D',
  status: 'ok',
  reasons: [],
  session: '2026-12-17',
  closed_us: CLOSED,
  state: 'confirmed',
  detail: 'Side: long\nStop: 169.01',
  since: '2026-12-16',
  events: [{ session: '2026-12-16', closed_us: CLOSED - 86_400_000_000, state: 'confirmed', detail: 'Side: long' }],
  ...over,
});
const list = (signals: unknown[] = [row()], over: Record<string, unknown> = {}) => ({
  schema: 'control-panel/signals/1',
  from: '2026-06-20',
  symbol: null,
  signals,
  validated_on: 'synthetic',
  live: false,
  strict_pit: false,
  execution_enabled: false,
  redistribution: 'private',
  ...over,
});
const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const input = (i: Record<string, unknown> = {}): CommandArgs<'signals.list'> => COMMANDS['signals.list'].input.parse(i);
const from = (user: string | null) => new Request('http://server/api/v2/commands/signals.list', { method: 'POST', headers: user ? { authorization: `Bearer token-of-${user}`, origin: 'https://terminal.test' } : {} });

let fetchMock: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;

beforeEach(() => {
  clearSignalsCache();
  fetchMock = vi.fn(async () => answer(list()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('signal settings', () => {
  it('takes an https address, or http on this machine: a sign-in token goes there', () => {
    expect(controlPanel(ENV)).toBe('https://panel.test');
    expect(controlPanel({ CONTROL_PANEL_URL: 'http://127.0.0.1:8790' })).toBe('http://127.0.0.1:8790');
    expect(controlPanel({})).toBeNull();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(controlPanel({ CONTROL_PANEL_URL: 'http://user:pass@panel.test' })).toBeNull();
    expect(controlPanel({ CONTROL_PANEL_URL: 'http://user:pass@panel.test' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('pass');
  });

  it('is off on a local terminal, which has no sign-in, but not in demo mode', () => {
    expect(hasSignals('cloud', ENV)).toBe(true);
    expect(hasSignals('selfhost', ENV)).toBe(true);
    expect(hasSignals('local', ENV)).toBe(false);
    expect(hasSignals('cloud', {})).toBe(false);
    expect(hasSignals('local', { PROFITMAKER_DEMO: '1' })).toBe(true);
  });
});

describe('toSignal', () => {
  it('gives a rule in the contract', () => {
    expect(toSignal(row())).toEqual({
      id: 'R-1',
      title: 'Close above the average',
      symbol: 'SPY',
      interval: '1D',
      state: 'confirmed',
      reasons: [],
      session: '2026-12-17',
      ts_us: CLOSED,
      since: '2026-12-16',
      detail: 'Side: long\nStop: 169.01',
      events: [{ session: '2026-12-16', ts_us: CLOSED - 86_400_000_000, state: 'confirmed', detail: 'Side: long' }],
    });
  });

  it('says how the rule did on real history', () => {
    const evidence = { verdict: 'not_passed', reason: null, trades: 512, net_bp: 12.4, moved_bp: 15 };
    expect(toSignal(row({ evidence }))!.test).toEqual({ verdict: 'not_passed', trades: 512, net_bp: 12.4, chance_bp: 15 });
    expect(toSignal(row({ evidence: { verdict: 'not_tested', reason: 'no_series', trades: 0, net_bp: null, moved_bp: null } }))!.test).toEqual({ verdict: 'not_tested', trades: 0, net_bp: null, chance_bp: null });
  });

  it('keeps a rule without a word about its test, and claims nothing for it', () => {
    for (const evidence of [undefined, null, 'passed', { verdict: 'excellent', trades: 5 }, { verdict: 'passed', trades: -1 }]) {
      const s = toSignal(row({ evidence }))!;
      expect(s.id).toBe('R-1');
      expect('test' in s).toBe(false);
    }
  });

  it('keeps a rule with no data and its reasons', () => {
    const none = row({ status: 'unsupported', state: null, session: null, closed_us: null, since: null, detail: null, events: [], reasons: ['no series for GME'] });
    expect(toSignal(none)).toMatchObject({ state: null, session: null, ts_us: null, reasons: ['no series for GME'], events: [] });
  });

  it('drops a row it cannot read and an event it does not know', () => {
    for (const bad of [{ state: 'exploded' }, { title: ' \n' }, { symbol: '' }, { strategy_id: 7 }]) expect(toSignal(row(bad))).toBeNull();
    expect(toSignal('junk')).toBeNull();
    expect(toSignal(row({ events: ['junk', { session: '2026-12-16', closed_us: 1.5, state: 'confirmed' }] }))!.events).toEqual([]);
  });

  it('cleans and bounds the texts, keeping the lines of a detail', () => {
    const s = toSignal(row({ title: 'A\u202e\n B', detail: ` one\u0007 \r\n\n two\t2 `, events: [{ session: '2026-12-16', closed_us: CLOSED, state: 'invalidated', detail: ' ' }] }))!;
    expect(s).toMatchObject({ title: 'A B', detail: 'one\ntwo 2' });
    expect(s.events[0]!.detail).toBeNull();
    expect(toSignal(row({ detail: 'x'.repeat(5000) }))!.detail!.length).toBe(600);
  });
});

describe('listSignals', () => {
  it('asks as the user, on its own connection and without the page address', async () => {
    const got = await listSignals(from('ann'), input({ symbol: 'spy', days: 30 }), ENV);
    expect(signalListSchema.safeParse(got).success).toBe(true);
    expect(got).toMatchObject({ from: '2026-06-20', validated_on: 'synthetic' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://panel.test/api/v1/signals?days=30&symbol=SPY');
    expect(init).toMatchObject({ redirect: 'error', keepalive: false });
    expect(init.headers).toEqual({ accept: 'application/json', authorization: 'Bearer token-of-ann' });
  });

  it('keeps an answer for the user who asked, never for another one', async () => {
    vi.useFakeTimers();
    await Promise.all([listSignals(from('ann'), input(), ENV), listSignals(from('ann'), input(), ENV)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(answer({ error: 'forbidden' }, 403));
    await expect(listSignals(from('bob'), input(), ENV)).rejects.toMatchObject({ body: { code: 'FORBIDDEN' } });
    await listSignals(from('ann'), input({ symbol: 'AAPL' }), ENV);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(SIGNALS_CACHE_MS + 1);
    await listSignals(from('ann'), input(), ENV);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('answers without a call when there is no control panel or no sign-in', async () => {
    await expect(listSignals(from('ann'), input(), {})).rejects.toMatchObject({ body: { code: 'NOT_SUPPORTED' } });
    await expect(listSignals(from(null), input(), ENV)).rejects.toMatchObject({ body: { code: 'UNAUTHORIZED', message: 'Sign in to see signals.' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [400, 'BAD_REQUEST'],
    [429, 'RATE_LIMITED'],
    [503, 'UPSTREAM_UNAVAILABLE'],
  ])('names what a %i means and asks again next time', async (status, code) => {
    fetchMock.mockResolvedValueOnce(answer({ error: 'x', message: 'token-of-ann' }, status));
    const failure = await listSignals(from('ann'), input(), ENV).catch((e: unknown) => e);
    expect(failure).toMatchObject({ body: { code } });
    expect(String((failure as Error).message)).not.toContain('token-of');
    await expect(listSignals(from('ann'), input(), ENV)).resolves.toMatchObject({ signals: [{ id: 'R-1' }] });
  });

  it('tells a slow service from a dead one, and an unreadable answer from both', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'));
    await expect(listSignals(from('ann'), input(), ENV)).rejects.toMatchObject({ body: { code: 'TIMEOUT' } });
    fetchMock.mockRejectedValueOnce(new TypeError('refused'));
    await expect(listSignals(from('ann'), input(), ENV)).rejects.toMatchObject({ body: { code: 'UPSTREAM_UNAVAILABLE', message: 'The signals service cannot be reached.' } });
    for (const body of ['<html>', list([], { schema: 'control-panel/signals/2' }), []]) {
      fetchMock.mockResolvedValueOnce(answer(body));
      await expect(listSignals(from('ann'), input(), ENV)).rejects.toMatchObject({ body: { message: 'The signals service sent an answer this server cannot read.' } });
    }
  });

  it('leaves out the rows it cannot read', async () => {
    fetchMock.mockResolvedValue(answer(list([row(), 'junk', row({ strategy_id: 'R-2' })])));
    expect((await listSignals(from('ann'), input(), ENV)).signals.map((s) => s.id)).toEqual(['R-1', 'R-2']);
  });

  it('gives invented signals in demo mode, with no sign-in and no call', async () => {
    const demo = { ...ENV, PROFITMAKER_DEMO: '1', PROFITMAKER_DEMO_NOW: '2026-12-18T12:00:00Z' };
    const got = await listSignals(from(null), input(), demo);
    expect(signalListSchema.safeParse(got).success).toBe(true);
    expect(got.from).toBe('2026-06-21');
    expect(got.signals.length).toBeGreaterThan(5);
    expect(got.signals.every((s) => s.test !== undefined && s.test.verdict !== 'passed')).toBe(true);
    expect((await listSignals(from(null), input({ symbol: 'aapl' }), demo)).signals.every((s) => s.symbol === 'AAPL')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

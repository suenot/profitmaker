import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { AssetFeedKey, AssetFeedMentions as Mentions } from '@profitmaker/types/contract';
import { ApiError } from '../server/http';
import type { Bus } from '../sync/bus';
import AssetFeedMentions from './assetfeed/AssetFeedMentions';
import { API_KEY_STORAGE, assetFeedKeyOf } from './assetfeed/key';
import { envFor, fakeData, tick } from './testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const days = (n: number, value: (i: number) => number | null) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, value: value(i) }));
const TS_US = Date.parse('2026-12-10T12:34:00Z') * 1000;
const refuse = (code: ConstructorParameters<typeof ApiError>[0], message = 'why') => new ApiError(code, message, 0, false);

type Input = Record<string, unknown>;
interface Server {
  key: string | null;
  keptIn: AssetFeedKey['kept_in'];
  /** Thrown instead of an answer, by command. */
  fails: Partial<Record<string, ApiError>>;
  mentions: (i: Input) => Partial<Mentions>;
}

/** The terminal server's side of the four commands. */
function serve(over: Partial<Server> = {}) {
  const server: Server = { key: 'saved', keptIn: 'database', fails: {}, mentions: () => ({}), ...over };
  const calls: Array<[string, Input]> = [];
  const status = (): AssetFeedKey => ({ is_set: server.key !== null, kept_in: server.keptIn });
  const query = vi.fn(async (name: string, input: Input) => {
    calls.push([name, input]);
    const failure = server.fails[name];
    if (failure) throw failure;
    switch (name) {
      case 'assetfeed.key':
        return status();
      case 'assetfeed.setKey':
        if (server.key === null || !input.if_none) server.key = input.api_key as string;
        return status();
      case 'assetfeed.removeKey':
        server.key = null;
        return status();
      case 'assetfeed.mentions':
        if (server.key === null) throw refuse('CONFLICT', 'No AssetFeed API key is set.');
        return { coin: input.coin, days: input.days, ts_us: TS_US, mentions: days(3, () => 1), index: [], ...server.mentions(input) };
      default:
        throw new Error(`unexpected ${name}`);
    }
  });
  const bus = { query } as unknown as Bus;
  const asked = (name: string) => calls.filter(([n]) => n === name).map(([, i]) => i);
  return { server, bus, calls, asked };
}

function mount(s: ReturnType<typeof serve>, opts: { pair?: string | null } = {}) {
  const { env, writes } = envFor('assetfeedMentions', {}, fakeData().data, { bus: s.bus as Partial<Bus> });
  if (opts.pair !== undefined) {
    const g = env.group()!;
    env.group = () => ({ ...g, trading_pair: opts.pair ?? null });
  }
  render(() => <AssetFeedMentions {...env} />);
  // The helper copies the bus: this is the one the widget sees.
  return { writes, store: assetFeedKeyOf(env.bus) };
}

async function settle() {
  for (let i = 0; i < 4; i++) {
    flush();
    await tick();
  }
  flush();
}

const text = () => document.body.textContent!;
const input = () => screen.getByLabelText('AssetFeed API key') as HTMLInputElement;
async function enter(key: string) {
  fireEvent.input(input(), { target: { value: key } });
  flush();
  fireEvent.submit(input().closest('form')!);
  await settle();
}

describe('AssetFeed Mentions body', () => {
  it('asks for a key, gives it to the server and shows mentions and sentiment', async () => {
    const s = serve({ key: null, mentions: () => ({ mentions: days(10, (i) => (i === 9 ? 40 : 10)), index: days(10, () => 72) }) });
    mount(s);
    expect(screen.getByLabelText('Loading mentions')).toBeTruthy();
    await settle();
    expect(screen.getByText('AssetFeed mentions')).toBeTruthy();
    expect(s.asked('assetfeed.mentions')).toEqual([]);
    await enter(' secret-key ');
    expect(s.asked('assetfeed.setKey')).toEqual([{ api_key: 'secret-key' }]);
    expect(s.asked('assetfeed.mentions')).toEqual([{ coin: 'BTC', days: 7 }]);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('secret-key');
    expect(document.body.innerHTML).not.toContain('secret-key');
    expect(text()).toContain('40 mentions on 2026-12-10');
    expect(text()).not.toContain('today');
    expect(text()).toContain('4.0x the usual');
    const moodEl = document.querySelector('[data-pm-mood]')!;
    expect(moodEl.textContent).toBe('Bullish (72/100)');
    expect(moodEl.className).toBe('pm-up-text');
    expect(text()).toMatch(/Updated \d\d:\d\d\./);
  });

  it('asks for 7 days by default and lets the user ask for more', async () => {
    const s = serve();
    const { writes } = mount(s);
    await settle();
    expect(s.asked('assetfeed.mentions')).toEqual([{ coin: 'BTC', days: 7 }]);
    for (const label of ['7d', '14d', '30d', '90d']) expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByText('90d'));
    expect(writes).toEqual([{ days: 90 }]);
    await settle();
    expect(s.asked('assetfeed.mentions')).toEqual([{ coin: 'BTC', days: 7 }, { coin: 'BTC', days: 90 }]);
  });

  it('shows why a longer window was refused, with the way back on screen', async () => {
    const s = serve();
    s.server.fails['assetfeed.mentions'] = refuse('FORBIDDEN', 'AssetFeed: this key does not include 30 days. Choose a shorter window.');
    mount(s);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('AssetFeed: this key does not include 30 days. Choose a shorter window.');
    expect(screen.getByText('7d')).toBeTruthy();
  });

  it('says why the sentiment is missing', async () => {
    mount(serve({ mentions: () => ({ index: null, index_problem: 'AssetFeed: this key has no requests left for now. Try again later.' }) }));
    await settle();
    expect(text()).toContain('Sentiment unavailable. AssetFeed: this key has no requests left for now.');
  });

  it('reads 7 days that end the day before yesterday', async () => {
    mount(serve({ mentions: () => ({ mentions: days(7, (i) => (i === 6 ? 40 : 10)), index: days(7, () => 30) }) }));
    await settle();
    expect(text()).toContain('40 mentions on 2026-12-07');
    expect(text()).toContain('4.0x the usual');
    expect(document.querySelector('[data-pm-mood]')!.textContent).toBe('Bearish (30/100)');
  });

  it('says when the newest day has no count, without calling it zero', async () => {
    mount(serve({ mentions: () => ({ mentions: days(7, (i) => (i === 6 ? null : 10)) }) }));
    await settle();
    expect(text()).toContain('10 mentions on 2026-12-06 (the newest day has no count yet)');
  });

  it('asks for new data only when told to', async () => {
    const s = serve();
    mount(s);
    await settle();
    fireEvent.click(screen.getByLabelText('Refresh now'));
    await settle();
    expect(s.asked('assetfeed.mentions')).toEqual([{ coin: 'BTC', days: 7 }, { coin: 'BTC', days: 7, fresh: true }]);
  });

  it('says when only the sentiment is missing', async () => {
    mount(serve({ mentions: () => ({ index: null }) }));
    await settle();
    expect(text()).toContain('1 mentions on 2026-12-03');
    expect(text()).toContain('Sentiment unavailable');
  });

  it('tells a refused key from a refused terminal session', async () => {
    const s = serve();
    s.server.fails['assetfeed.mentions'] = refuse('FORBIDDEN', 'AssetFeed does not accept this API key.');
    mount(s);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('AssetFeed does not accept this API key.');
    expect(screen.getByText('Replace key')).toBeTruthy();
    cleanup();
    const out = serve();
    out.server.fails['assetfeed.mentions'] = out.server.fails['assetfeed.key'] = refuse('UNAUTHORIZED', 'sign in');
    mount(out);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('did not accept your session');
    expect(screen.queryByText('Replace key')).toBeNull();
    expect(screen.queryByLabelText('AssetFeed API key')).toBeNull();
  });

  it('asks for a pair instead of showing BTC when the group has none, and still lets the key go', async () => {
    const s = serve();
    mount(s, { pair: null });
    await settle();
    expect(screen.getByText('Choose a pair in the group to see its mentions.')).toBeTruthy();
    expect(s.asked('assetfeed.mentions')).toEqual([]);
    fireEvent.click(screen.getByText('Remove key'));
    await settle();
    expect(s.server.key).toBeNull();
    expect(input()).toBeTruthy();
  });

  it('replaces the key: the old one stays until the new one is saved', async () => {
    const s = serve({ key: 'old' });
    mount(s);
    await settle();
    fireEvent.click(screen.getByText('Replace key'));
    await settle();
    expect(document.activeElement).toBe(input());
    fireEvent.click(screen.getByText('Cancel'));
    await settle();
    expect(text()).toContain('1 mentions on 2026-12-03');
    fireEvent.click(screen.getByText('Replace key'));
    await settle();
    s.server.fails['assetfeed.setKey'] = refuse('BAD_REQUEST', 'api_key: an API key has no spaces and only plain characters');
    await enter('new key with words');
    expect(screen.getByRole('alert').textContent).toContain('does not look like an AssetFeed API key');
    expect(input().value).toBe('new key with words');
    expect(s.server.key).toBe('old');
    delete s.server.fails['assetfeed.setKey'];
    await enter('new-key');
    expect(s.server.key).toBe('new-key');
    expect(text()).toContain('1 mentions on 2026-12-03');
    // Asked at the start and again with the new key.
    expect(s.asked('assetfeed.mentions')).toHaveLength(2);
  });

  it('says so when the key could not be removed', async () => {
    const s = serve();
    s.server.fails['assetfeed.removeKey'] = refuse('UPSTREAM_UNAVAILABLE', 'The keychain of this computer did not answer. Unlock it and try again.');
    mount(s);
    await settle();
    fireEvent.click(screen.getByText('Remove key'));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Unlock it and try again');
    expect(text()).toContain('1 mentions on 2026-12-03');
  });

  it('shows the form again when the server has lost the key', async () => {
    const s = serve({ keptIn: 'memory' });
    mount(s);
    await settle();
    expect(text()).toContain('keeps the key only until it restarts');
    s.server.key = null;
    fireEvent.click(screen.getByLabelText('Refresh now'));
    await settle();
    expect(input()).toBeTruthy();
    expect(text()).toContain('asks for it again');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['keychain', "this computer's keychain"],
    ['database', 'keeps the key encrypted'],
    ['memory', 'only until it restarts, then asks for it again'],
  ] as const)('says where the key goes: %s', async (keptIn, words) => {
    mount(serve({ key: null, keptIn }));
    await settle();
    expect(text().replace(/\s+/g, ' ')).toContain('This widget makes two requests every six hours while it is open (hourly if one fails)');
    expect(text().replace(/\s+/g, ' ')).toContain('AssetFeed is a paid API. A free key has 100 credits a month');
    expect(screen.getByText('AssetFeed pricing').getAttribute('href')).toBe('https://assetfeed.com/pricing');
    expect(document.querySelector('[data-pm-assetfeed-key]')!.textContent).toContain(words);
  });

  it('names a server that is too old, and offers another try after a failure', async () => {
    const old = serve();
    old.server.fails['assetfeed.key'] = refuse('NOT_FOUND', "unknown command 'assetfeed.key'");
    mount(old);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('needs terminal server 3.67.0 or newer');
    cleanup();
    const s = serve();
    s.server.fails['assetfeed.key'] = refuse('TIMEOUT', 'the server did not answer in time');
    mount(s);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('the server did not answer in time');
    delete s.server.fails['assetfeed.key'];
    fireEvent.click(screen.getByText('Try again'));
    await settle();
    expect(text()).toContain('1 mentions on 2026-12-03');
  });
});

describe('the key an earlier version left in this browser', () => {
  it('goes to the server once and is deleted here', async () => {
    localStorage.setItem(API_KEY_STORAGE, 'left-here ');
    const s = serve({ key: null });
    mount(s);
    await settle();
    expect(s.asked('assetfeed.setKey')).toEqual([{ api_key: 'left-here', if_none: true }]);
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(text()).toContain('1 mentions on 2026-12-03');
  });

  it('does not take the place of the key the server has', async () => {
    localStorage.setItem(API_KEY_STORAGE, 'left-here');
    const s = serve({ key: 'newer' });
    mount(s);
    await settle();
    expect(s.server.key).toBe('newer');
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
  });

  it('stays until the server takes it', async () => {
    localStorage.setItem(API_KEY_STORAGE, 'left-here');
    const s = serve({ key: null });
    s.server.fails['assetfeed.setKey'] = refuse('NETWORK', 'Failed to fetch');
    mount(s);
    await settle();
    expect(localStorage.getItem(API_KEY_STORAGE)).toBe('left-here');
    delete s.server.fails['assetfeed.setKey'];
    fireEvent.click(screen.getByText('Try again'));
    await settle();
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(s.server.key).toBe('left-here');
  });

  it('is dropped when it was never a key', async () => {
    localStorage.setItem(API_KEY_STORAGE, 'x');
    const s = serve({ key: null });
    s.server.fails['assetfeed.setKey'] = refuse('BAD_REQUEST');
    mount(s);
    await settle();
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
    expect(input()).toBeTruthy();
  });

  it('moves at the sign-in, with no widget on screen', async () => {
    const s = serve({ key: null });
    assetFeedKeyOf(s.bus).signedIn('u1');
    await settle();
    expect(s.calls).toEqual([]);
    localStorage.setItem(API_KEY_STORAGE, 'left-here');
    assetFeedKeyOf(s.bus).signedIn('u1');
    await settle();
    expect(s.server.key).toBe('left-here');
    expect(localStorage.getItem(API_KEY_STORAGE)).toBeNull();
  });
});

describe('the AssetFeed key of the signed-in user', () => {
  it('is asked for again when another user signs in, and their data replaces the old', async () => {
    const s = serve();
    const { store } = mount(s);
    store.signedIn('u1');
    await settle();
    expect(text()).toContain('1 mentions on 2026-12-03');
    s.server.key = null;
    store.signedIn('u2');
    flush();
    expect(text()).not.toContain('mentions on');
    await settle();
    expect(input()).toBeTruthy();
  });

  it('drops an answer that was asked before the sign-in', async () => {
    let first: ((a: AssetFeedKey) => void) | null = null;
    const query = vi.fn(() => (first ? Promise.resolve({ is_set: false, kept_in: 'database' }) : new Promise<AssetFeedKey>((r) => (first = r))));
    const store = assetFeedKeyOf({ query } as unknown as Bus);
    store.use();
    store.signedIn('u1');
    await settle();
    first!({ is_set: true, kept_in: 'database' });
    await settle();
    expect(store.state().status).toBe('none');
  });
});

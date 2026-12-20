import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Bus } from '../sync/bus';
import AssetFeedMentions from './assetfeed/AssetFeedMentions';
import { API_KEY_STORAGE, storeApiKey } from './assetfeed/key';
import { envFor, fakeData, tick } from './testing';

afterEach(() => {
  cleanup();
  storeApiKey('');
  localStorage.clear();
});

const days = (n: number, value: (i: number) => number | null) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, value: value(i) }));
const envelope = (series: { date: string; value: number | null }[], unit = 'mentions') => ({ status: 200, body: { success: true, status: 200, data: { success: true, data: { series, unit, days: series.length } } } });

function mount(answer: (url: string) => { status: number; body: unknown }, opts: { pair?: string | null } = {}) {
  const proxy = vi.fn(async (req: { url: string; headers?: Record<string, string> }) => answer(req.url));
  const { env, writes } = envFor('assetfeedMentions', {}, fakeData().data, { bus: { proxy } as unknown as Partial<Bus> });
  if (opts.pair !== undefined) {
    const g = env.group()!;
    env.group = () => ({ ...g, trading_pair: opts.pair ?? null });
  }
  render(() => <AssetFeedMentions {...env} />);
  return { proxy, writes };
}

async function settle() {
  for (let i = 0; i < 3; i++) {
    flush();
    await tick();
  }
}

describe('AssetFeed Mentions body', () => {
  it('asks for a key, keeps it in this browser and loads mentions and sentiment through the proxy', async () => {
    const { proxy } = mount((url) => (url.includes('kind=index') ? envelope(days(10, () => 72), 'index') : envelope(days(10, (i) => (i === 9 ? 40 : 10)))));
    expect(screen.getByText('AssetFeed mentions')).toBeTruthy();
    const input = screen.getByLabelText('AssetFeed API key') as HTMLInputElement;
    input.value = ' secret-key ';
    fireEvent.input(input);
    flush();
    fireEvent.submit(input.closest('form')!);
    await settle();
    expect(localStorage.getItem(API_KEY_STORAGE)).toBe('secret-key');
    expect(proxy).toHaveBeenCalledTimes(2);
    const first = proxy.mock.calls[0]![0];
    expect(first.url).toContain('/get_chart_data?class=crypto&identifier=BTC&kind=mentions&days=30');
    expect(first.headers).toMatchObject({ Authorization: 'Bearer secret-key' });
    expect(document.body.textContent).toContain('40 mentions today');
    expect(document.body.textContent).toContain('4.0x the usual');
    const moodEl = document.querySelector('[data-pm-mood]')!;
    expect(moodEl.textContent).toBe('Bullish (72/100)');
    expect(moodEl.className).toBe('pm-up-text');
    expect(document.body.textContent).toMatch(/Updated \d\d:\d\d, refreshes once an hour/);
  });

  it('keeps the window in the widget config', async () => {
    storeApiKey('k');
    const { proxy, writes } = mount(() => envelope(days(3, () => 1)));
    await settle();
    fireEvent.click(screen.getByText('7d'));
    expect(writes).toEqual([{ days: 7 }]);
    await settle();
    expect(proxy.mock.calls.some((c) => c[0].url.includes('days=7'))).toBe(true);
  });

  it('tells a refused key from a refused terminal session', async () => {
    storeApiKey('bad');
    mount(() => ({ status: 401, body: { success: false, status: 401, data: { success: false, error: { message: '' } } } }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('AssetFeed does not accept this API key');
    expect(screen.getByText('Change API key')).toBeTruthy();
    cleanup();
    mount(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'sign in' } } }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('did not accept your session');
    expect(screen.queryByText('Change API key')).toBeNull();
  });

  it('asks for a pair instead of showing BTC when the group has none', async () => {
    storeApiKey('k');
    const { proxy } = mount(() => envelope([]), { pair: null });
    await settle();
    expect(screen.getByText('Choose a pair in the group to see its mentions.')).toBeTruthy();
    expect(proxy).not.toHaveBeenCalled();
  });
});

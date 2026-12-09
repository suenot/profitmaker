// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const moduleFetch = vi.fn();
vi.mock('../../modules/api', () => ({ moduleFetch: (...args: unknown[]) => moduleFetch(...args) }));

import AssetFeedMentionsWidget from './AssetFeedMentionsWidget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'profitmaker.assetfeed.apiKey';

/** What the terminal server's proxy returns for one AssetFeed answer. */
function proxied(status: number, data: unknown): Response {
  return new Response(JSON.stringify({ success: status < 300, status, data }), { status });
}

function series(kind: 'mentions' | 'index', values: Array<number | null>) {
  return {
    success: true,
    data: {
      kind,
      unit: kind === 'mentions' ? 'mentions per day' : 'index points',
      days: values.length,
      series: values.map((value, i) => ({ date: `2026-12-0${i + 1}`, value })),
    },
  };
}

let container: HTMLDivElement;
let root: Root;

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<AssetFeedMentionsWidget widgetId="w1" />);
  });
  // let the two Promise.allSettled calls and the state updates settle
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  localStorage.clear();
  moduleFetch.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('AssetFeedMentionsWidget', () => {
  it('asks for a key first and calls nothing without one', async () => {
    await mount();

    expect(container.textContent).toContain('needs an AssetFeed API key');
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(moduleFetch).not.toHaveBeenCalled();
  });

  it('shows mentions, mood and a spike badge for the selected coin', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as { url: string; headers: Record<string, string> };
      expect(request.headers.Authorization).toBe('Bearer my-key');
      expect(request.url).not.toContain('my-key');
      const kind = new URL(request.url).searchParams.get('kind');
      return kind === 'mentions'
        ? proxied(200, series('mentions', [10, 12, 8, 10, 30]))
        : proxied(200, series('index', [50, 55, 58, 62, 70]));
    });

    await mount();

    expect(moduleFetch).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('BTC mentions');
    expect(container.textContent).toContain('30');
    expect(container.textContent).toContain('Bullish (70/100)');
    expect(container.textContent).toContain('3.0x the usual');
  });

  it('keeps the mentions when only the index is missing', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions'
        ? proxied(200, series('mentions', [10, 10, 10]))
        : proxied(422, { success: false, error: { code: 'unavailable', message: 'no index' } });
    });

    await mount();

    expect(container.textContent).toContain('mentions today');
    expect(container.textContent).toContain('Not enough posts');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('says plainly when the key is refused, and lets the user change it', async () => {
    localStorage.setItem(KEY, 'bad-key');
    moduleFetch.mockResolvedValue(proxied(401, { success: false, error: { code: 'invalid_api_key', message: 'Invalid or revoked API key.' } }));

    await mount();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('does not accept this API key');
    expect(container.textContent).toContain('Change API key');
  });

  it('says plainly when the usage limit is reached', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockResolvedValue(proxied(429, { success: false, error: { code: 'limit', message: 'limit' } }));

    await mount();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('limit');
  });

  it('shows a readable error when the terminal server cannot be reached', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockRejectedValue(new Error('Failed to fetch'));

    await mount();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Failed to fetch');
  });
});

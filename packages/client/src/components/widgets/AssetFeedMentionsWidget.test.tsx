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

  it('does not blame the AssetFeed key when the terminal server refuses the session', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'Access token required' }), { status: 401 }));

    await mount();

    const alert = container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alert).toContain('terminal server did not accept your session');
    expect(alert).not.toContain('API key');
    expect(container.textContent).not.toContain('Change API key');
  });

  it('does not call an earlier day today when today has no count', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [10, 12, 14, null])) : proxied(200, series('index', [50, 55, 58, 60]));
    });

    await mount();

    expect(container.textContent).toContain('14');
    expect(container.textContent).toContain('mentions on 2026-12-03 (no count for today yet)');
    expect(container.textContent).not.toContain('mentions today');
  });

  it('shows no count rather than zero when no day has one', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [null, null])) : proxied(200, series('index', [null, null]));
    });

    await mount();

    expect(container.textContent).toContain('No mention counts yet');
    expect(container.textContent).not.toContain('0 mentions today');
  });

  it('keeps the key in step across two widgets on one dashboard', async () => {
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [10, 10, 10])) : proxied(200, series('index', [50, 50, 50]));
    });
    const second = document.createElement('div');
    document.body.appendChild(second);
    const secondRoot = createRoot(second);

    await act(async () => {
      root.render(<AssetFeedMentionsWidget widgetId="w1" />);
      secondRoot.render(<AssetFeedMentionsWidget widgetId="w2" />);
    });
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(second.querySelector('input[type="password"]')).not.toBeNull();

    // Saving a key in one widget moves the other off its entry form.
    const input = container.querySelector('input[type="password"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'shared-key');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (container.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(second.querySelector('input[type="password"]')).toBeNull();
    expect(second.textContent).toContain('BTC mentions');

    // Removing it in one widget takes it away from the other.
    const remove = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Remove key') as HTMLButtonElement;
    await act(async () => {
      remove.click();
    });
    expect(second.querySelector('input[type="password"]')).not.toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();

    act(() => secondRoot.unmount());
    second.remove();
  });

  it('warns next to the key field that AssetFeed is paid and the free key is small', async () => {
    await mount();

    const form = container.querySelector('form') as HTMLFormElement;
    const note = form.nextElementSibling?.textContent ?? '';
    expect(note).toContain('AssetFeed is a paid API');
    expect(note).toContain('100 credits a month');
    expect(note).toContain('two requests an hour');
  });

  it('refreshes once an hour, not every 15 minutes', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [10, 10, 10])) : proxied(200, series('index', [50, 50, 50]));
    });
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    try {
      await mount();
      const delays = setIntervalSpy.mock.calls.map((call) => call[1]);
      expect(delays).toContain(60 * 60 * 1000);
      expect(delays).not.toContain(15 * 60 * 1000);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it('refreshes by hand with the refresh button', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [10, 10, 10])) : proxied(200, series('index', [50, 50, 50]));
    });

    await mount();
    expect(moduleFetch).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('refreshes once an hour');

    const button = container.querySelector('button[aria-label="Refresh now"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    await act(async () => {
      button.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(moduleFetch).toHaveBeenCalledTimes(4);
    expect(container.querySelector('button[aria-label="Refresh now"]')).not.toBeNull();
  });

  it('does not read a failed index request as too few posts', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions'
        ? proxied(200, series('mentions', [10, 10, 10]))
        : proxied(429, { success: false, error: { code: 'limit', message: 'limit' } });
    });

    await mount();

    expect(container.textContent).toContain('mentions today');
    expect(container.textContent).toContain('Sentiment unavailable');
    expect(container.textContent).not.toContain('Not enough posts');
  });

  it('drops a key kept only in memory when another tab changes the stored key', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    moduleFetch.mockImplementation(async (_path: string, init: RequestInit) => {
      const kind = new URL((JSON.parse(String(init.body)) as { url: string }).url).searchParams.get('kind');
      return kind === 'mentions' ? proxied(200, series('mentions', [10, 10, 10])) : proxied(200, series('index', [50, 50, 50]));
    });

    try {
      await mount();
      const input = container.querySelector('input[type="password"]') as HTMLInputElement;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setValue.call(input, 'memory-key');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        (container.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(container.querySelector('input[type="password"]')).toBeNull();

      // Another tab removes the stored key: the key kept here in memory must not survive it.
      await act(async () => {
        window.dispatchEvent(new StorageEvent('storage', { key: KEY, oldValue: 'memory-key', newValue: null }));
      });
      expect(container.querySelector('input[type="password"]')).not.toBeNull();
    } finally {
      setItem.mockRestore();
    }
  });

  it('shows a readable error when the terminal server cannot be reached', async () => {
    localStorage.setItem(KEY, 'my-key');
    moduleFetch.mockRejectedValue(new Error('Failed to fetch'));

    await mount();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Failed to fetch');
  });
});

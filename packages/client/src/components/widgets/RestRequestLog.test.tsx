// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRequestLog, flushRequestLog, installFetchLog } from '../../services/requestLog';
import { setTimeUnit } from '../../lib/timeUnit';
import RestRequestLog from './RestRequestLog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('RestRequestLog (#36)', () => {
  let hostEl: HTMLDivElement;
  let root: Root;
  const net = {
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      new Response(null, { status: String(input).includes('fail') || init?.method === 'PATCH' ? 502 : 200 })),
  };
  installFetchLog(net);

  beforeEach(() => {
    localStorage.clear();
    setTimeUnit('us');
    clearRequestLog();
    hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    root = createRoot(hostEl);
  });

  afterEach(() => {
    act(() => root.unmount());
    hostEl.remove();
  });

  const rows = () => [...hostEl.querySelectorAll('table[aria-label="REST requests"] tbody tr')].map((tr) =>
    [...tr.querySelectorAll('td')].slice(1).map((td) => td.textContent));

  it('lists requests newest first with status and duration, in µs or ms', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 12.3456));
    await net.fetch('https://api.test/ticker?symbol=BTC&token=secret');
    await net.fetch('https://api.test/fail', { method: 'POST' });
    vi.restoreAllMocks();

    await act(async () => root.render(<RestRequestLog />));
    expect(hostEl.textContent).toContain('REST requests (2, 1 failed)');
    expect(rows()).toEqual([
      ['POST', '502', '12,346 µs', 'https://api.test/fail'],
      ['GET', '200', '12,346 µs', 'https://api.test/ticker?symbol=BTC&token=***'],
    ]);

    const msButton = [...hostEl.querySelectorAll('[aria-label="Duration unit"] button')].find((b) => b.textContent === 'ms') as HTMLButtonElement;
    await act(async () => msButton.click());
    expect(rows()[0][2]).toBe('12.3 ms');
    expect(localStorage.getItem('profitmaker.timeUnit')).toBe('ms');
    expect(msButton.getAttribute('aria-pressed')).toBe('true');
  });

  it('updates live and clears', async () => {
    await act(async () => root.render(<RestRequestLog />));
    expect(hostEl.textContent).toContain('No REST requests yet');
    await act(async () => {
      await net.fetch('https://api.test/a');
      flushRequestLog();
    });
    expect(rows()).toHaveLength(1);
    await act(async () => (hostEl.querySelector('button[title="Clear the request log"]') as HTMLButtonElement).click());
    expect(rows()).toHaveLength(0);
  });
});

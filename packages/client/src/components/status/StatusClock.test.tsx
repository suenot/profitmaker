// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusClock, SecondsAgo } from './StatusClock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let parentRenders = 0;

/** Stands in for the terminal page: counts how often a tick re-renders it. */
const Page: React.FC<{ since: number }> = ({ since }) => {
  parentRenders++;
  return (
    <div>
      <span data-testid="clock"><StatusClock tz="utc" /></span>
      <span data-testid="ago"><SecondsAgo since={since} /></span>
    </div>
  );
};

const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  parentRenders = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('status clock (#106)', () => {
  it('ticks every second without re-rendering the page around it', async () => {
    await act(async () => {
      root.render(<Page since={Date.now()} />);
    });
    const first = text('clock');
    expect(text('ago')).toBe('0s ago');

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    expect(text('clock')).not.toBe(first);
    expect(text('ago')).toBe('3s ago');
    expect(parentRenders).toBe(1);
  });

  it('stops its timers on unmount', async () => {
    await act(async () => {
      root.render(<Page since={Date.now()} />);
    });
    expect(vi.getTimerCount()).toBe(2);

    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(container);
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import { solidWidget } from '@profitmaker/module-sdk/solid';
import { LiveListings } from './LiveListings';
import type { ModuleListing } from '../shared/types';

const enc = new TextEncoder();

const LIVE: ModuleListing = { id: 7, exchange: 'binance', symbol: 'DOGE', fullName: 'Dogecoin', type: 'listing', title: 't', url: null, listedAt: null, detectedAt: null, source: null };
const BACKFILL: ModuleListing = { ...LIVE, id: 1, symbol: 'PEPE' };

/** The /stream response body, with the abort signal captured for close assertions. */
function sseBody() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  const stream = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
  return {
    capture: (s?: AbortSignal | null) => { signal = s ?? undefined; },
    push: (text: string) => ctl.enqueue(enc.encode(text)),
    response: () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    get signal() { return signal; },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A widget context whose fetch routes the module's backend paths. */
function fakeCtx(stream: ReturnType<typeof sseBody> | { status: number; error: string }, recent?: () => Response, config: Record<string, unknown> = {}) {
  const notify = vi.fn();
  const reveal = vi.fn();
  const fetchImpl = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/stream') {
      if ('status' in stream) return json({ error: stream.error }, stream.status);
      stream.capture(init?.signal);
      return stream.response();
    }
    if (path.startsWith('/listings/recent')) return recent ? recent() : json({ listings: [BACKFILL] });
    if (path.startsWith('/status')) return json({ status: 'connecting' });
    throw new Error(`unexpected fetch ${path}`);
  });
  const ctx = {
    moduleId: 'listing',
    widgetId: 'w1',
    type: 'listing.live',
    config: () => config,
    setConfig: vi.fn(),
    onConfig: () => () => undefined,
    group: { current: null, subscribe: () => () => undefined },
    command: vi.fn(),
    market: () => () => undefined,
    fetch: fetchImpl,
    theme: { mode: () => 'dark' as const, onChange: () => () => undefined },
    notify,
    reveal,
  } satisfies WidgetContext;
  return { ctx, fetchImpl, notify, reveal };
}

async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  flush();
}

function mount(ctx: WidgetContext) {
  const host = document.createElement('div');
  document.body.append(host);
  const instance = solidWidget(LiveListings)(host, ctx);
  return () => {
    instance.dispose();
    host.remove();
  };
}

async function push(body: ReturnType<typeof sseBody>, frame: string) {
  body.push(frame);
  await settle();
}

describe('Live Listings (SDK 2)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('subscribes on mount, alerts through the context, closes the stream with the widget', async () => {
    const body = sseBody();
    const { ctx, fetchImpl, notify, reveal } = fakeCtx(body, undefined, { sound: false });
    const close = mount(ctx);
    await settle();
    expect(fetchImpl.mock.calls.filter(([p]) => p === '/stream')).toHaveLength(1);
    expect(document.body.textContent).toContain('PEPE');
    await push(body, 'event: hello\ndata: {"userId":"u1"}\n\n');
    await push(body, `event: listing\ndata: ${JSON.stringify(LIVE)}\n\n`);
    expect(document.body.textContent).toContain('DOGE');
    expect(notify).toHaveBeenCalledWith('info', 'Listing: DOGE on binance');
    expect(reveal).toHaveBeenCalledTimes(1);
    await push(body, 'event: status\ndata: {"state":"up"}\n\n');
    expect(document.body.textContent).toContain('live');
    close();
    expect(body.signal?.aborted).toBe(true);
  });

  it('merges replayed rows without alerting again', async () => {
    const body = sseBody();
    const { ctx, notify, reveal } = fakeCtx(body, undefined, { sound: false });
    const close = mount(ctx);
    await settle();
    await push(body, `event: listing\ndata: ${JSON.stringify(LIVE)}\n\n`);
    await push(body, `event: backfill\ndata: ${JSON.stringify(BACKFILL)}\n\n`);
    expect(document.body.textContent).toContain('PEPE');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
    await push(body, `event: backfill\ndata: ${JSON.stringify(LIVE)}\n\n`);
    expect((document.body.textContent!.match(/DOGE/g) ?? []).length).toBe(1);
    close();
  });

  it('shows the balance banner for a relayed billing status and clears it on recovery', async () => {
    const body = sseBody();
    const { ctx } = fakeCtx(body, undefined, { sound: false });
    const close = mount(ctx);
    await settle();
    await push(body, 'event: status\ndata: {"state":"billing"}\n\n');
    expect(document.body.textContent).toContain('MM balance exhausted — top up at auth.marketmaker.cc');
    await push(body, 'event: status\ndata: {"state":"up"}\n\n');
    expect(document.body.textContent).not.toContain('MM balance exhausted');
    close();
  });

  it.each([
    [401, 'sign in required'],
    [403, 'listingapis subscription required at auth.marketmaker.cc'],
    [402, 'MM balance exhausted — top up at auth.marketmaker.cc'],
    [503, 'terminal auth bridge not configured'],
  ])('maps a %i stream error to its banner', async (status, banner) => {
    const { ctx } = fakeCtx({ status, error: status === 503 ? 'terminal auth bridge not configured' : 'nope' });
    const close = mount(ctx);
    await settle();
    expect(document.body.textContent).toContain(banner);
    close();
  });

  it('shows the backfill error body (the server says why)', async () => {
    const body = sseBody();
    const { ctx } = fakeCtx(body, () => json({ error: 'terminal auth bridge not configured' }, 503));
    const close = mount(ctx);
    await settle();
    expect(document.body.textContent).toContain('terminal auth bridge not configured');
    close();
  });
});

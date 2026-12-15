// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;
const h = vi.hoisted(() => ({ socket: null as null | { fire: (ev: string) => void; open: () => void } }));

vi.mock('socket.io-client', () => ({
  io: () => {
    const handlers: Record<string, Handler[]> = {};
    const s = {
      connected: false,
      io: { on: () => {} },
      on: (ev: string, fn: Handler) => { (handlers[ev] ??= []).push(fn); return s; },
      emit: () => s,
      connect: () => s,
      fire: (ev: string) => { for (const fn of handlers[ev] ?? []) fn(); },
      open: () => { s.connected = true; s.fire('connect'); },
    };
    h.socket = s;
    return s;
  },
}));
vi.mock('@/services/ssoClient', () => ({ getSsoToken: () => 'token' }));
vi.mock('@/modules/api', () => ({ resolveServerBase: () => 'http://srv', resolveServerToken: () => undefined }));

describe('duplicateDashboard write-through (#83)', () => {
  it('creates the copy and its widgets on the server and adopts the server ids', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const posts: Array<{ path: string; body: any }> = [];
    let widgetSeq = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace('http://srv', '');
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        posts.push({ path, body });
        const id = path === '/api/dashboards' ? 'srv-d' : `srv-w${++widgetSeq}`;
        return new Response(JSON.stringify({ data: { id } }), { status: 200 });
      }
      return new Response('{}', { status: 503 }); // hydrate fails: stay on local state
    }));

    const { start } = await import('./syncBridge');
    const { useDashboardStore } = await import('@/store/dashboardStore');
    start();
    h.socket!.open();
    h.socket!.fire('authenticated');
    await new Promise((r) => setTimeout(r, 0));

    const store = useDashboardStore.getState();
    const srcId = store.addDashboard({
      title: 'Main',
      widgets: [],
      layout: { gridSize: { width: 1920, height: 1080 }, snapToGrid: true, gridStep: 10 },
      isDefault: true,
    } as any);
    const pos = { x: 0, y: 0, width: 300, height: 200, zIndex: 1 };
    store.addWidget(srcId, { type: 'chart', title: 'Chart', defaultTitle: 'Chart', position: pos, config: { tf: '1m' }, isVisible: true } as any);
    store.addWidget(srcId, { type: 'orderBook', title: 'Book', defaultTitle: 'Book', userTitle: 'My book', position: pos, config: {}, isVisible: true } as any);
    await vi.waitFor(() => expect(posts.length).toBe(3));
    posts.length = 0;
    widgetSeq = 0;

    const copyId = useDashboardStore.getState().duplicateDashboard(srcId);
    await vi.waitFor(() => expect(posts.length).toBe(3));

    expect(posts[0]).toMatchObject({ path: '/api/dashboards', body: { title: 'Main (Copy)', isDefault: false } });
    expect(posts.slice(1).map((p) => [p.path, p.body.dashboardId, p.body.type])).toEqual([
      ['/api/widgets', 'srv-d', 'chart'],
      ['/api/widgets', 'srv-d', 'orderBook'],
    ]);
    expect(posts[2].body.userTitle).toBe('My book');
    expect(posts[1].body).not.toHaveProperty('userTitle');

    await vi.waitFor(() => {
      const s = useDashboardStore.getState();
      const copy = s.dashboards.find((d) => d.id === 'srv-d');
      expect(copy?.widgets.map((w) => w.id)).toEqual(['srv-w1', 'srv-w2']);
      expect(s.activeDashboardId).toBe('srv-d');
    });
    expect(useDashboardStore.getState().dashboards.some((d) => d.id === copyId)).toBe(false);
  });
});

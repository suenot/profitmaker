import { describe, expect, it, vi } from 'vitest';
import { createRoot, createMemo, flush } from 'solid-js';
import { idbBackend, memoryBackend, type Backend } from './backend';
import { memoryChannelHub } from './channel';
import { createDocHost, type DocSpec } from './host';

interface Board {
  title: string;
  items: Array<{ id: string; label: string; n: number }>;
}

const boardSpec: DocSpec<Board> = { name: 'board', version: 2, initial: () => ({ title: 'empty', items: [] }) };

function spyBackend(inner: Backend = memoryBackend()) {
  const puts: string[][] = [];
  const backend: Backend = { ...inner, putDocs: async (entries) => { puts.push(entries.map(([n]) => n)); await inner.putDocs(entries); } };
  return { backend, puts };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('document host', () => {
  it('debounces writes and saves every changed document in one batch', async () => {
    const { backend, puts } = spyBackend();
    const host = createDocHost({ backend, delayMs: 20 });
    const board = host.define(boardSpec);
    const other = host.define<{ n: number }>({ name: 'other', version: 1, initial: () => ({ n: 0 }) });
    board.update((d) => { d.title = 'a'; });
    board.update((d) => { d.items.push({ id: 'x', label: 'X', n: 1 }); });
    other.update((d) => { d.n = 5; });
    expect(puts).toEqual([]);
    await tick(60);
    expect(puts).toEqual([['board', 'other']]);
    const saved = await backend.getDocs(['board', 'other']);
    expect(saved.get('board')).toMatchObject({ v: 2, data: { title: 'a', items: [{ id: 'x', label: 'X', n: 1 }] }, tab: host.tabId });
    expect(saved.get('other')?.data).toEqual({ n: 5 });
    host.dispose();
  });

  it('writes at least every maxDelayMs while changes keep coming', async () => {
    const { backend, puts } = spyBackend();
    let t = 0;
    const host = createDocHost({ backend, delayMs: 50, maxDelayMs: 100, now: () => t });
    const board = host.define(boardSpec);
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 6; i++) {
        board.update((d) => { d.title = String(i); });
        t += 30;
        await vi.advanceTimersByTimeAsync(30);
      }
    } finally {
      vi.useRealTimers();
    }
    await host.flush();
    expect(puts.length).toBeGreaterThanOrEqual(2);
    host.dispose();
  });

  it('loads saved documents and migrates or drops older shapes', async () => {
    const backend = memoryBackend();
    await backend.putDocs([
      ['board', { v: 1, data: { name: 'old title', rows: [{ id: 'a', label: 'A' }] }, saved_ts_us: 0, tab: 't' }],
      ['plain', { v: 3, data: { n: 1 }, saved_ts_us: 0, tab: 't' }],
    ]);
    const host = createDocHost({ backend });
    const board = host.define<Board>({
      ...boardSpec,
      load: (data, v) => {
        const d = data as { name: string; rows: Array<{ id: string; label: string }> };
        return v === 1 ? { title: d.name, items: d.rows.map((r) => ({ ...r, n: 0 })) } : (data as Board);
      },
    });
    const plain = host.define<{ n: number }>({ name: 'plain', version: 1, initial: () => ({ n: 7 }) });
    await host.load();
    expect(board.state.title).toBe('old title');
    expect(board.state.items).toEqual([{ id: 'a', label: 'A', n: 0 }]);
    // Another version and no load: the saved data is not trusted.
    expect(plain.state.n).toBe(7);
    host.dispose();
  });

  it('keeps unchanged items when a document is replaced', () => {
    const host = createDocHost({ backend: memoryBackend() });
    const board = host.define(boardSpec);
    board.replace({ title: 't', items: [{ id: 'a', label: 'A', n: 1 }, { id: 'b', label: 'B', n: 1 }] });
    flush();
    const a = board.state.items[0];
    let runs = 0;
    const dispose = createRoot((d) => {
      createMemo(() => {
        runs++;
        return board.state.items[0]?.label;
      });
      return d;
    });
    flush();
    const before = runs;
    board.replace({ title: 't', items: [{ id: 'a', label: 'A', n: 1 }, { id: 'b', label: 'B2', n: 2 }] });
    flush();
    expect(board.state.items[0]).toBe(a);
    expect(board.state.items[1]?.label).toBe('B2');
    expect(runs).toBe(before);
    dispose();
    host.dispose();
  });

  it('follows changes saved by another tab, unless it has its own unsaved ones', async () => {
    const backend = memoryBackend();
    const hub = memoryChannelHub();
    const a = createDocHost({ backend, channel: hub.open(), delayMs: 5 });
    const b = createDocHost({ backend, channel: hub.open(), delayMs: 5 });
    const boardA = a.define(boardSpec);
    const boardB = b.define(boardSpec);
    const seen: string[][] = [];
    b.onRemote((names) => seen.push(names));

    boardA.update((d) => { d.items.push({ id: 'w1', label: 'Chart', n: 1 }); });
    await a.flush();
    await tick(10);
    expect(boardB.state.items).toEqual([{ id: 'w1', label: 'Chart', n: 1 }]);
    expect(seen).toEqual([['board']]);
    expect(b.pending()).toEqual([]);

    // B edits and has not saved yet: A's next save does not overwrite B.
    boardB.update((d) => { d.title = 'mine'; });
    boardA.update((d) => { d.title = 'theirs'; });
    await a.flush();
    await tick(10);
    expect(boardB.state.title).toBe('mine');
    await b.flush();
    await tick(10);
    expect(boardA.state.title).toBe('mine');
    a.dispose();
    b.dispose();
  });

  it('keeps documents pending when a write fails, and retries', async () => {
    const inner = memoryBackend();
    let refuse = true;
    const backend: Backend = { ...inner, putDocs: async (e) => { if (refuse) throw new Error('quota'); await inner.putDocs(e); } };
    const host = createDocHost({ backend, delayMs: 5 });
    const board = host.define(boardSpec);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    board.update((d) => { d.title = 'kept'; });
    await expect(host.flush()).rejects.toThrow('quota');
    expect(host.pending()).toEqual(['board']);
    refuse = false;
    await tick(40); // the retry timer writes it
    expect(host.pending()).toEqual([]);
    expect((await inner.getDocs(['board'])).get('board')?.data).toMatchObject({ title: 'kept' });
    warn.mockRestore();
    host.dispose();
  });

  it('ignores another tab\'s version read while this tab changed the document', async () => {
    const inner = memoryBackend();
    const hub = memoryChannelHub();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const slowB: Backend = { ...inner, getDocs: async (n) => { await gate; return inner.getDocs(n); } };
    const a = createDocHost({ backend: inner, channel: hub.open() });
    const b = createDocHost({ backend: slowB, channel: hub.open() });
    const boardA = a.define(boardSpec);
    const boardB = b.define(boardSpec);
    boardA.update((d) => { d.title = 'from A'; });
    await a.flush();
    await tick(5); // B got the message and is reading
    boardB.update((d) => { d.title = 'from B'; });
    release();
    await tick(10);
    expect(boardB.state.title).toBe('from B');
    a.dispose();
    b.dispose();
  });

  it('round-trips through IndexedDB', async () => {
    const backend = await idbBackend('pm-test-roundtrip');
    const host = createDocHost({ backend });
    const board = host.define(boardSpec);
    board.update((d) => { d.items.push({ id: 'z', label: 'Z', n: 3 }); });
    await host.flush();
    const host2 = createDocHost({ backend: await idbBackend('pm-test-roundtrip') });
    const board2 = host2.define(boardSpec);
    await host2.load();
    expect(board2.state.items).toEqual([{ id: 'z', label: 'Z', n: 3 }]);
    await backend.setMeta('flag', { at: 1 });
    expect(await backend.getMeta('flag')).toEqual({ at: 1 });
    host.dispose();
    host2.dispose();
  });

  it('flushes when the page is hidden', async () => {
    const { backend, puts } = spyBackend();
    const host = createDocHost({ backend, delayMs: 10_000 });
    const board = host.define(boardSpec);
    const remove = host.flushOnHide(window);
    board.update((d) => { d.title = 'leaving'; });
    window.dispatchEvent(new Event('pagehide'));
    await host.flush();
    expect(puts[0]).toEqual(['board']);
    remove();
    host.dispose();
  });
});

import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createLayout, defaultLayout, type LayoutCtx } from '../wm/layout';
import { loadLayout, persistLayout, saveLayout } from '../wm/persist';

describe('layout persistence', () => {
  it('round-trips a layout through IndexedDB', async () => {
    const layout = defaultLayout();
    layout.windows[0]!.position.x = 123;
    await saveLayout(layout);
    expect(await loadLayout()).toEqual(layout);
  });

  it('writes the layout after a move, debounced', async () => {
    let actions!: LayoutCtx[1];
    render(() => {
      const ctx = createLayout(defaultLayout());
      actions = ctx[1];
      persistLayout(ctx[0], 10);
      return null;
    });
    actions.move('w-trades', 300, 200);
    flush();
    await new Promise((r) => setTimeout(r, 60));
    const saved = await loadLayout();
    expect(saved?.windows.find((w) => w.id === 'w-trades')?.position).toMatchObject({ x: 300, y: 200 });
  });
});

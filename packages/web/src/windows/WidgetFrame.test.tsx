import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { Widget, WidgetPosition } from '@profitmaker/types/contract';
import { memoryBackend } from '../persist/backend';
import { createDocHost } from '../persist/host';
import { createStores } from '../state/stores';
import type { Bus } from '../sync/bus';
import { WidgetFrame } from './WidgetFrame';

const T = 1 as never;
let frameQueue: Array<() => void> = [];
const runFrame = () => {
  const fns = frameQueue;
  frameQueue = [];
  for (const fn of fns) fn();
  flush();
};

beforeEach(() => {
  frameQueue = [];
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frameQueue.push(fn));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const base = (over: Partial<Widget> = {}): Widget => ({
  id: 'w1', dashboard_id: 'd1', type: 'chart', default_title: 'Chart', user_title: null,
  position: { x: 20, y: 450, width: 650, height: 330, z_index: 3 }, pre_collapse_position: null, config: {},
  group_id: null, show_group_selector: true, is_visible: true, is_minimized: false, created_ts_us: T, updated_ts_us: T,
  ...over,
});

const pointer = (type: string, x: number, y: number) => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
};

function setup(widgets: Widget[] = [base()]) {
  const host = createDocHost({ backend: memoryBackend() });
  const stores = createStores(host);
  stores.workspace.setAll([{ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets }]);
  flush();
  const log: unknown[][] = [];
  const bus = {
    widgets: {
      setFrames: (frames: Array<{ widget_id: string; position: WidgetPosition }>) => {
        log.push(['frames', frames]);
        stores.workspace.setFrames(frames);
      },
      bringToFront: (id: string) => {
        log.push(['front', id]);
        stores.workspace.raise(id);
      },
      update: (id: string, patch: Partial<Widget>) => {
        log.push(['update', id, patch]);
        stores.workspace.patchWidget(id, (w) => Object.assign(w, patch));
        return Promise.resolve();
      },
      remove: (id: string) => {
        log.push(['remove', id]);
        return Promise.resolve();
      },
    },
  } as unknown as Bus;
  const area = document.createElement('main');
  Object.defineProperty(area, 'clientWidth', { value: 1600 });
  Object.defineProperty(area, 'clientHeight', { value: 951 });
  let bodyRenders = 0;
  const Body = () => {
    bodyRenders++;
    return <div data-testid="content">content</div>;
  };
  const view = render(() => (
    <WidgetFrame widget={stores.workspace.widget('w1')!} siblings={() => stores.workspace.active()?.widgets ?? []} groups={stores.groups} bus={bus} area={() => area}>
      <Body />
    </WidgetFrame>
  ));
  const frame = () => view.container.querySelector<HTMLElement>('[data-pm-widget="w1"]')!;
  const part = (name: string) => frame().querySelector<HTMLElement>(`[data-pm-part="${name}"]`)!;
  return { stores, log, frame, part, bodyRenders: () => bodyRenders, host };
}

describe('widget frame', () => {
  it('draws the saved frame with the attributes the E2E suite reads', () => {
    const { frame } = setup();
    expect(frame().dataset.pmWidgetType).toBe('chart');
    expect(frame().dataset.pmState).toBe('normal');
    expect(frame().style.left).toBe('20px');
    expect(frame().style.top).toBe('450px');
    expect(frame().style.width).toBe('650px');
    expect(frame().style.zIndex).toBe('3');
    expect(frame().style.position).toBe('absolute');
  });

  it('drags by transform only, writes the store once at the end and does not re-render the body', () => {
    const { frame, part, log, stores, bodyRenders } = setup();
    fireEvent(part('header'), pointer('pointerdown', 100, 470));
    expect(log).toEqual([['front', 'w1']]);
    for (let i = 1; i <= 10; i++) window.dispatchEvent(pointer('pointermove', 100 + i * 5, 470 + i * 3));
    expect(frameQueue).toHaveLength(1);
    runFrame();
    expect(frame().style.transform).toBe('translate3d(50px, 30px, 0px)');
    expect(frame().style.left).toBe('20px');
    expect(log.filter((l) => l[0] === 'frames')).toEqual([]);
    window.dispatchEvent(pointer('pointerup', 150, 500));
    flush();
    const writes = log.filter((l) => l[0] === 'frames');
    expect(writes).toHaveLength(1);
    expect(stores.workspace.widget('w1')!.position).toMatchObject({ x: 70, y: 480, width: 650, height: 330 });
    expect(frame().style.transform).toBe('');
    expect(frame().style.left).toBe('70px');
    expect(bodyRenders()).toBe(1);
  });

  it('keeps a drag inside the work area', () => {
    const { part, stores } = setup();
    fireEvent(part('header'), pointer('pointerdown', 100, 470));
    window.dispatchEvent(pointer('pointermove', 100, 1400));
    window.dispatchEvent(pointer('pointerup', 100, 1400));
    flush();
    expect(stores.workspace.widget('w1')!.position.y).toBe(951 - 330);
  });

  it('a press on the header without a move writes no frame', () => {
    const { part, log } = setup();
    fireEvent(part('header'), pointer('pointerdown', 100, 470));
    window.dispatchEvent(pointer('pointerup', 100, 470));
    expect(log.filter((l) => l[0] === 'frames')).toEqual([]);
  });

  it('resizes from a handle, at least 250 x 150', () => {
    const { frame, stores } = setup();
    const se = frame().querySelector<HTMLElement>('[data-pm-resize="se"]')!;
    fireEvent(se, pointer('pointerdown', 670, 780));
    window.dispatchEvent(pointer('pointermove', 720, 810));
    runFrame();
    expect(frame().style.width).toBe('700px');
    expect(frame().style.height).toBe('360px');
    window.dispatchEvent(pointer('pointermove', 0, 0));
    window.dispatchEvent(pointer('pointerup', 0, 0));
    flush();
    expect(stores.workspace.widget('w1')!.position).toMatchObject({ width: 250, height: 150 });
  });

  it('renames on double click: Enter saves, Escape cancels, an empty title resets', () => {
    const { part, log } = setup([base({ user_title: 'Old' })]);
    fireEvent.dblClick(part('title'));
    flush();
    const input = part('title-input') as HTMLInputElement;
    expect(input.value).toBe('Old');
    fireEvent.input(input, { target: { value: '  BTC 1h ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    flush();
    expect(log.at(-1)).toEqual(['update', 'w1', { user_title: 'BTC 1h' }]);
    expect(part('title').textContent).toBe('BTC 1h');

    fireEvent.dblClick(part('title'));
    flush();
    fireEvent.input(part('title-input'), { target: { value: 'Temp' } });
    fireEvent.keyDown(part('title-input'), { key: 'Escape' });
    flush();
    expect(log.filter((l) => l[0] === 'update')).toHaveLength(1);
    expect(part('title').textContent).toBe('BTC 1h');

    fireEvent.dblClick(part('title'));
    flush();
    fireEvent.input(part('title-input'), { target: { value: '' } });
    fireEvent.blur(part('title-input'));
    flush();
    expect(log.at(-1)).toEqual(['update', 'w1', { user_title: null }]);
    expect(part('title').textContent).toBe('Chart');
  });

  it('collapses into its slot and maximizes over the window', () => {
    const { frame, part, log } = setup();
    fireEvent.click(part('maximize'));
    flush();
    expect(frame().dataset.pmState).toBe('maximized');
    expect(frame().style.position).toBe('fixed');
    expect(frame().style.zIndex).toBe('10001');
    expect(frame().querySelector('[data-pm-resize]')).toBeNull();
    fireEvent.click(part('maximize'));
    flush();
    expect(frame().dataset.pmState).toBe('normal');
    expect(log.filter((l) => l[0] === 'frames')).toEqual([]);

    fireEvent.click(part('collapse'));
    flush();
    // The click also raises the widget, as any click on a frame does.
    expect(log.filter((l) => l[0] === 'update')).toHaveLength(1);
    expect(frame().dataset.pmState).toBe('collapsed');
    expect(frame().style.height).toBe('var(--widget-header-h)');
    expect(frame().style.zIndex).toBe('10000');
    expect(frame().querySelector('[data-pm-part="body"]')).toBeNull();
  });

  it('runs the entrance animation once: a gesture ends it for good', () => {
    const { frame, part } = setup();
    expect(frame().classList.contains('animate-fade-in')).toBe(true);
    fireEvent(part('header'), pointer('pointerdown', 100, 470));
    flush();
    expect(frame().classList.contains('animate-fade-in')).toBe(false);
    window.dispatchEvent(pointer('pointermove', 120, 480));
    runFrame();
    window.dispatchEvent(pointer('pointerup', 120, 480));
    flush();
    expect(frame().classList.contains('animate-fade-in')).toBe(false);
  });

  it('leaves full screen when the widget is collapsed elsewhere', () => {
    const { frame, part, stores } = setup();
    fireEvent.click(part('maximize'));
    flush();
    stores.workspace.patchWidget('w1', (w) => {
      w.is_minimized = true;
    });
    flush();
    expect(frame().dataset.pmState).toBe('collapsed');
    expect(frame().style.position).toBe('absolute');
  });

  it('collapsing a maximized widget leaves full screen (parity fix 7)', () => {
    const { frame, part } = setup();
    fireEvent.click(part('maximize'));
    flush();
    fireEvent.click(part('collapse'));
    flush();
    expect(frame().dataset.pmState).toBe('collapsed');
    expect(frame().style.position).toBe('absolute');
    expect(frame().style.zIndex).toBe('10000');
  });

  it('hides the title when the group has a full instrument', () => {
    const { stores, frame } = setup([base({ group_id: 'g1' })]);
    stores.groups.setAll([{ id: 'g1', name: 'Red', color: '#F44336', trading_pair: 'BTC/USDT', account: 'a1', exchange: 'binance', market: 'spot', description: null, created_ts_us: T, updated_ts_us: T }]);
    flush();
    expect(frame().querySelector('[data-pm-part="title"]')).toBeNull();
    expect(frame().querySelector('[data-pm-part="group-selector"]')!.getAttribute('title')).toBe('Group: Red (click to change)');
    expect(frame().querySelector('[data-pm-part="instrument"]')!.textContent).toContain('BTC/USDT');
  });
});

describe('widget error boundary', () => {
  it('a widget that throws shows its error and leaves the frame working', () => {
    const host = createDocHost({ backend: memoryBackend() });
    const stores = createStores(host);
    stores.workspace.setAll([{ id: 'd1', title: 'Main', description: null, is_default: true, layout: {}, created_ts_us: T, updated_ts_us: T, widgets: [base()] }]);
    flush();
    const Broken = () => {
      throw new Error('boom');
    };
    const view = render(() => (
      <WidgetFrame widget={stores.workspace.widget('w1')!} siblings={() => []} groups={stores.groups} bus={{} as Bus} area={() => undefined}>
        <Broken />
      </WidgetFrame>
    ));
    expect(view.container.textContent).toContain('Chart stopped working');
    expect(view.container.textContent).toContain('boom');
    expect(view.container.querySelector('[data-pm-part="header"]')).not.toBeNull();
  });
});

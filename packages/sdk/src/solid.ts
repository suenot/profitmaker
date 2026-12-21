/**
 * Solid helpers for SDK 2 widgets. The module bundles its own solid-js 2;
 * the host only calls `mount`.
 */
import { createSignal, onCleanup, type Accessor } from 'solid-js';
import { render } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import type { GroupSnapshot, WidgetContext, WidgetInstance } from './v2';

/** A Solid component as a widget's `mount`. */
export function solidWidget(Component: (props: { ctx: WidgetContext }) => JSX.Element) {
  return (el: HTMLElement, ctx: WidgetContext): WidgetInstance => {
    const dispose = render(() => Component({ ctx }), el);
    return { dispose };
  };
}

/**
 * The widget's group as a signal, plus the AbortSignal of the current group:
 * start a request with `signal()` and a group change aborts it. Call inside a
 * component.
 */
export function useGroup(ctx: WidgetContext): { group: Accessor<GroupSnapshot | null>; signal: Accessor<AbortSignal> } {
  // The subscription writes at once, inside the component's scope: the signals allow owned writes.
  const [group, setGroup] = createSignal<GroupSnapshot | null>(ctx.group.current, { ownedWrite: true });
  const [signal, setSignal] = createSignal<AbortSignal>(new AbortController().signal, { ownedWrite: true });
  const off = ctx.group.subscribe((g, s) => {
    setSignal(() => s);
    setGroup(() => g);
  });
  onCleanup(off);
  return { group, signal };
}

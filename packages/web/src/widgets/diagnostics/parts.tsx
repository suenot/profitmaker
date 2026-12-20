import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { ChevronDown, RefreshCw, TriangleAlert, type IconNode } from 'lucide';
import { Icon } from '../../ui/Icon';

/** Parts shared by the Exchanges, Markets and Pairs diagnostics (React markup and classes). */

let ids = 0;

/**
 * A labelled dropdown: a button with the current choice and a menu under it.
 * A press outside closes the menu; so opening one dropdown closes the others.
 */
export function Dropdown(props: {
  label: string;
  icon: IconNode;
  text: string;
  disabled?: boolean;
  children: (close: () => void) => JSX.Element;
}) {
  const id = `pm-dd-${++ids}`;
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  createEffect(
    () => open(),
    (on) => {
      if (!on) return;
      const outside = (e: MouseEvent) => {
        if (root && !root.contains(e.target as Node)) setOpen(false);
      };
      document.addEventListener('mousedown', outside);
      return () => document.removeEventListener('mousedown', outside);
    },
  );
  return (
    <div>
      <div id={id} class="mb-2 block text-sm font-medium text-terminal-text">
        {props.label}
      </div>
      <div ref={(e) => (root = e)} class="relative">
        <button
          type="button"
          aria-labelledby={id}
          aria-expanded={open() ? 'true' : 'false'}
          disabled={props.disabled}
          onClick={() => setOpen(!open())}
          class="flex w-full items-center justify-between rounded border border-terminal-border bg-terminal-bg px-3 py-2 text-sm focus:border-terminal-accent focus:outline-none disabled:opacity-50"
        >
          <div class="flex items-center space-x-2">
            <Icon icon={props.icon} class="text-terminal-text/80" />
            <span>{props.text}</span>
          </div>
          <Icon icon={ChevronDown} class="text-terminal-text/70" />
        </button>
        <Show when={open()}>
          <div class="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-md border border-terminal-border bg-terminal-widget shadow-lg">
            {props.children(() => setOpen(false))}
          </div>
        </Show>
      </div>
    </div>
  );
}

/** A row of a dropdown menu. */
export function MenuItem(props: { onClick: () => void; class?: string; children: JSX.Element }) {
  return (
    <button type="button" class={['flex w-full items-center space-x-2 px-3 py-2 text-left text-sm hover:bg-terminal-accent/20', props.class ?? '']} onClick={() => props.onClick()}>
      {props.children}
    </button>
  );
}

/** The title of a list with its count on the right. */
export function ListHeader(props: { title: string; count: string }) {
  return (
    <div class="mb-2 flex items-center justify-between">
      <h3 class="text-sm font-medium text-terminal-text">{props.title}</h3>
      <span class="text-xs text-terminal-muted">{props.count}</span>
    </div>
  );
}

/** The spinner of a list that is loading. */
export function ListLoading(props: { text: string }) {
  return (
    <div class="flex items-center justify-center py-8 text-terminal-muted">
      <div class="h-6 w-6 animate-spin rounded-full border-b-2 border-terminal-accent" />
      <span class="ml-2 text-sm">{props.text}</span>
    </div>
  );
}

/** A failed load, told apart from an empty list, with a retry. */
export function ListError(props: { title: string; message: string; onRetry: () => void; class?: string }) {
  return (
    <div class={['rounded border border-terminal-negative/40 bg-terminal-bg p-4 text-sm', props.class ?? '']} role="alert">
      <div class="mb-1 flex items-center gap-2 font-medium text-terminal-negative">
        <Icon icon={TriangleAlert} /> {props.title}
      </div>
      <p class="mb-3 text-xs text-terminal-muted">{props.message}</p>
      <button
        type="button"
        onClick={() => props.onRetry()}
        class="inline-flex items-center gap-1.5 rounded border border-terminal-border px-2 py-1 text-xs text-terminal-text transition-colors hover:bg-terminal-accent/20"
      >
        <Icon icon={RefreshCw} size={12} /> Retry
      </button>
    </div>
  );
}

/** A box with a short message in place of a list. */
export function ListNote(props: { text: string; class?: string }) {
  return <div class={['rounded border border-terminal-border bg-terminal-bg p-4 text-center text-sm text-terminal-muted', props.class ?? '']}>{props.text}</div>;
}

/** The facts under a diagnostic, one strong label each. */
export function InfoPanel(props: { rows: readonly (readonly [string, string] | false)[] }) {
  return (
    <div class="rounded border border-terminal-border/50 bg-terminal-widget/50 p-3">
      <div class="space-y-1 text-xs text-terminal-muted">
        <For each={props.rows.filter((r): r is readonly [string, string] => r !== false)}>
          {(r) => (
            <div>
              <strong>{r[0]}:</strong> {r[1]}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/** A selectable row of a list (a real button: Enter, Space and focus come from the platform). */
export function OptionRow(props: { selected: boolean; title: string; onSelect: () => void; children: JSX.Element; class?: string }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={props.selected ? 'true' : 'false'}
      title={props.title}
      onClick={() => props.onSelect()}
      class={[
        'w-full cursor-pointer px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-terminal-accent',
        props.selected ? 'bg-terminal-accent/30' : 'hover:bg-terminal-accent/10',
        props.class ?? '',
      ]}
    >
      {props.children}
    </button>
  );
}

const OVERSCAN = 10;

/**
 * A list of fixed-height rows where only the visible ones (and 10 on each
 * side) are in the DOM (React: @tanstack/react-virtual).
 */
export function VirtualList<T>(props: { items: readonly T[]; rowHeight: number; label: string; class?: string; row: (item: () => T, index: number) => JSX.Element }) {
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewH, setViewH] = createSignal(0);
  let scroller: HTMLDivElement | undefined;
  onSettled(() => {
    if (!scroller) return;
    setViewH(scroller.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => scroller && setViewH(scroller.clientHeight));
    ro.observe(scroller);
    return () => ro.disconnect();
  });
  const visible = createMemo(() => {
    const h = props.rowHeight;
    const start = Math.max(0, Math.floor(scrollTop() / h) - OVERSCAN);
    const end = Math.min(props.items.length, Math.ceil((scrollTop() + viewH()) / h) + OVERSCAN);
    return Array.from({ length: Math.max(0, end - start) }, (_, k) => start + k);
  });
  return (
    <div ref={(e) => (scroller = e)} class={['overflow-auto', props.class ?? '']} style={{ contain: 'strict' }} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div role="listbox" aria-label={props.label} style={{ height: `${props.items.length * props.rowHeight}px`, width: '100%', position: 'relative' }}>
        <For each={visible()}>
          {(index) => (
            <div
              style={{ position: 'absolute', top: '0', left: '0', width: '100%', height: `${props.rowHeight}px`, transform: `translateY(${index * props.rowHeight}px)` }}
            >
              {props.row(() => props.items[index]!, index)}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

import { Show, createEffect, createRoot, createSignal, onCleanup, untrack } from 'solid-js';
import { COMMANDS, type CommandName } from '@profitmaker/types/contract';
import type { GroupSnapshot, MarketKey, MarketSnapshot, WidgetContext, WidgetInstance } from '@profitmaker/module-sdk/v2';
import { freeViewport } from '../../lib/viewport';
import { canSendToken } from '../../server/http';
import { collapsePatch } from '../../windows/frames';
import type { WidgetEnv } from '../env';
import { moduleWidget } from '../moduleRegistry';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const abortError = () => new DOMException('The group changed or the widget closed', 'AbortError');

/** The group as a module sees it. */
export function groupSnapshot(env: Pick<WidgetEnv, 'group' | 'instrument'>): GroupSnapshot | null {
  const g = env.group();
  if (!g) return null;
  const i = env.instrument();
  return { id: g.id, name: g.name, color: g.color, exchange: i?.exchange ?? null, market: i?.market ?? null, symbol: i?.symbol ?? null, account: g.account ?? null };
}
const sameGroup = (a: GroupSnapshot | null, b: GroupSnapshot | null) => JSON.stringify(a) === JSON.stringify(b);
const themeMode = (): 'dark' | 'light' => (document.documentElement.dataset.mode === 'light' ? 'light' : 'dark');

/**
 * The body of a module widget (SDK 2): mounts the module's definition into a
 * plain element with a context built from the widget's env, and disposes it
 * with the widget. Group listeners get a fresh AbortSignal per change (#207);
 * everything the widget opened (market data, listeners) closes with it.
 */
export default function ModuleWidgetBody(props: WidgetEnv & { part?: 'body' | 'settings' }) {
  const entry = () => moduleWidget(props.widget().type);
  const mountOf = (e: NonNullable<ReturnType<typeof entry>>) => (props.part === 'settings' ? e.def.settings : e.def.mount);
  const [error, setError] = createSignal<string | null>(null);
  let el: HTMLDivElement | undefined;

  // Listener sets the effects below feed; the module subscribes outside any Solid owner.
  const configListeners = new Set<(c: Readonly<Record<string, unknown>>) => void>();
  const groupListeners = new Map<(g: GroupSnapshot | null, s: AbortSignal) => void, AbortController>();
  const themeListeners = new Set<(m: 'dark' | 'light') => void>();
  let group = untrack(() => groupSnapshot(props));

  // Every key, nested ones included: a change from another tab reconciles the config in place.
  createEffect(
    () => JSON.stringify(props.widget().config),
    () => {
      const config = untrack(() => props.widget().config);
      for (const fn of configListeners) fn(config);
    },
  );
  createEffect(
    () => groupSnapshot(props),
    (next) => {
      if (sameGroup(next, group)) return;
      group = next;
      for (const [fn, ctrl] of groupListeners) {
        ctrl.abort(abortError());
        const fresh = new AbortController();
        groupListeners.set(fn, fresh);
        fn(next, fresh.signal);
      }
    },
  );
  const themeObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
    const m = themeMode();
    for (const fn of themeListeners) fn(m);
  });
  themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });

  const markets = new Set<() => void>();
  /** Closes what a mount opened through its context: group signals abort, listeners and market data go. */
  const closeMount = () => {
    for (const [, ctrl] of groupListeners) ctrl.abort(abortError());
    groupListeners.clear();
    configListeners.clear();
    themeListeners.clear();
    // A copy: each unsubscribe removes itself from the set.
    for (const off of Array.from(markets)) off();
  };

  const ctxFor = (moduleId: string): WidgetContext => ({
    moduleId,
    widgetId: untrack(() => props.widget().id),
    type: untrack(() => props.widget().type),
    config: () => untrack(() => props.widget().config),
    setConfig: (patch) => props.setConfig(patch),
    onConfig(fn) {
      configListeners.add(fn);
      return () => configListeners.delete(fn);
    },
    group: {
      get current() {
        return group;
      },
      subscribe(fn) {
        const ctrl = new AbortController();
        groupListeners.set(fn, ctrl);
        fn(group, ctrl.signal);
        return () => {
          groupListeners.get(fn)?.abort(abortError());
          groupListeners.delete(fn);
        };
      },
    },
    async command<T>(name: string, input: Record<string, unknown> = {}, o?: { signal?: AbortSignal }): Promise<T> {
      const spec = (COMMANDS as Record<string, { access: string; pageOnly?: boolean } | undefined>)[name];
      if (!spec) throw new Error(`unknown command "${name}"`);
      if (spec.access === 'trade') throw new Error(`${name} is a trade command: modules cannot place orders or move funds`);
      if (spec.pageOnly) throw new Error(`${name} takes or removes a secret of the user: modules cannot call it`);
      const signal = o?.signal;
      if (signal?.aborted) throw abortError();
      const answer = props.bus.query(name as CommandName, input as never) as Promise<T>;
      if (!signal) return answer;
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        answer.then(
          (v) => {
            signal.removeEventListener('abort', onAbort);
            if (!signal.aborted) resolve(v);
          },
          (err: unknown) => {
            signal.removeEventListener('abort', onAbort);
            if (!signal.aborted) reject(err);
          },
        );
      });
    },
    market(key: MarketKey, onData: (s: MarketSnapshot) => void) {
      const handle = props.data.market({ exchange: key.exchange, market: key.market, symbol: key.symbol, type: key.type, ...(key.timeframe ? { timeframe: key.timeframe as never } : {}) } as never);
      const stop = createRoot((dispose) => {
        createEffect(
          (): MarketSnapshot => {
            const b = handle.book();
            return { status: handle.status(), ticker: handle.ticker(), book: b ? { bids: b.bids, asks: b.asks } : null, trades: handle.trades(), candles: handle.candles() };
          },
          (s) => {
            onData(s);
          },
        );
        return dispose;
      });
      let open = true;
      const off = () => {
        if (!open) return;
        open = false;
        stop();
        handle.release();
        markets.delete(off);
      };
      markets.add(off);
      return off;
    },
    fetch(path: string, init?: RequestInit) {
      const base = props.system.connection.serverUrl().replace(/\/+$/, '');
      const url = `${base}/api/modules/${encodeURIComponent(moduleId)}${path.startsWith('/') ? path : `/${path}`}`;
      const headers = new Headers(init?.headers);
      const token = props.system.target.token();
      if (token && canSendToken(url)) headers.set('authorization', `Bearer ${token}`);
      return fetch(url, { ...init, headers });
    },
    theme: {
      mode: themeMode,
      onChange(fn) {
        themeListeners.add(fn);
        return () => themeListeners.delete(fn);
      },
    },
    notify(kind, title, text) {
      props.notify({ type: kind, title, ...(text ? { message: text } : {}) });
    },
    reveal() {
      const w = untrack(() => props.widget());
      if (w.is_minimized) void props.bus.widgets.update(w.id, collapsePatch(w, [w], freeViewport()));
    },
  });

  createEffect(
    () => entry(),
    (e) => {
      const host = el;
      const mount = e ? mountOf(e) : undefined;
      if (!e || !host || !mount) return;
      setError(null);
      let instance: WidgetInstance | (() => void) | void;
      try {
        instance = mount.call(e.def, host, ctxFor(e.moduleId));
      } catch (err) {
        setError(message(err));
      }
      return () => {
        try {
          if (typeof instance === 'function') instance();
          else instance?.dispose();
        } catch (err) {
          console.warn(`[modules] ${e.def.type} failed to dispose`, err);
        }
        // Whatever the module forgot to close goes with its mount (a new module version mounts afresh).
        closeMount();
        host.replaceChildren();
      };
    },
  );
  onCleanup(() => {
    closeMount();
    themeObserver?.disconnect();
  });

  return (
    <div class="relative h-full w-full" data-pm-module-widget={props.widget().type}>
      <Show when={error()}>{(m) => <p class="p-2 text-xs text-red-500">This module widget failed: {m()}</p>}</Show>
      <Show when={!entry()}>
        <p class="p-2 text-xs text-terminal-muted">The module of this widget is not loaded. The Module Store says why.</p>
      </Show>
      <div ref={(node) => (el = node)} class="h-full w-full" />
    </div>
  );
}

/**
 * SDK 2: framework-free module widgets for the SolidJS terminal.
 *
 * A widget is a `mount(el, ctx)` function: it draws into `el` with any
 * framework (or none) and returns how to dispose. The host gives it a context:
 * its config, its group (with an AbortSignal per change, #207), the command
 * catalog, market data, the theme and its own backend. A module bundle's
 * default export is `defineModule({ id, widgets })` from this entry, and its
 * manifest asks for `"minTerminalApi": ">=2.0.0"`.
 */
import type { BookLevel, Candle, Market, Ticker, Trade } from '@profitmaker/types/contract';

/** Version of the widget API this SDK describes: the terminal API version. */
export { TERMINAL_API_VERSION as WIDGET_API_VERSION } from './version';

/** The group a widget follows: the instrument and account it shares with its group. */
export interface GroupSnapshot {
  id: string;
  name: string;
  /** "transparent" for the default group. */
  color: string;
  exchange: string | null;
  market: Market | null;
  symbol: string | null;
  /** Central exchange account id, or null. */
  account: string | null;
}

export interface GroupHandle {
  /** The group now (null when the widget has none). */
  readonly current: GroupSnapshot | null;
  /**
   * Called at once with the current group, then on every change. `signal`
   * aborts on the next change and on dispose: pass it to requests, so an answer
   * for the previous symbol never lands under the new one. Returns the
   * unsubscribe.
   */
  subscribe(fn: (group: GroupSnapshot | null, signal: AbortSignal) => void): () => void;
}

export type MarketKind = 'ticker' | 'orderbook' | 'trades' | 'candles';

export interface MarketKey {
  exchange: string;
  market: Market;
  symbol: string;
  type: MarketKind;
  /** Candles only, e.g. "1m", "1h". */
  timeframe?: string;
}

/** What a market subscription holds now; fields beyond the subscribed type stay empty. */
export interface MarketSnapshot {
  status: 'connecting' | 'live' | 'retrying' | 'polling' | 'error';
  ticker: Ticker | null;
  book: { bids: readonly BookLevel[]; asks: readonly BookLevel[] } | null;
  trades: readonly Trade[];
  candles: readonly Candle[];
}

export interface WidgetContext {
  readonly moduleId: string;
  readonly widgetId: string;
  readonly type: string;
  /** The widget's saved config. */
  config(): Readonly<Record<string, unknown>>;
  /** Saves keys into the config (synced to the server and other tabs). */
  setConfig(patch: Record<string, unknown>): void;
  /** Called on every config change, including changes from other tabs. Returns the unsubscribe. */
  onConfig(fn: (config: Readonly<Record<string, unknown>>) => void): () => void;
  readonly group: GroupHandle;
  /**
   * Runs a command of the catalog (`GET /api/v2/commands`) as the signed-in
   * user. Trade commands (orders, leverage, transfers) are refused: a module
   * proposes, the user places orders in the terminal.
   */
  command<T = unknown>(name: string, input?: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<T>;
  /** Live market data, shared with every widget on the same key. Returns the unsubscribe. */
  market(key: MarketKey, onData: (snapshot: MarketSnapshot) => void): () => void;
  /** The module's own backend: `path` goes under /api/modules/<moduleId>, with the user's sign-in. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  readonly theme: {
    /** "dark" or "light"; the terminal's CSS variables (var(--...)) apply inside the widget too. */
    mode(): 'dark' | 'light';
    onChange(fn: (mode: 'dark' | 'light') => void): () => void;
  };
  /** A notice in the terminal: a toast and the notifications list. */
  notify(kind: 'info' | 'success' | 'warning' | 'error', title: string, message?: string): void;
  /** Brings the widget's window back when it is collapsed (for an alert the user should see). */
  reveal(): void;
}

export interface WidgetInstance {
  dispose(): void;
}

export interface WidgetDefinition {
  /** '<moduleId>.<name>' */
  type: string;
  title: string;
  description?: string;
  defaultSize: { width: number; height: number };
  /** Show the group circle in the header (default true). */
  showGroupSelector?: boolean;
  mount(el: HTMLElement, ctx: WidgetContext): WidgetInstance | (() => void) | void;
  /** The widget's panel in the settings drawer, mounted the same way; without it the header has no settings button. */
  settings?(el: HTMLElement, ctx: WidgetContext): WidgetInstance | (() => void) | void;
}

/** A module bundle's default export. */
export interface FrontendModule {
  sdk: 2;
  id: string;
  widgets: readonly WidgetDefinition[];
}

/** The default export of a module's frontend entry: `export default defineModule({ id: 'listing', widgets: [live] })`. */
export function defineModule(m: { id: string; widgets?: readonly WidgetDefinition[] }): FrontendModule {
  for (const w of m.widgets ?? []) {
    if (!w.type.startsWith(`${m.id}.`)) throw new Error(`widget type "${w.type}" must start with "${m.id}."`);
  }
  return { sdk: 2, id: m.id, widgets: m.widgets ?? [] };
}

/** Identity helper for a typed widget definition. */
export const defineWidget = (d: WidgetDefinition): WidgetDefinition => d;

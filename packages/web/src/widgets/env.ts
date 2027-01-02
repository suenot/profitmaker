import { createMemo } from 'solid-js';
import type { Group, Market, Widget } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import type { Portfolio } from '../portfolio/service';
import type { HistoryCursor } from '../state/historyCursor';
import type { Picks } from '../state/picks';
import type { RuntimeInfo } from '@profitmaker/types/contract';
import type { StreamState } from '../server/stream';
import type { ServerTarget } from '../server/http';
import type { Connection } from '../state/connection';
import type { Deals } from '../state/deals';
import type { Groups } from '../state/groups';
import type { Hotkeys } from '../state/hotkeys';
import type { NotificationType } from '../state/notifications';
import type { Prefs } from '../state/prefs';
import type { Bus } from '../sync/bus';
import { plain } from './config';
import type { WidgetLook } from './look';

/** The instrument a market widget shows. */
export interface MarketInstrument {
  exchange: string;
  market: Market;
  symbol: string;
}

/** What a widget body and its settings get from the terminal. */
export interface WidgetEnv {
  widget: () => Widget;
  /** The group the widget follows: its own, else the selected one, else the transparent one. */
  group: () => Group | undefined;
  /** The group's instrument; null until the group names exchange, market and pair. */
  instrument: () => MarketInstrument | null;
  /** The look the active theme gives books and tapes. */
  look: () => WidgetLook;
  data: DataClient;
  bus: Bus;
  prefs: Prefs;
  /** Merges a patch into the widget's config (saved on the server). */
  setConfig: (patch: Record<string, unknown>) => void;
  /** The trading hotkeys shared by the DOM Ladder and Scalper (kept in this browser). */
  hotkeys: Hotkeys;
  /** Adds a notice to the terminal's notifications (a toast and the list). */
  notify: (n: { type: NotificationType; title: string; message?: string }) => void;
  /** The user's portfolio across exchange accounts (the Balance widget, the balance footer). */
  portfolio: Portfolio;
  /** The deals the user keeps in this browser (the Deals widget). */
  deals: Deals;
  /** Prices picked in one widget for the others of its group (Order Book to Place Order). */
  picks: Picks;
  /** Shared history timestamp cursor across widgets of the same group and market (Order Book and Trades move together). */
  historyCursor?: HistoryCursor;
  /** The server this page uses: connection settings, the stream and the runtime (the data provider widgets). */
  system: SystemEnv;
}

export interface SystemEnv {
  connection: Connection;
  stream: { state: () => StreamState; failures: () => number; connectionId: () => string | null; reconnect: () => void };
  runtime: () => RuntimeInfo | null;
  /** HTTP to the server of the page (routes outside the command catalog: /api/modules, /api/v2/commands). */
  target: ServerTarget;
  /** The frontends of the server's modules: load errors by module id, loaded ids, and a reload after a change. */
  modules: { errors: () => Readonly<Record<string, string>>; loaded: () => readonly string[]; reload: () => Promise<void> };
  /** The user's server-side settings the Module Store edits. */
  settings: { builtinOff: () => readonly string[]; modulesOff: () => readonly string[]; set: (key: string, value: unknown) => void };
  /** The exchange accounts panel: whether this user can manage accounts here, and the way to it. */
  accounts: { manageable: () => boolean; open: () => void };
}

export interface WidgetEnvDeps {
  groups: Groups;
  data: DataClient;
  bus: Bus;
  prefs: Prefs;
  look: () => WidgetLook;
  hotkeys: Hotkeys;
  notify: WidgetEnv['notify'];
  portfolio: Portfolio;
  deals: Deals;
  picks: Picks;
  historyCursor?: HistoryCursor;
  system: SystemEnv;
}

export function instrumentOf(g: Group | undefined): MarketInstrument | null {
  return g && g.exchange && g.market && g.trading_pair ? { exchange: g.exchange, market: g.market as Market, symbol: g.trading_pair } : null;
}

/**
 * The environment of one widget. Create it inside a component: the instrument
 * is a memo that changes only when the exchange, market or pair does, so a
 * renamed or recolored group does not resubscribe the widget.
 */
export function createWidgetEnv(widget: () => Widget, deps: WidgetEnvDeps): WidgetEnv {
  const group = () => deps.groups.of(widget());
  const key = createMemo(() => {
    const i = instrumentOf(group());
    return i ? JSON.stringify([i.exchange, i.market, i.symbol]) : '';
  });
  const instrument = createMemo((): MarketInstrument | null => {
    const k = key();
    if (!k) return null;
    const [exchange, market, symbol] = JSON.parse(k) as [string, Market, string];
    return { exchange, market, symbol };
  });
  return {
    widget,
    group,
    instrument,
    look: deps.look,
    data: deps.data,
    bus: deps.bus,
    prefs: deps.prefs,
    hotkeys: deps.hotkeys,
    notify: deps.notify,
    portfolio: deps.portfolio,
    deals: deps.deals,
    picks: deps.picks,
    ...(deps.historyCursor ? { historyCursor: deps.historyCursor } : {}),
    system: deps.system,
    setConfig(patch) {
      const w = widget();
      deps.bus.widgets.update(w.id, { config: { ...plain(w.config), ...plain(patch) } });
    },
  };
}

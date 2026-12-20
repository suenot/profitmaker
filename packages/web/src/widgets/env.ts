import { createMemo } from 'solid-js';
import type { Group, Market, Widget } from '@profitmaker/types/contract';
import type { DataClient } from '../data/client';
import type { Groups } from '../state/groups';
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
}

export interface WidgetEnvDeps {
  groups: Groups;
  data: DataClient;
  bus: Bus;
  prefs: Prefs;
  look: () => WidgetLook;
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
  const group = () => deps.groups.get(widget().group_id ?? deps.groups.state.selected_group_id) ?? deps.groups.transparent();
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
    setConfig(patch) {
      const w = widget();
      deps.bus.widgets.update(w.id, { config: { ...plain(w.config), ...plain(patch) } });
    },
  };
}

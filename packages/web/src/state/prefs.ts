import { DEFAULT_WIDTH } from '../agent/width';
import type { DocHost } from '../persist/host';
import { isTzValue, type TzValue } from '../lib/tz';
import { loadLeverages } from '../trading/leverage';
import { isRow } from './sanitize';

/** What this viewer chose in this browser. */
export interface PrefsDoc {
  /** Time zone of the status-bar clock. */
  tz: TzValue;
  /** Durations in µs (default) or ms. */
  time_unit: 'us' | 'ms';
  /** Appearance (theme, mode, accent, ...); read by the shell, null for the defaults. */
  appearance: Record<string, unknown> | null;
  right_click_info_dismissed: boolean;
  /** The answer to the cookie banner, as the banner stored it. */
  cookie_consent: string | null;
  /** The agent column (local mode): open or not, its width in px, the agent it shows. */
  agent_open: boolean;
  agent_width: number;
  agent_preset: 'claude' | 'codex';
  /** The leverage of the next entry per account and instrument, where an order names its own (trading/leverage.ts). */
  order_leverage: Record<string, number>;
}

export const PREFS_VERSION = 1;

export const initialPrefs = (): PrefsDoc => ({
  tz: 'utc',
  time_unit: 'us',
  appearance: null,
  right_click_info_dismissed: false,
  cookie_consent: null,
  agent_open: false,
  agent_width: DEFAULT_WIDTH,
  agent_preset: 'claude',
  order_leverage: {},
});

export function loadPrefs(data: unknown, version: number): PrefsDoc | undefined {
  if (version !== PREFS_VERSION || !isRow(data)) return undefined;
  return {
    tz: isTzValue(data.tz) ? data.tz : 'utc',
    time_unit: data.time_unit === 'ms' ? 'ms' : 'us',
    appearance: isRow(data.appearance) ? data.appearance : null,
    right_click_info_dismissed: data.right_click_info_dismissed === true,
    cookie_consent: typeof data.cookie_consent === 'string' ? data.cookie_consent : null,
    agent_open: data.agent_open === true,
    agent_width: typeof data.agent_width === 'number' && data.agent_width > 0 ? data.agent_width : DEFAULT_WIDTH,
    agent_preset: data.agent_preset === 'codex' ? 'codex' : 'claude',
    order_leverage: loadLeverages(data.order_leverage),
  };
}

export type Prefs = ReturnType<typeof createPrefs>;

export function createPrefs(host: DocHost) {
  const doc = host.define<PrefsDoc>({ name: 'prefs', version: PREFS_VERSION, initial: initialPrefs, load: loadPrefs });
  return {
    doc,
    state: doc.state,
    set<K extends keyof PrefsDoc>(key: K, value: PrefsDoc[K]) {
      doc.update((d) => {
        d[key] = value;
      });
    },
  };
}

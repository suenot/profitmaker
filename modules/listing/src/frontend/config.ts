import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import { createSignal, onCleanup, type Accessor } from 'solid-js';
import { defaultLiveConfig } from './lib';

export type LiveConfig = ReturnType<typeof defaultLiveConfig>;

/** The widget's config with the defaults, following changes from the settings panel and other tabs. */
export function useLiveConfig(ctx: WidgetContext): Accessor<LiveConfig> {
  const [stored, setStored] = createSignal<Readonly<Record<string, unknown>>>(ctx.config(), { ownedWrite: true });
  onCleanup(ctx.onConfig((c) => setStored(c)));
  return () => ({ ...defaultLiveConfig(), ...(stored() as Partial<LiveConfig>) });
}

/** Runs `load` now and every `ms`, until the widget closes. */
export function every(ms: number, load: () => void): void {
  load();
  const t = setInterval(load, ms);
  onCleanup(() => clearInterval(t));
}

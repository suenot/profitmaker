import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import { useLiveConfig } from './config';

const ALERTS = [
  ['sound', 'Sound'],
  ['toast', 'Toast notification'],
  ['autoRestore', 'Bring the window back'],
] as const;
const TYPES = [
  ['listing', 'Listings'],
  ['new-pair', 'New pairs'],
] as const;

/** Live Listings settings: alerts, listing types and exchanges (none ticked means all). */
export function LiveListingsSettings(props: { ctx: WidgetContext }) {
  const ctx = props.ctx;
  const cfg = useLiveConfig(ctx);
  const [exchanges, setExchanges] = createSignal<string[]>([], { ownedWrite: true });
  let alive = true;
  onCleanup(() => (alive = false));
  void ctx
    .fetch('/exchanges')
    .then(async (res) => {
      if (alive && res.ok) setExchanges(((await res.json()) as { exchanges: string[] }).exchanges);
    })
    .catch(() => undefined);
  const toggle = (list: readonly string[], v: string, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v));

  return (
    <div class="pm-lw-settings">
      <div class="pm-lw-settings__section">Alerts</div>
      <For each={ALERTS}>
        {([key, label]) => (
          <label class="pm-lw-settings__row">
            <input type="checkbox" checked={cfg()[key]} onChange={(e) => ctx.setConfig({ [key]: e.currentTarget.checked })} />
            {label}
          </label>
        )}
      </For>
      <div class="pm-lw-settings__section">Types</div>
      <For each={TYPES}>
        {([t, label]) => (
          <label class="pm-lw-settings__row">
            <input type="checkbox" checked={cfg().types.includes(t)} onChange={(e) => ctx.setConfig({ types: toggle(cfg().types, t, e.currentTarget.checked) })} />
            {label}
          </label>
        )}
      </For>
      <div class="pm-lw-settings__section">Exchanges (none ticked means all)</div>
      <Show when={exchanges().length > 0} fallback={<div class="pm-lw-settings__hint">exchange list unavailable (module not configured?)</div>}>
        <For each={exchanges()}>
          {(ex) => (
            <label class="pm-lw-settings__row">
              <input type="checkbox" checked={cfg().exchanges.includes(ex)} onChange={(e) => ctx.setConfig({ exchanges: toggle(cfg().exchanges, ex, e.currentTarget.checked) })} />
              {ex}
            </label>
          )}
        </For>
      </Show>
    </div>
  );
}

import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import type { StatsData } from '../shared/types';
import { every } from './config';

const REFRESH_MS = 300_000;

/** The API counts pairs with no known quote currency under "?". */
const quoteName = (quote: string) => (quote === '?' ? 'other' : quote);

/** Listing Stats: totals, new listings over 24 hours, 7 and 30 days, and the most common quote currencies. */
export function Stats(props: { ctx: WidgetContext }) {
  const ctx = props.ctx;
  const [stats, setStats] = createSignal<StatsData | null>(null, { ownedWrite: true });
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  let alive = true;
  onCleanup(() => (alive = false));
  every(REFRESH_MS, () => {
    void (async () => {
      try {
        const res = await ctx.fetch('/stats');
        if (!alive) return;
        if (!res.ok) return void setError(res.status === 503 ? 'module not configured' : 'ListingAPIs unavailable');
        setError(null);
        setStats(((await res.json()) as { stats: StatsData | null }).stats);
      } catch {
        if (alive) setError('connection error');
      }
    })();
  });
  const g = () => stats()?.global_stats;
  const a = () => stats()?.activity_stats;
  const quotes = () => stats()?.pair_stats?.most_common_quote_currencies?.slice(0, 6) ?? [];
  const tiles = () =>
    [
      ['listings', g()?.total_listings],
      ['exchanges', g()?.total_exchanges],
      ['tickers', g()?.total_tickers],
      ['pairs', g()?.total_pairs],
    ] as const;

  return (
    <div class="pm-lw-stats">
      <Show when={error()}>{(e) => <div class="pm-lw-banner">{e()}</div>}</Show>
      <div class="pm-lw-stats__tiles">
        <For each={tiles()}>
          {([label, value]) => (
            <div class="pm-lw-tile">
              <div class="pm-lw-tile__value">{value ?? '—'}</div>
              <div class="pm-lw-tile__label">{label}</div>
            </div>
          )}
        </For>
      </div>
      <div class="pm-lw-stats__section">New listings</div>
      <div class="pm-lw-stats__activity">
        <Show when={a()}>
          {(act) => (
            <For each={[['24h', act().last_24_hours], ['7d', act().last_7_days], ['30d', act().last_30_days]] as const}>
              {([label, p]) => (
                <div class="pm-lw-act">
                  <div class="pm-lw-act__label">{label}</div>
                  <div class="pm-lw-act__value">{p.new_listings + p.new_pairs}</div>
                  <div class="pm-lw-act__sub">{p.top_exchange}</div>
                </div>
              )}
            </For>
          )}
        </Show>
      </div>
      <Show when={quotes().length > 0}>
        <div class="pm-lw-stats__section">Top quote currencies</div>
        <div class="pm-lw-stats__quotes">
          <For each={quotes()}>
            {(q) => (
              <span class="pm-lw-quote">
                {quoteName(q.quote)} · {q.count}
              </span>
            )}
          </For>
        </div>
      </Show>
      <Show when={g()?.last_updated}>{(at) => <div class="pm-lw-footer">updated {new Date(at()).toLocaleString()}</div>}</Show>
    </div>
  );
}

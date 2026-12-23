import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import type { TrendsData, TrendingExchange, TrendingTicker } from '../shared/types';
import { every } from './config';

type Period = '7d' | '30d';
type Kind = 'tickers' | 'exchanges';
const REFRESH_MS = 300_000;

function Change(props: { value: number; trend: 'up' | 'down' | 'stable' }) {
  const cls = () => (props.trend === 'up' ? 'pm-lw-chg--up' : props.trend === 'down' ? 'pm-lw-chg--down' : 'pm-lw-chg--stable');
  return (
    <span class={`pm-lw-chg ${cls()}`}>
      {props.value > 0 ? '+' : ''}
      {props.value.toFixed(1)}%
    </span>
  );
}

/** Listing Trends: the most listed tickers and the most active exchanges over 7 or 30 days, refreshed every 5 minutes. */
export function Trends(props: { ctx: WidgetContext }) {
  const ctx = props.ctx;
  const [data, setData] = createSignal<TrendsData | null>(null, { ownedWrite: true });
  const [period, setPeriod] = createSignal<Period>('7d');
  const [kind, setKind] = createSignal<Kind>('tickers');
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  let alive = true;
  onCleanup(() => (alive = false));
  every(REFRESH_MS, () => {
    void (async () => {
      try {
        const res = await ctx.fetch('/trends');
        if (!alive) return;
        if (!res.ok) return void setError(res.status === 503 ? 'module not configured' : 'ListingAPIs unavailable');
        const body = (await res.json()) as { trends: TrendsData | null };
        setError(null);
        setData(body.trends);
      } catch {
        if (alive) setError('connection error');
      }
    })();
  });
  // Upstream may leave out either list.
  const key = () => (period() === '7d' ? 'last_7_days' : 'last_30_days');
  const tickers = (): TrendingTicker[] => data()?.trending_tickers?.[key()] ?? [];
  const exchanges = (): TrendingExchange[] => data()?.trending_exchanges?.[key()] ?? [];
  const empty = () => (kind() === 'tickers' ? tickers().length === 0 : exchanges().length === 0);

  return (
    <div class="pm-lw-trends">
      <div class="pm-lw-tabs">
        <For each={['7d', '30d'] as Period[]}>
          {(p) => (
            <button type="button" class={`pm-lw-tab ${period() === p ? 'pm-lw-tab--active' : ''}`} onClick={() => setPeriod(p)}>
              {p}
            </button>
          )}
        </For>
        <span class="pm-lw-tabs__spacer" />
        <For each={['tickers', 'exchanges'] as Kind[]}>
          {(k) => (
            <button type="button" class={`pm-lw-tab ${kind() === k ? 'pm-lw-tab--active' : ''}`} onClick={() => setKind(k)}>
              {k}
            </button>
          )}
        </For>
      </div>
      <Show when={error()}>{(e) => <div class="pm-lw-banner">{e()}</div>}</Show>
      <div class="pm-lw-trends__rows">
        <Show when={!empty()}>
          <div class="pm-lw-trow pm-lw-trow--head">
            <span />
            <span>{kind() === 'tickers' ? 'Coin' : 'Exchange'}</span>
            <span class="pm-lw-trow__num">Listings</span>
            <span class="pm-lw-trow__num">{kind() === 'tickers' ? 'Exchanges' : 'Coins'}</span>
            <span class="pm-lw-trow__num" title={`Compared with the previous ${period() === '7d' ? 7 : 30} days`}>
              vs prev. {period()}
            </span>
          </div>
        </Show>
        <Show
          when={kind() === 'tickers'}
          fallback={
            <For each={exchanges()}>
              {(e) => (
                <div class="pm-lw-trow">
                  <span class="pm-lw-trow__rank">{e.rank}</span>
                  <span class="pm-lw-trow__sym">{e.exchange_name}</span>
                  <span class="pm-lw-trow__num">{e.listings_count}</span>
                  <span class="pm-lw-trow__num">{e.unique_tickers}</span>
                  <Change value={e.change_percentage} trend={e.trend} />
                </div>
              )}
            </For>
          }
        >
          <For each={tickers()}>
            {(t) => (
              <div class="pm-lw-trow">
                <span class="pm-lw-trow__rank">{t.rank}</span>
                <span class="pm-lw-trow__sym" title={t.ticker_full_name}>
                  {t.ticker_symbol}
                </span>
                <span class="pm-lw-trow__num">{t.listings_count}</span>
                <span class="pm-lw-trow__num">{t.exchanges_count}</span>
                <Change value={t.change_percentage} trend={t.trend} />
              </div>
            )}
          </For>
        </Show>
        <Show when={!error() && empty()}>
          <div class="pm-lw-empty">no trends data yet…</div>
        </Show>
      </div>
      <Show when={data()?.metadata?.last_updated}>{(at) => <div class="pm-lw-footer">updated {new Date(at()).toLocaleString()}</div>}</Show>
    </div>
  );
}

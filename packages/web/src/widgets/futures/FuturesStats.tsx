import { For, Show, children, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Percent, RefreshCw } from 'lucide';
import type { FuturesStats as Stats } from '@profitmaker/types/contract';
import { formatDay, formatHourMinute, nowUs } from '../../lib/time';
import { Icon } from '../../ui/Icon';
import type { MarketInstrument, WidgetEnv } from '../env';
import { formatPrice } from '../format';
import {
  FUTURES_STATS_REFRESH_MS,
  annualizedFundingPercent,
  basisPercent,
  errorText,
  formatAge,
  formatCompact,
  formatCountdown,
  formatFundingRate,
  formatSignedPercent,
  openInterestUnits,
  sectionNote,
  signClass,
} from './stats';

const price = (v: number | undefined) => (v === undefined ? '—' : formatPrice(v));

function Tile(props: { label: string; value: JSX.Element; sub?: JSX.Element; class?: string }) {
  const sub = children(() => props.sub);
  return (
    <div class={['rounded border border-terminal-border/60 p-2', props.class ?? '']}>
      <div class="text-xs text-terminal-muted">{props.label}</div>
      <div class="text-lg font-semibold tabular-nums">{props.value}</div>
      <Show when={sub()}>
        <div class="text-xs text-terminal-muted tabular-nums">{sub()}</div>
      </Show>
    </div>
  );
}

/**
 * A signed value in the price colors of the terminal (React: fixed green and
 * red). Marked for the E2E comparison, which paints it over (parity fix 18).
 */
function Signed(props: { value: number | undefined; children: JSX.Element }) {
  return (
    <span class={signClass(props.value)} data-pm-differs={signClass(props.value) ? 'price-colors' : undefined}>
      {props.children}
    </span>
  );
}

/**
 * Futures Stats (React: FuturesStatsWidget, #50): what a derivatives market
 * looks like right now for the group's pair. Mark and index price with the
 * basis between them, the funding rate and when it settles, open interest and
 * 24h activity. A spot pair shows its perpetual. Public data through the
 * market.futuresStats command, refreshed every 15 s; times in the terminal zone.
 */
export default function FuturesStats(props: WidgetEnv) {
  const [stats, setStats] = createSignal<Stats | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [now, setNow] = createSignal<number>(nowUs());
  // Answers for an instrument the group has left are dropped.
  let request = 0;

  const load = (i: MarketInstrument) => {
    const id = ++request;
    setLoading(true);
    props.bus
      .query('market.futuresStats', { exchange: i.exchange, market: i.market, symbol: i.symbol })
      .then(
        (s) => {
          if (id !== request) return;
          setStats(s);
          setError(null);
        },
        (e: unknown) => {
          if (id === request) setError(errorText(e));
        },
      )
      .finally(() => {
        if (id === request) setLoading(false);
      });
  };

  createEffect(
    () => props.instrument(),
    (i) => {
      setStats(null);
      setError(null);
      if (!i) return;
      load(i);
      const timer = setInterval(() => load(i), FUTURES_STATS_REFRESH_MS);
      return () => {
        clearInterval(timer);
        request++;
      };
    },
  );

  onSettled(() => {
    const timer = setInterval(() => setNow(nowUs()), 1000);
    return () => clearInterval(timer);
  });

  const tz = () => props.prefs.state.tz;
  const view = createMemo(() => {
    const s = stats();
    const i = props.instrument();
    if (!s || !i) return null;
    return {
      s,
      isSwap: s.kind !== 'future',
      basis: basisPercent(s.mark_price, s.index_price),
      yearly: annualizedFundingPercent(s.funding_rate, s.funding_interval_hours),
      oi: openInterestUnits(s),
      tickerNote: sectionNote(s, 'ticker', i.exchange),
      fundingNote: sectionNote(s, 'funding_rate', i.exchange),
      oiNote: sectionNote(s, 'open_interest', i.exchange),
    };
  });

  return (
    <Show when={props.instrument()} fallback={<div class="p-3 text-sm text-terminal-muted">Choose an exchange and a pair in the group.</div>}>
      {(i) => (
        <div class="flex h-full flex-col gap-2 overflow-auto p-3 text-sm" data-pm-futures-stats="">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2 font-medium">
              <Icon icon={Percent} class="h-4 w-4 shrink-0" />
              <span class="truncate">{stats()?.symbol ?? i().symbol}</span>
              <span class="shrink-0 text-xs text-terminal-muted">
                {stats() ? (stats()!.kind !== 'future' ? 'Perpetual' : 'Dated future') : ''} · {i().exchange}
              </span>
            </div>
            <button
              type="button"
              onClick={() => load(i())}
              disabled={loading()}
              aria-label={loading() ? 'Loading' : 'Refresh now'}
              title="Refresh now"
              class="rounded p-1 text-terminal-muted hover:text-current disabled:cursor-default"
            >
              <Icon icon={RefreshCw} class={`h-3.5 w-3.5 ${loading() ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <Show when={error()}>
            {(e) => (
              <div role="alert" class="rounded border border-red-500/40 p-2 text-red-500">
                {e()}
              </div>
            )}
          </Show>

          <Show when={!error() && !stats()}>
            <div class="grid animate-pulse grid-cols-2 gap-2" aria-label="Loading futures stats">
              <For each={[0, 1, 2, 3]}>{() => <div class="h-16 rounded bg-terminal-muted/20" />}</For>
            </div>
          </Show>

          <Show when={view()}>
            {(v) => (
              <>
                <div class="grid grid-cols-2 gap-2">
                  <Tile
                    label={v().s.mark_price !== undefined ? 'Mark price' : 'Last price'}
                    value={v().tickerNote && v().s.mark_price === undefined ? '—' : price(v().s.mark_price ?? v().s.last_price)}
                    sub={
                      v().s.index_price !== undefined ? (
                        <>
                          Index {price(v().s.index_price)} · basis <Signed value={v().basis}>{formatSignedPercent(v().basis, 3)}</Signed>
                        </>
                      ) : (
                        v().tickerNote
                      )
                    }
                  />

                  <Show
                    when={v().isSwap}
                    fallback={
                      <Tile
                        label="Expiry"
                        value={v().s.expiry_ts_us !== undefined ? formatDay(v().s.expiry_ts_us!, tz()) : '—'}
                        sub={v().s.expiry_ts_us !== undefined ? `in ${formatCountdown(v().s.expiry_ts_us, now())} · no funding` : 'no funding'}
                      />
                    }
                  >
                    <Tile
                      label="Funding rate"
                      value={<Signed value={v().s.funding_rate}>{formatFundingRate(v().s.funding_rate)}</Signed>}
                      sub={
                        v().fundingNote ??
                        (v().s.funding_interval_hours !== undefined
                          ? `every ${v().s.funding_interval_hours}h${v().yearly !== undefined ? ` · ${formatSignedPercent(v().yearly)} a year` : ''}`
                          : 'interval not published')
                      }
                    />
                  </Show>

                  <Show when={v().isSwap}>
                    <Tile
                      label="Next funding"
                      value={formatCountdown(v().s.next_funding_ts_us, now())}
                      sub={
                        v().s.predicted_funding_rate !== undefined ? (
                          <>
                            next rate <Signed value={v().s.predicted_funding_rate}>{formatFundingRate(v().s.predicted_funding_rate)}</Signed>
                          </>
                        ) : v().s.next_funding_ts_us !== undefined ? (
                          `at ${formatHourMinute(v().s.next_funding_ts_us!, tz())}`
                        ) : (
                          v().fundingNote
                        )
                      }
                    />
                  </Show>

                  <Tile
                    label="Open interest"
                    value={
                      v().s.open_interest_value !== undefined
                        ? `${formatCompact(v().s.open_interest_value)} ${v().s.quote ?? ''}`
                        : v().oi
                          ? `${formatCompact(v().oi!.amount)} ${v().oi!.unit}`
                          : '—'
                    }
                    sub={v().oiNote ?? (v().s.open_interest_value !== undefined && v().oi ? `${formatCompact(v().oi!.amount)} ${v().oi!.unit}` : undefined)}
                  />

                  <Tile
                    class={v().isSwap ? 'col-span-2' : ''}
                    label="24h volume"
                    value={v().s.volume_24h_quote !== undefined ? `${formatCompact(v().s.volume_24h_quote)} ${v().s.quote ?? ''}` : '—'}
                    sub={
                      v().s.change_24h_pct !== undefined ? (
                        <>
                          24h change <Signed value={v().s.change_24h_pct}>{formatSignedPercent(v().s.change_24h_pct)}</Signed>
                        </>
                      ) : (
                        v().tickerNote
                      )
                    }
                  />
                </div>

                <div class="mt-auto flex items-center justify-between gap-2 text-xs text-terminal-muted">
                  <span>{v().isSwap ? 'Positive funding: longs pay shorts.' : ''}</span>
                  <span>{formatAge(v().s.ts_us, now())}</span>
                </div>
              </>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}

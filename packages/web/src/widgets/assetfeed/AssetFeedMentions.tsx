import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { Flame, MessageSquareText, RefreshCw } from 'lucide';
import { formatHourMinute, nowUs } from '../../lib/time';
import type { Bus } from '../../sync/bus';
import { Icon } from '../../ui/Icon';
import { number, readConfig } from '../config';
import type { WidgetEnv } from '../env';
import {
  ASSETFEED_WINDOWS,
  AssetFeedError,
  buildChartDataRequest,
  coinFromTradingPair,
  latestIndexPoint,
  moodFromIndex,
  parseChartDataResponse,
  summarizeAttention,
  type AssetFeedKind,
  type AssetFeedPoint,
  type AssetFeedSeries,
  type AssetFeedWindow,
  type Mood,
} from './assetfeed';
import { LEGACY_DAYS_STORAGE, apiKey, readStored, storeApiKey } from './key';

/**
 * Once an hour: each refresh is two paid AssetFeed requests, and a free key
 * has 100 credits a month. The user can refresh by hand.
 */
const REFRESH_MS = 60 * 60 * 1000;

const MOOD_LABEL: Record<Mood, string> = { bullish: 'Bullish', neutral: 'Neutral', bearish: 'Bearish', unknown: 'Not enough posts' };
/** Bullish and bearish take the terminal's price colors (the React widget had fixed green and red). */
const MOOD_CLASS: Record<Mood, string> = { bullish: 'pm-up-text', neutral: 'text-terminal-muted', bearish: 'pm-down-text', unknown: 'text-terminal-muted' };

/** The window of a widget: its config, else the React client's shared choice, else 30 days. */
function readDays(raw: Readonly<Record<string, unknown>> | null | undefined): AssetFeedWindow {
  const legacy = Number(readStored(LEGACY_DAYS_STORAGE));
  const fallback: AssetFeedWindow = (ASSETFEED_WINDOWS as readonly number[]).includes(legacy) ? (legacy as AssetFeedWindow) : 30;
  const { days } = readConfig(raw, { days: fallback as number }, { days: number(1, 365) });
  return (ASSETFEED_WINDOWS as readonly number[]).includes(days) ? (days as AssetFeedWindow) : fallback;
}

/** One get_chart_data call through the server's CORS proxy. */
async function loadSeries(bus: Bus, coin: string, kind: AssetFeedKind, days: AssetFeedWindow, key: string): Promise<AssetFeedSeries> {
  const { url, headers } = buildChartDataRequest({ coin, kind, days, apiKey: key });
  let res: { status: number; body: unknown };
  try {
    res = await bus.proxy({ url, method: 'GET', headers, timeout: 20_000 });
  } catch (error) {
    throw new AssetFeedError('network', error instanceof Error ? error.message : 'The terminal server did not answer.');
  }
  const proxied = res.body as { status?: number; data?: unknown; error?: unknown } | null;
  // Only an answer in the proxy envelope ({ status, data }) comes from AssetFeed;
  // a bare error comes from the terminal server itself (401: the session).
  if (typeof proxied?.status !== 'number') {
    if (res.status === 401) throw new AssetFeedError('terminal_auth', 'The terminal server did not accept your session.');
    if (res.status < 200 || res.status >= 300) {
      const reason = typeof proxied?.error === 'string' ? proxied.error : `status ${res.status}`;
      throw new AssetFeedError('unavailable', `The terminal server could not reach AssetFeed (${reason}).`);
    }
  }
  return parseChartDataResponse(proxied?.status ?? res.status, proxied?.data, kind);
}

function describeError(error: unknown): string {
  if (error instanceof AssetFeedError) {
    switch (error.code) {
      case 'invalid_key':
        return 'AssetFeed does not accept this API key. Check it, or get a new one at assetfeed.com.';
      case 'limit_reached':
        return 'AssetFeed says the usage limit is reached. Try again later.';
      case 'unknown_asset':
        return 'AssetFeed has no mention data for this coin.';
      case 'terminal_auth':
        return 'The terminal server did not accept your session. Sign in to the terminal again, then reload this widget.';
      default:
        return error.message || 'AssetFeed is not reachable right now.';
    }
  }
  return error instanceof Error ? error.message : 'Could not load AssetFeed data.';
}

/** Bars for mentions per day, with a line for the sentiment index on a 0 to 100 scale. */
function MentionsChart(props: { mentions: readonly AssetFeedPoint[]; index: readonly AssetFeedPoint[] }) {
  const width = 300;
  const height = 90;
  const slot = () => width / Math.max(props.mentions.length, 1);
  const max = () => Math.max(1, ...props.mentions.map((p) => p.value ?? 0));
  const line = () => {
    const byDate = new Map(props.index.map((p) => [p.date, p.value] as const));
    return props.mentions
      .map((p, i) => {
        const v = byDate.get(p.date);
        return v === null || v === undefined ? null : `${(i * slot() + slot() / 2).toFixed(1)},${(height - (v / 100) * height).toFixed(1)}`;
      })
      .filter((x): x is string => x !== null)
      .join(' ');
  };
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" class="min-h-16 w-full flex-1" role="img" aria-label="Mentions per day and sentiment index">
      <For each={props.mentions}>
        {(p, i) => {
          const h = () => ((p.value ?? 0) / max()) * height;
          return (
            <rect x={i() * slot() + slot() * 0.15} y={height - h()} width={slot() * 0.7} height={h()} class="fill-current text-blue-600/75">
              <title>{`${p.date}: ${p.value ?? 0} mentions`}</title>
            </rect>
          );
        }}
      </For>
      <Show when={line()}>{(l) => <polyline points={l()} fill="none" stroke-width={1.5} vector-effect="non-scaling-stroke" class="stroke-current text-yellow-500" />}</Show>
    </svg>
  );
}

/** lucide 1.x redrew this icon; marked for the E2E comparison (region lucide-icon). */
function TitleIcon() {
  return (
    <span class="inline-flex" data-pm-differs="lucide-icon">
      <Icon icon={MessageSquareText} class="h-4 w-4" />
    </span>
  );
}

/**
 * AssetFeed mentions (React: AssetFeedMentionsWidget): how often the group's
 * coin is talked about and how bullish the talk is, from the AssetFeed API
 * through the server's proxy with the user's own key. Refreshes once an hour
 * and on demand; the window lives in the widget config.
 */
export default function AssetFeedMentions(props: WidgetEnv) {
  const coin = createMemo(() => coinFromTradingPair(props.group()?.trading_pair ?? undefined));
  const days = createMemo(() => readDays(props.widget().config));
  const [keyDraft, setKeyDraft] = createSignal('');
  const [mentions, setMentions] = createSignal<AssetFeedSeries | null>(null);
  const [index, setIndex] = createSignal<AssetFeedSeries | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [keyIsNotTheProblem, setKeyIsNotTheProblem] = createSignal(false);
  /** The index request failed for a reason other than "no data for this coin". */
  const [indexUnavailable, setIndexUnavailable] = createSignal(false);
  const [updatedUs, setUpdatedUs] = createSignal<number | null>(null);
  /** The cancel flag of the current load cycle: a change of coin, window or key ends it. */
  let cycle = { cancelled: false };

  const refresh = async (signal: { cancelled: boolean }, key: string, c: string, d: AssetFeedWindow) => {
    setLoading(true);
    // Two calls per refresh; the index may legitimately be missing.
    const [m, i] = await Promise.allSettled([loadSeries(props.bus, c, 'mentions', d, key), loadSeries(props.bus, c, 'index', d, key)]);
    if (signal.cancelled) return;
    setLoading(false);
    if (m.status === 'rejected') {
      setMentions(null);
      setIndex(null);
      setIndexUnavailable(false);
      setKeyIsNotTheProblem(m.reason instanceof AssetFeedError && m.reason.code === 'terminal_auth');
      setError(describeError(m.reason));
      return;
    }
    setMentions(m.value);
    setIndex(i.status === 'fulfilled' ? i.value : null);
    setIndexUnavailable(i.status === 'rejected' && !(i.reason instanceof AssetFeedError && i.reason.code === 'unknown_asset'));
    setUpdatedUs(nowUs());
    setError(null);
  };

  createEffect(
    () => ({ key: apiKey(), c: coin(), d: days() }),
    ({ key, c, d }) => {
      const signal = { cancelled: false };
      cycle = signal;
      setMentions(null);
      setIndex(null);
      setIndexUnavailable(false);
      setUpdatedUs(null);
      setError(null);
      setLoading(false);
      if (!key || !c) return;
      void refresh(signal, key, c, d);
      const timer = setInterval(() => void refresh(signal, key, c, d), REFRESH_MS);
      return () => {
        signal.cancelled = true;
        clearInterval(timer);
      };
    },
  );

  const attention = createMemo(() => {
    const m = mentions();
    return m ? summarizeAttention(m.series) : null;
  });
  const latestIndex = createMemo(() => {
    const i = index();
    return i ? latestIndexPoint(i.series) : null;
  });
  const mood = () => moodFromIndex(latestIndex()?.value);

  const refreshNow = () => {
    const c = coin();
    if (!loading() && apiKey() && c) void refresh(cycle, apiKey(), c, days());
  };
  const saveKey = () => {
    const trimmed = keyDraft().trim();
    if (!trimmed) return;
    storeApiKey(trimmed);
    setKeyDraft('');
  };
  const forgetKey = () => storeApiKey('');

  return (
    <Show
      when={apiKey()}
      fallback={
        <div class="flex h-full flex-col gap-3 p-3 text-sm" data-pm-assetfeed="">
          <div class="flex items-center gap-2 font-medium">
            <TitleIcon /> AssetFeed mentions
          </div>
          <p class="text-terminal-muted">
            Shows how often the selected coin is talked about and how bullish the talk is. It needs an AssetFeed API key from{' '}
            <a class="underline" href="https://assetfeed.com/api" target="_blank" rel="noreferrer">
              assetfeed.com/api
            </a>
            .
          </p>
          <form
            class="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveKey();
            }}
          >
            <input
              type="password"
              autocomplete="off"
              value={keyDraft()}
              onInput={(e) => setKeyDraft(e.currentTarget.value)}
              placeholder="AssetFeed API key"
              aria-label="AssetFeed API key"
              class="min-w-0 flex-1 rounded border border-terminal-border bg-transparent px-2 py-1 placeholder:text-[#9ca3af]"
            />
            <button type="submit" class="rounded border border-terminal-border px-3 py-1" disabled={!keyDraft().trim()}>
              Save
            </button>
          </form>
          <p class="rounded border border-yellow-500/40 bg-yellow-500/5 p-2 text-xs">
            AssetFeed is a paid API. A free key comes with 100 credits a month, which covers only a limited number of requests. This widget makes two requests an
            hour while it is open, and two more each time you refresh it by hand. See{' '}
            <a class="underline" href="https://assetfeed.com/pricing" target="_blank" rel="noreferrer">
              AssetFeed pricing
            </a>
            .
          </p>
          <p class="text-xs text-terminal-muted">The key stays in this browser and is sent only to your terminal server, which calls AssetFeed for you.</p>
        </div>
      }
    >
      <div class="flex h-full flex-col gap-2 p-3 text-sm" data-pm-assetfeed="">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 font-medium">
            <TitleIcon /> {coin() ?? 'No coin'} mentions
          </div>
          <div class="flex items-center gap-1">
            <div class="flex gap-1" role="group" aria-label="Days">
              <For each={ASSETFEED_WINDOWS}>
                {(value) => (
                  <button
                    type="button"
                    onClick={() => props.setConfig({ days: value })}
                    aria-pressed={days() === value ? 'true' : 'false'}
                    class={['rounded px-2 py-0.5 text-xs', days() === value ? 'bg-terminal-accent/20' : 'text-terminal-muted']}
                  >
                    {value}d
                  </button>
                )}
              </For>
            </div>
            <button
              type="button"
              onClick={refreshNow}
              disabled={loading() || !coin()}
              aria-label={loading() ? 'Loading' : 'Refresh now'}
              title="Refresh now (two AssetFeed requests)"
              class="rounded p-1 text-terminal-muted hover:text-current disabled:cursor-default"
            >
              <Icon icon={RefreshCw} class={`h-3.5 w-3.5 ${loading() ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <Show when={coin()} fallback={<p class="text-terminal-muted">Choose a pair in the group to see its mentions.</p>}>
          <Show when={error()}>
            {(e) => (
              <div role="alert" class="rounded border border-red-500/40 p-2 text-red-500">
                {e()}
              </div>
            )}
          </Show>

          <Show when={!error() && !mentions()}>
            <div class="animate-pulse space-y-2" aria-label="Loading mentions">
              <div class="h-5 w-1/2 rounded bg-terminal-muted/20" />
              <div class="h-24 w-full rounded bg-terminal-muted/20" />
            </div>
          </Show>

          <Show when={mentions()}>
            {(m) => (
              <>
                <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <div>
                    <Show when={attention()} fallback={<span class="text-terminal-muted">No mention counts yet</span>}>
                      {(a) => (
                        <>
                          <span class="text-lg font-semibold">{a().latest}</span>{' '}
                          <span class="text-terminal-muted">{a().isLatestDay ? 'mentions today' : `mentions on ${a().latestDate} (no count for today yet)`}</span>
                        </>
                      )}
                    </Show>
                  </div>
                  <Show
                    when={!indexUnavailable()}
                    fallback={
                      <div class="text-terminal-muted" title="The sentiment request failed; it is tried again on the next refresh.">
                        Sentiment unavailable
                      </div>
                    }
                  >
                    <div class={MOOD_CLASS[mood()]} data-pm-mood={mood()}>
                      {MOOD_LABEL[mood()]}
                      {latestIndex() ? ` (${Math.round(latestIndex()!.value)}/100)` : ''}
                    </div>
                  </Show>
                  <Show when={attention()?.isSpike && attention()!.ratio !== null}>
                    <div class="flex items-center gap-1 text-orange-500">
                      <Icon icon={Flame} class="h-4 w-4" /> {attention()!.ratio!.toFixed(1)}x the usual
                    </div>
                  </Show>
                </div>
                <MentionsChart mentions={m().series} index={index()?.series ?? []} />
                <div class="mt-auto flex flex-col gap-1.5 text-xs text-terminal-muted">
                  <p>
                    Data:{' '}
                    <a class="underline" href="https://assetfeed.com" target="_blank" rel="noreferrer">
                      AssetFeed
                    </a>
                    . Bars: mentions per day. Line: sentiment index (0 bearish, 100 bullish).
                    {updatedUs() !== null ? ` Updated ${formatHourMinute(updatedUs()!, props.prefs.state.tz)}, refreshes once an hour.` : ''}
                  </p>
                  <button type="button" class="self-start whitespace-nowrap underline" onClick={forgetKey}>
                    Remove key
                  </button>
                </div>
              </>
            )}
          </Show>

          <Show when={error() && !keyIsNotTheProblem()}>
            <button type="button" class="self-start text-xs underline" onClick={forgetKey}>
              Change API key
            </button>
          </Show>
        </Show>
      </div>
    </Show>
  );
}

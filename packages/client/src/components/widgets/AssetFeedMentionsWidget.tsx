import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Flame, MessageSquareText, RefreshCw } from 'lucide-react';
import { useGroupStore } from '../../store/groupStore';
import { moduleFetch } from '../../modules/api';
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
} from './assetfeedMentions';

/**
 * AssetFeed mentions — how often the selected coin is talked about, and how
 * bullish or bearish the talk is, next to the price chart.
 *
 * Data comes from the AssetFeed API (https://assetfeed.com/api). The call goes
 * through the terminal server's `/api/proxy/request`. The API key is the user's
 * own. AssetFeed is a paid API: a free key has 100 credits a month, so the widget
 * refreshes once an hour and on demand. The key is kept in this browser's localStorage
 * and sent only to the terminal server, as the `Authorization: Bearer` header of
 * the proxied request.
 */

const API_KEY_STORAGE = 'profitmaker.assetfeed.apiKey';
const WINDOW_STORAGE = 'profitmaker.assetfeed.days';
/**
 * Once an hour. Each refresh is two paid AssetFeed requests, and a free key has only 100 credits a
 * month, so the widget does not follow AssetFeed's 15-minute update rhythm. The user can refresh by hand.
 */
const REFRESH_MS = 60 * 60 * 1000;

const MOOD_LABEL: Record<Mood, string> = {
  bullish: 'Bullish',
  neutral: 'Neutral',
  bearish: 'Bearish',
  unknown: 'Not enough posts',
};
const MOOD_CLASS: Record<Mood, string> = {
  bullish: 'text-green-500',
  neutral: 'text-terminal-muted',
  bearish: 'text-red-500',
  unknown: 'text-terminal-muted',
};

function readStored(key: string): string {
  try {
    return typeof localStorage === 'undefined' ? '' : localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

/** Returns `false` when the browser blocks storage, so the caller can keep the value in memory. */
function writeStored(key: string, value: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

const apiKeyListeners = new Set<() => void>();
/** The key for this session when storage is blocked; the widget then asks for it again next time. */
let unsavedApiKey: string | null = null;

/** The one key shared by every AssetFeed widget on the dashboard. */
function readApiKey(): string {
  return readStored(API_KEY_STORAGE) || unsavedApiKey || '';
}

function storeApiKey(value: string): void {
  unsavedApiKey = writeStored(API_KEY_STORAGE, value) ? null : value || null;
  apiKeyListeners.forEach((listener) => listener());
}

/** Tells every mounted widget when the key is saved or removed here, or in another tab. */
function subscribeToApiKey(listener: () => void): () => void {
  apiKeyListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== API_KEY_STORAGE) return;
    // Another tab saved, removed or cleared the key: it wins over a key kept here only in memory.
    unsavedApiKey = null;
    listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    apiKeyListeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

async function loadSeries(coin: string, kind: AssetFeedKind, days: AssetFeedWindow, apiKey: string): Promise<AssetFeedSeries> {
  const { url, headers } = buildChartDataRequest({ coin, kind, days, apiKey });

  let response: Response;
  try {
    response = await moduleFetch('/api/proxy/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, method: 'GET', headers, timeout: 20000 }),
    });
  } catch (error) {
    throw new AssetFeedError('network', error instanceof Error ? error.message : 'The terminal server did not answer.');
  }

  const proxied = (await response.json().catch(() => null)) as { status?: number; data?: unknown; error?: unknown } | null;

  // Only an answer in the proxy envelope (`{ status, data }`) comes from AssetFeed. A bare error
  // comes from the terminal server itself, for example 401 when the terminal token is missing.
  if (typeof proxied?.status !== 'number') {
    if (response.status === 401) {
      throw new AssetFeedError('terminal_auth', 'The terminal server did not accept your session.');
    }
    if (!response.ok) {
      const reason = typeof proxied?.error === 'string' ? proxied.error : `status ${response.status}`;
      throw new AssetFeedError('unavailable', `The terminal server could not reach AssetFeed (${reason}).`);
    }
  }
  return parseChartDataResponse(proxied?.status ?? response.status, proxied?.data, kind);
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
const MentionsChart: React.FC<{ mentions: AssetFeedPoint[]; index: AssetFeedPoint[] }> = ({ mentions, index }) => {
  const width = 300;
  const height = 90;
  const count = Math.max(mentions.length, 1);
  const slot = width / count;
  const max = Math.max(1, ...mentions.map((p) => p.value ?? 0));

  const indexByDate = new Map(index.map((p) => [p.date, p.value] as const));
  const line = mentions
    .map((p, i) => {
      const value = indexByDate.get(p.date);
      if (value === null || value === undefined) return null;
      return `${(i * slot + slot / 2).toFixed(1)},${(height - (value / 100) * height).toFixed(1)}`;
    })
    .filter((point): point is string => point !== null)
    .join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="min-h-16 w-full flex-1" role="img" aria-label="Mentions per day and sentiment index">
      {mentions.map((p, i) => {
        const h = ((p.value ?? 0) / max) * height;
        return (
          <rect key={p.date} x={i * slot + slot * 0.15} y={height - h} width={slot * 0.7} height={h} className="fill-current text-blue-600/75">
            <title>{`${p.date}: ${p.value ?? 0} mentions`}</title>
          </rect>
        );
      })}
      {line && <polyline points={line} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="stroke-current text-yellow-500" />}
    </svg>
  );
};

const AssetFeedMentionsWidget: React.FC<{ widgetId: string; selectedGroupId?: string }> = ({ selectedGroupId }) => {
  const { getGroupById, selectedGroupId: globalSelectedGroupId, getTransparentGroup } = useGroupStore();
  const currentGroupId = selectedGroupId || globalSelectedGroupId;
  const group = currentGroupId ? getGroupById(currentGroupId) : getTransparentGroup();
  const coin = coinFromTradingPair(group?.tradingPair || 'BTC/USDT');

  const apiKey = useSyncExternalStore(subscribeToApiKey, readApiKey, () => '');
  const [keyDraft, setKeyDraft] = useState('');
  const [days, setDays] = useState<AssetFeedWindow>(() => {
    const stored = Number(readStored(WINDOW_STORAGE));
    return (ASSETFEED_WINDOWS as readonly number[]).includes(stored) ? (stored as AssetFeedWindow) : 30;
  });
  const [mentions, setMentions] = useState<AssetFeedSeries | null>(null);
  const [index, setIndex] = useState<AssetFeedSeries | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyIsNotTheProblem, setKeyIsNotTheProblem] = useState(false);
  /** The index request failed for a reason other than "no data for this coin" (limit, network, server). */
  const [indexUnavailable, setIndexUnavailable] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  /** The cancel flag of the current load cycle, so a manual refresh stops when the coin or key changes. */
  const signalRef = useRef<{ cancelled: boolean }>({ cancelled: false });

  const refresh = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!apiKey || !coin) return;
      setLoading(true);
      try {
        // Two calls (mentions, index) per refresh; the index may legitimately be missing.
        const [m, i] = await Promise.allSettled([
          loadSeries(coin, 'mentions', days, apiKey),
          loadSeries(coin, 'index', days, apiKey),
        ]);
        if (signal.cancelled) return;

        if (m.status === 'rejected') throw m.reason;
        setMentions(m.value);
        setIndex(i.status === 'fulfilled' ? i.value : null);
        setIndexUnavailable(
          i.status === 'rejected' && !(i.reason instanceof AssetFeedError && i.reason.code === 'unknown_asset'),
        );
        setUpdatedAt(new Date());
        setError(null);
      } catch (e) {
        if (signal.cancelled) return;
        setMentions(null);
        setIndex(null);
        setIndexUnavailable(false);
        setKeyIsNotTheProblem(e instanceof AssetFeedError && e.code === 'terminal_auth');
        setError(describeError(e));
      } finally {
        if (!signal.cancelled) setLoading(false);
      }
    },
    [apiKey, coin, days],
  );

  // Reload when the coin, the window or the key changes, then once an hour.
  useEffect(() => {
    const signal = { cancelled: false };
    signalRef.current = signal;
    setMentions(null);
    setIndex(null);
    setIndexUnavailable(false);
    setUpdatedAt(null);
    setError(null);
    void refresh(signal);
    const timer = apiKey ? setInterval(() => void refresh(signal), REFRESH_MS) : undefined;
    return () => {
      signal.cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [refresh, apiKey]);

  const attention = useMemo(() => (mentions ? summarizeAttention(mentions.series) : null), [mentions]);
  const latestIndex = useMemo(() => (index ? latestIndexPoint(index.series) : null), [index]);
  const mood = moodFromIndex(latestIndex?.value);

  const refreshNow = () => {
    if (!loading) void refresh(signalRef.current);
  };

  const saveKey = () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    storeApiKey(trimmed);
    setKeyDraft('');
  };

  const forgetKey = () => {
    storeApiKey('');
  };

  const chooseDays = (value: AssetFeedWindow) => {
    writeStored(WINDOW_STORAGE, String(value));
    setDays(value);
  };

  if (!apiKey) {
    return (
      <div className="flex h-full flex-col gap-3 p-3 text-sm">
        <div className="flex items-center gap-2 font-medium">
          <MessageSquareText className="h-4 w-4" /> AssetFeed mentions
        </div>
        <p className="text-terminal-muted">
          Shows how often the selected coin is talked about and how bullish the talk is. It needs an AssetFeed API key
          from{' '}
          <a className="underline" href="https://assetfeed.com/api" target="_blank" rel="noreferrer">assetfeed.com/api</a>.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            saveKey();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            value={keyDraft}
            onChange={(event) => setKeyDraft(event.target.value)}
            placeholder="AssetFeed API key"
            aria-label="AssetFeed API key"
            className="min-w-0 flex-1 rounded border border-terminal-border bg-transparent px-2 py-1"
          />
          <button type="submit" className="rounded border border-terminal-border px-3 py-1" disabled={!keyDraft.trim()}>
            Save
          </button>
        </form>
        <p className="rounded border border-yellow-500/40 bg-yellow-500/5 p-2 text-xs">
          AssetFeed is a paid API. A free key comes with 100 credits a month, which covers only a limited number of
          requests. This widget makes two requests an hour while it is open, and two more each time you refresh it by
          hand. See{' '}
          <a className="underline" href="https://assetfeed.com/pricing" target="_blank" rel="noreferrer">AssetFeed pricing</a>.
        </p>
        <p className="text-xs text-terminal-muted">
          The key stays in this browser and is sent only to your terminal server, which calls AssetFeed for you.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-2 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          <MessageSquareText className="h-4 w-4" /> {coin ?? 'No coin'} mentions
        </div>
        <div className="flex items-center gap-1">
          <div className="flex gap-1" role="group" aria-label="Days">
            {ASSETFEED_WINDOWS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => chooseDays(value)}
                aria-pressed={days === value}
                className={`rounded px-2 py-0.5 text-xs ${days === value ? 'bg-terminal-accent/20' : 'text-terminal-muted'}`}
              >
                {value}d
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={refreshNow}
            disabled={loading}
            aria-label={loading ? 'Loading' : 'Refresh now'}
            title="Refresh now (two AssetFeed requests)"
            className="rounded p-1 text-terminal-muted hover:text-current disabled:cursor-default"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded border border-red-500/40 p-2 text-red-500">
          {error}
        </div>
      )}

      {!error && !mentions && (
        <div className="animate-pulse space-y-2" aria-label="Loading mentions">
          <div className="h-5 w-1/2 rounded bg-terminal-muted/20" />
          <div className="h-24 w-full rounded bg-terminal-muted/20" />
        </div>
      )}

      {mentions && (
        <>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <div>
              {attention ? (
                <>
                  <span className="text-lg font-semibold">{attention.latest}</span>{' '}
                  <span className="text-terminal-muted">
                    {attention.isLatestDay ? 'mentions today' : `mentions on ${attention.latestDate} (no count for today yet)`}
                  </span>
                </>
              ) : (
                <span className="text-terminal-muted">No mention counts yet</span>
              )}
            </div>
            {indexUnavailable ? (
              <div className="text-terminal-muted" title="The sentiment request failed; it is tried again on the next refresh.">
                Sentiment unavailable
              </div>
            ) : (
              <div className={MOOD_CLASS[mood]}>
                {MOOD_LABEL[mood]}
                {latestIndex ? ` (${Math.round(latestIndex.value)}/100)` : ''}
              </div>
            )}
            {attention?.isSpike && attention.ratio !== null && (
              <div className="flex items-center gap-1 text-orange-500">
                <Flame className="h-4 w-4" /> {attention.ratio.toFixed(1)}x the usual
              </div>
            )}
          </div>
          <MentionsChart mentions={mentions.series} index={index?.series ?? []} />
          <div className="mt-auto flex flex-col gap-1.5 text-xs text-terminal-muted">
            <p>
              Data:{' '}
              <a className="underline" href="https://assetfeed.com" target="_blank" rel="noreferrer">AssetFeed</a>. Bars: mentions per day.
              Line: sentiment index (0 bearish, 100 bullish).
              {updatedAt && ` Updated ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, refreshes once an hour.`}
            </p>
            <button type="button" className="self-start whitespace-nowrap underline" onClick={forgetKey}>
              Remove key
            </button>
          </div>
        </>
      )}

      {error && !keyIsNotTheProblem && (
        <button type="button" className="self-start text-xs underline" onClick={forgetKey}>
          Change API key
        </button>
      )}
    </div>
  );
};

export default AssetFeedMentionsWidget;

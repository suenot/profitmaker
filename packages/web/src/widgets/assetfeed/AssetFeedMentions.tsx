import { ASSETFEED_DAYS, type AssetFeedDays, type AssetFeedMentions as AssetFeedMentionsData, type AssetFeedPoint } from '@profitmaker/types/contract';
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { Flame, MessageSquareText, RefreshCw } from 'lucide';
import { formatHourMinute } from '../../lib/time';
import { ApiError } from '../../server/http';
import { Icon } from '../../ui/Icon';
import { number, readConfig } from '../config';
import type { WidgetEnv } from '../env';
import { coinFromTradingPair, latestIndexPoint, moodFromIndex, summarizeAttention, type Mood } from './assetfeed';
import { LEGACY_DAYS_STORAGE, assetFeedKeyOf, readStored, type AssetFeedKeyStore, type KeyState } from './key';

/**
 * Once an hour: each refresh is two paid AssetFeed requests, and a free key
 * has 100 credits a month. The server also shares one answer between widgets of
 * the same coin and window. The user can refresh by hand.
 */
const REFRESH_MS = 60 * 60 * 1000;

const asDays = (value: number): AssetFeedDays | undefined => ASSETFEED_DAYS.find((d) => d === value);

const MOOD_LABEL: Record<Mood, string> = { bullish: 'Bullish', neutral: 'Neutral', bearish: 'Bearish', unknown: 'Not enough posts' };
/** Bullish and bearish take the terminal's price colors (the React widget had fixed green and red). */
const MOOD_CLASS: Record<Mood, string> = { bullish: 'pm-up-text', neutral: 'text-terminal-muted', bearish: 'pm-down-text', unknown: 'text-terminal-muted' };

/** The window of a widget: its config, else the React client's shared choice, else 30 days. */
function readDays(raw: Readonly<Record<string, unknown>> | null | undefined): AssetFeedDays {
  const fallback = asDays(Number(readStored(LEGACY_DAYS_STORAGE))) ?? 30;
  const { days } = readConfig(raw, { days: fallback as number }, { days: number(1, 365) });
  return asDays(days) ?? fallback;
}

const SIGNED_OUT = 'The terminal server did not accept your session. Sign in to the terminal again.';
const OLD_SERVER = 'This widget needs terminal server 3.67.0 or newer. Update the server, then reload the page.';

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'INTERNAL');
const reasonOf = (error: unknown, fallback: string) => (error instanceof Error && error.message) || fallback;

function mentionsProblem(error: unknown): string {
  switch (codeOf(error)) {
    case 'UNAUTHORIZED':
      return SIGNED_OUT;
    // A ticker of a form AssetFeed has no coins under.
    case 'BAD_REQUEST':
      return 'AssetFeed has no mention data for this coin.';
    default:
      return reasonOf(error, 'Could not load AssetFeed data. Try again later.');
  }
}

function keyProblem(error: unknown): string {
  switch (codeOf(error)) {
    case 'UNAUTHORIZED':
      return SIGNED_OUT;
    case 'NOT_FOUND':
      return OLD_SERVER;
    case 'BAD_REQUEST':
      return 'This does not look like an AssetFeed API key. Copy the whole key from assetfeed.com/api, without spaces.';
    default:
      return reasonOf(error, 'The terminal server did not take the change. Try again.');
  }
}

function keepingNote(keptIn: KeyState['keptIn']): string {
  switch (keptIn) {
    case 'keychain':
      return "Your key goes into this computer's keychain. The browser does not keep it.";
    case 'database':
      return 'Your terminal server keeps the key encrypted and calls AssetFeed for you. The browser does not keep it.';
    default:
      return 'Your terminal server keeps the key only until it restarts, then asks for it again. The browser does not keep it.';
  }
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

function Problem(props: { text: string }) {
  return (
    <div role="alert" class="rounded border border-red-500/40 p-2 text-red-500">
      {props.text}
    </div>
  );
}

function Loading() {
  return (
    <div class="animate-pulse space-y-2" aria-label="Loading mentions">
      <div class="h-5 w-1/2 rounded bg-terminal-muted/20" />
      <div class="h-24 w-full rounded bg-terminal-muted/20" />
    </div>
  );
}

/** Takes the key, the first one or (with `onCancel`) another in its place. The server gets it; the page forgets it. */
function KeyForm(props: { store: AssetFeedKeyStore; onCancel?: () => void }) {
  const [draft, setDraft] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const replacing = () => props.onCancel !== undefined;
  let input!: HTMLInputElement;
  onSettled(() => {
    if (replacing()) input.focus();
  });

  const save = async () => {
    const key = draft().trim();
    if (!key || busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      await props.store.save(key);
      setDraft('');
    } catch (error) {
      setProblem(keyProblem(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="flex h-full flex-col gap-3 p-3 text-sm" data-pm-assetfeed="">
      <div class="flex items-center gap-2 font-medium">
        <TitleIcon /> {replacing() ? 'Replace the AssetFeed key' : 'AssetFeed mentions'}
      </div>
      <Show
        when={replacing()}
        fallback={
          <p class="text-terminal-muted">
            Shows how often the selected coin is talked about and how bullish the talk is. It needs an AssetFeed API key from{' '}
            <a class="underline" href="https://assetfeed.com/api" target="_blank" rel="noreferrer">
              assetfeed.com/api
            </a>
            .
          </p>
        }
      >
        <p class="text-terminal-muted">Enter the new AssetFeed API key. The current key works until you save.</p>
      </Show>
      <form
        class="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          ref={(el) => {
            input = el;
          }}
          type="password"
          autocomplete="off"
          value={draft()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          placeholder="AssetFeed API key"
          aria-label="AssetFeed API key"
          class="min-w-0 flex-1 rounded border border-terminal-border bg-transparent px-2 py-1 placeholder:text-[#9ca3af]"
        />
        <button type="submit" class="rounded border border-terminal-border px-3 py-1" disabled={!draft().trim() || busy()}>
          Save
        </button>
        <Show when={replacing()}>
          <button type="button" class="rounded px-2 py-1 text-terminal-muted hover:text-current" onClick={() => props.onCancel?.()}>
            Cancel
          </button>
        </Show>
      </form>
      <Show when={problem()}>{(text) => <Problem text={text()} />}</Show>
      <Show when={!replacing()}>
        <p class="rounded border border-yellow-500/40 bg-yellow-500/5 p-2 text-xs">
          AssetFeed is a paid API. A free key comes with 100 credits a month, which covers only a limited number of requests. This widget makes two requests an
          hour while it is open, and two more each time you refresh it by hand. See{' '}
          <a class="underline" href="https://assetfeed.com/pricing" target="_blank" rel="noreferrer">
            AssetFeed pricing
          </a>
          .
        </p>
      </Show>
      {/* The React client says the key stays in the browser: region assetfeed-key of the E2E comparison. */}
      <p class="text-xs text-terminal-muted" data-pm-differs="assetfeed-key">
        {keepingNote(props.store.state().keptIn)}
      </p>
    </div>
  );
}

/** What can be done with the saved key; on screen whatever the data does, since a bad key is one reason it fails. */
function KeyControls(props: { store: AssetFeedKeyStore; onReplace: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const remove = async () => {
    if (busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      await props.store.remove();
    } catch (error) {
      setProblem(keyProblem(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="flex flex-col gap-1.5 text-xs text-terminal-muted">
      <Show when={props.store.state().keptIn === 'memory'}>
        <p>Your terminal server keeps the key only until it restarts.</p>
      </Show>
      <div class="flex gap-3">
        <button type="button" class="whitespace-nowrap underline" onClick={() => props.onReplace()}>
          Replace key
        </button>
        <button type="button" class="whitespace-nowrap underline" disabled={busy()} onClick={() => void remove()}>
          Remove key
        </button>
      </div>
      <Show when={problem()}>{(text) => <Problem text={text()} />}</Show>
    </div>
  );
}

/**
 * AssetFeed mentions (React: AssetFeedMentionsWidget): how often the group's
 * coin is talked about and how bullish the talk is. The terminal server keeps
 * the user's AssetFeed key and asks AssetFeed with it (#276). Refreshes once
 * an hour and on demand; the window lives in the widget config.
 */
export default function AssetFeedMentions(props: WidgetEnv) {
  const store = assetFeedKeyOf(props.bus);
  store.use();
  const coin = createMemo(() => coinFromTradingPair(props.group()?.trading_pair ?? undefined));
  const days = createMemo(() => readDays(props.widget().config));
  /** The saved key as a number: another one means the data is asked again; null while there is none. */
  const key = createMemo(() => (store.state().status === 'set' ? store.state().revision : null));
  const [replacing, setReplacing] = createSignal(false);
  const [data, setData] = createSignal<AssetFeedMentionsData | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** The cancel flag of the current load cycle: a change of coin, window or key ends it. */
  let cycle = { cancelled: false };

  const refresh = async (signal: { cancelled: boolean }, c: string, d: AssetFeedDays, fresh: boolean) => {
    setLoading(true);
    try {
      const answer = await props.bus.query('assetfeed.mentions', { coin: c, days: d, ...(fresh ? { fresh } : {}) });
      if (signal.cancelled) return;
      setData(answer);
      setError(null);
    } catch (e) {
      if (signal.cancelled) return;
      // The session or the key is gone: its new status decides what is shown.
      if (codeOf(e) === 'UNAUTHORIZED' || codeOf(e) === 'CONFLICT') await store.load();
      if (signal.cancelled) return;
      setData(null);
      setError(mentionsProblem(e));
    } finally {
      if (!signal.cancelled) setLoading(false);
    }
  };

  createEffect(
    () => ({ k: key(), c: coin(), d: days() }),
    ({ k, c, d }) => {
      const signal = { cancelled: false };
      cycle = signal;
      setData(null);
      setError(null);
      setLoading(false);
      if (k === null || !c) return;
      void refresh(signal, c, d, false);
      const timer = setInterval(() => void refresh(signal, c, d, false), REFRESH_MS);
      return () => {
        signal.cancelled = true;
        clearInterval(timer);
      };
    },
  );
  // The replacement was saved, or the key is no longer there to replace.
  createEffect(key, () => {
    setReplacing(false);
  });
  // The key may have been set in another browser, or the session renewed in another tab.
  onSettled(() => {
    const back = () => {
      if (document.visibilityState === 'visible' && store.state().status !== 'set') void store.load();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  });

  const attention = createMemo(() => {
    const d = data();
    return d ? summarizeAttention(d.mentions) : null;
  });
  const latestIndex = createMemo(() => latestIndexPoint(data()?.index ?? []));
  const mood = () => moodFromIndex(latestIndex()?.value);

  const refreshNow = () => {
    const c = coin();
    if (!loading() && key() !== null && c) void refresh(cycle, c, days(), true);
  };

  const main = () => (
    <div class="flex h-full flex-col gap-2 p-3 text-sm" data-pm-assetfeed="">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 font-medium">
          <TitleIcon /> {coin() ?? 'No coin'} mentions
        </div>
        <div class="flex items-center gap-1">
          <div class="flex gap-1" role="group" aria-label="Days">
            <For each={ASSETFEED_DAYS}>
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
        <Show when={error()}>{(text) => <Problem text={text()} />}</Show>
        <Show when={!error() && !data()}>
          <Loading />
        </Show>
        <Show when={data()}>
          {(d) => (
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
                  when={d().index !== null}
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
              <MentionsChart mentions={d().mentions} index={d().index ?? []} />
              <p class="text-xs text-terminal-muted">
                Data:{' '}
                <a class="underline" href="https://assetfeed.com" target="_blank" rel="noreferrer">
                  AssetFeed
                </a>
                . Bars: mentions per day. Line: sentiment index (0 bearish, 100 bullish).
                {` Updated ${formatHourMinute(d().ts_us, props.prefs.state.tz)}, refreshes once an hour.`}
              </p>
            </>
          )}
        </Show>
      </Show>
      <KeyControls store={store} onReplace={() => setReplacing(true)} />
    </div>
  );

  const stuck = () => {
    const s = store.state();
    return s.status === 'signed_out' ? SIGNED_OUT : s.status === 'old_server' ? OLD_SERVER : s.message ?? 'The terminal server did not answer. Try again.';
  };

  return (
    <Switch
      fallback={
        <div class="flex h-full flex-col gap-3 p-3 text-sm" data-pm-assetfeed="">
          <div class="flex items-center gap-2 font-medium">
            <TitleIcon /> AssetFeed mentions
          </div>
          <Problem text={stuck()} />
          <Show when={store.state().status === 'error'}>
            <button type="button" class="self-start rounded border border-terminal-border px-3 py-1" onClick={() => store.retry()}>
              Try again
            </button>
          </Show>
        </div>
      }
    >
      <Match when={store.state().status === 'loading'}>
        <div class="flex h-full flex-col gap-3 p-3 text-sm" data-pm-assetfeed="">
          <Loading />
        </div>
      </Match>
      <Match when={store.state().status === 'none'}>
        <KeyForm store={store} />
      </Match>
      <Match when={store.state().status === 'set' && replacing()}>
        <KeyForm store={store} onCancel={() => setReplacing(false)} />
      </Match>
      <Match when={store.state().status === 'set'}>{main()}</Match>
    </Switch>
  );
}

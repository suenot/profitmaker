import { For, Show, createMemo } from 'solid-js';
import { Zap } from 'lucide';
import { SIGNAL_DAYS_MAX, type Candle } from '@profitmaker/types/contract';
import type { WidgetEnv } from '../env';
import { createSignalsFeed } from '../signals/feed';
import { STATE_NAMES, VERDICT_NAMES, formatSession, signalMarks, tickerOf, type SignalMark } from '../signals/model';
import { StateIcon } from '../signals/parts';
import type { Projection } from './engine';
import { MarksLayer } from './MarksLayer';

/** A card shows this many signals; a zoom in splits the mark. */
const CARD_MAX = 40;

/**
 * Days the rules on the pair's US ticker were confirmed or cancelled on, marked
 * at the candle of that day's close: the rules read the close, so nobody could
 * act on them earlier.
 */
export function SignalMarks(props: {
  env: WidgetEnv;
  candles: readonly Candle[];
  viewVersion: number;
  project: () => Projection | null;
  /** Other rows of marks below this one. */
  row: number;
}) {
  const ticker = createMemo(() => {
    const i = props.env.instrument();
    return i ? tickerOf(i.symbol) : null;
  });
  const feed = createSignalsFeed(props.env.bus, () => {
    const t = ticker();
    const runtime = props.env.system.runtime();
    return t && (!runtime || runtime.features.signals === true) ? { symbol: t, days: SIGNAL_DAYS_MAX } : null;
  });
  const marks = createMemo(() => signalMarks(feed.view().list?.signals ?? []));
  const problem = () => {
    switch (feed.view().status) {
      case 'error':
        return { text: 'Signals did not load', retry: true };
      case 'denied':
        return { text: 'Your account has no access to signals', retry: false };
      case 'signed_out':
        return { text: 'Sign in to see signals', retry: false };
      default:
        return null;
    }
  };
  const label = (list: readonly SignalMark[]) => {
    const m = list[0]!;
    return list.length === 1 ? `${m.title}: ${STATE_NAMES[m.state].toLowerCase()} on ${formatSession(m.session)}` : `${list.length} signals, the latest on ${formatSession(m.session)}`;
  };

  return (
    <>
      <MarksLayer
        marks={marks()}
        candles={props.candles}
        viewVersion={props.viewVersion}
        project={props.project}
        title={`Signals for ${ticker() ?? 'the pair'}`}
        icon={Zap}
        row={props.row}
        label={label}
        card={(list) => (
          <>
            <ul>
              <For each={list().slice(0, CARD_MAX)}>
                {(m) => (
                  <li class="px-3 pt-2">
                    <div class="flex items-center gap-1.5 text-xs text-terminal-muted">
                      <StateIcon state={m.state} />
                      {STATE_NAMES[m.state]} on {formatSession(m.session)}
                    </div>
                    <div class="mt-0.5 leading-5 break-words text-terminal-text">{m.title}</div>
                    <Show when={m.detail}>
                      <p class="text-xs leading-4 break-words whitespace-pre-line text-terminal-text/80">{m.detail}</p>
                    </Show>
                    <Show when={m.verdict}>{(v) => <p class="mt-0.5 text-xs leading-4 text-terminal-muted">{VERDICT_NAMES[v()]}</p>}</Show>
                  </li>
                )}
              </For>
            </ul>
            <Show when={list().length > CARD_MAX}>
              <p class="px-3 pt-2 text-xs text-terminal-muted">{list().length - CARD_MAX} more. Zoom in to see them.</p>
            </Show>
          </>
        )}
      />
      <Show when={problem()}>
        {(p) => (
          <div
            class="absolute left-1/2 z-[6] flex -translate-x-1/2 items-center gap-2 rounded-ui border border-terminal-border bg-terminal-widget px-2 py-1 text-xs text-terminal-muted"
            style={{ top: `${8 + props.row * 32}px` }}
            role="status"
          >
            {p().text}
            <Show when={p().retry}>
              <button type="button" class="text-terminal-text underline underline-offset-2" onClick={() => feed.retry()}>
                Try again
              </button>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

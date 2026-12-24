import { For, Show, createMemo, createSignal } from 'solid-js';
import { ChevronDown, Lock, User, WifiOff, Zap } from 'lucide';
import type { Signal } from '@profitmaker/types/contract';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { onRadioKeys } from '../../ui/controls';
import type { WidgetEnv } from '../env';
import { WidgetErrorLine } from '../parts';
import { createSignalsFeed } from './feed';
import { STATE_NAMES, VERDICT_NAMES, formatSession, groupSignals, lastSession, readSignalsConfig, testNumbers, testSummary, tickerOf, type SignalGroup } from './model';
import { StateIcon } from './parts';

/** How far back a rule's history goes, calendar days. */
const DAYS = 180;

/**
 * Signals: daily rules on US stocks and indexes, by where they stand after the
 * last US close. A pair that follows a US ticker shows the rules of that
 * ticker, any other pair the whole list. They come from the control panel
 * through the server (signals.list), as the signed-in user may see them.
 */
export default function Signals(props: WidgetEnv) {
  const pair = () => props.instrument()?.symbol ?? null;
  const ticker = createMemo(() => {
    const p = pair();
    return p ? tickerOf(p) : null;
  });
  /** The ticker shown; null for the whole list. */
  const shown = createMemo(() => (readSignalsConfig(props.widget().config).all ? null : ticker()));
  const none = () => {
    const r = props.system.runtime();
    return r ? r.features.signals !== true : false;
  };
  const feed = createSignalsFeed(props.bus, () => (none() ? null : { symbol: shown() ?? undefined, days: DAYS }));
  const v = feed.view;
  const groups = createMemo(() => groupSignals(v().list?.signals ?? []));
  const quiet = () => groups().quiet.reduce((n, g) => n + g.signals.length, 0);
  const last = () => {
    const list = v().list;
    return list && lastSession(list);
  };
  const [showQuiet, setShowQuiet] = createSignal(false);
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const show = (all: boolean) => props.setConfig({ all });

  const Group = (p: { group: SignalGroup }) => (
    <section data-pm-signal-group={p.group.state ?? 'no_data'}>
      <h3 class="sticky top-0 z-[1] flex items-center gap-1.5 bg-terminal-widget px-3 py-1 text-xs text-terminal-muted">
        <StateIcon state={p.group.state} />
        {p.group.name}
      </h3>
      <ul>
        <For each={p.group.signals} keyed={(s) => s.id}>
          {(s) => <Row signal={s()} withTicker={shown() === null} last={last()} open={open().has(s().id)} onToggle={() => toggle(s().id)} />}
        </For>
      </ul>
    </section>
  );

  return (
    <Show
      when={!none() && v().status !== 'off'}
      fallback={
        <EmptyState
          icon={WifiOff}
          title="Signals are not connected"
          text={
            props.system.runtime()?.mode === 'local'
              ? 'Signals are read with a MarketMaker sign-in, and a local terminal has none.'
              : 'This server has no source of signals. Whoever runs it can connect one with the CONTROL_PANEL_URL setting.'
          }
        />
      }
    >
      <Show when={v().status !== 'signed_out'} fallback={<EmptyState icon={User} title="Not signed in" text="Sign in with your MarketMaker account to view signals" />}>
        <Show when={v().status !== 'denied'} fallback={<EmptyState icon={Lock} title="No access to signals" text="Ask whoever runs this terminal to open them for your account." />}>
          <div class="flex h-full flex-col text-sm" data-pm-signals="">
            <Show
              when={ticker()}
              fallback={
                <Show when={pair()}>
                  <p class="shrink-0 border-b border-terminal-border px-3 py-2 text-xs text-terminal-muted">No rule follows {pair()}. These are for US stocks and indexes.</p>
                </Show>
              }
            >
              {(t) => (
                <div role="radiogroup" aria-label="Signals for" class="flex shrink-0 gap-1 border-b border-terminal-border px-2 py-1.5" onKeyDown={onRadioKeys}>
                  <Tab label={t()} checked={shown() !== null} onPick={() => show(false)} />
                  <Tab label="All" checked={shown() === null} onPick={() => show(true)} />
                </div>
              )}
            </Show>

            <Show when={v().error}>
              {(message) => (
                <div class="shrink-0 space-y-2 p-2">
                  <WidgetErrorLine message={message()} />
                  <button type="button" class="rounded-ui border border-terminal-border px-2 py-1 text-xs text-terminal-text hover:bg-terminal-accent/60" onClick={() => feed.retry()}>
                    Try again
                  </button>
                </div>
              )}
            </Show>

            <Show when={v().status === 'loading'}>
              <div class="animate-pulse space-y-4 p-3" aria-label="Loading signals">
                <For each={[70, 45, 80, 55]}>{(w) => <div class="h-4 rounded bg-terminal-muted/20" style={{ width: `${w}%` }} />}</For>
              </div>
            </Show>

            <Show when={v().list}>
              {(list) => (
                <Show
                  when={list().signals.length > 0}
                  fallback={
                    <EmptyState
                      icon={Zap}
                      title={shown() ? `No signals for ${shown()}` : 'No signals yet'}
                      text={shown() ? 'No rule follows it.' : 'There are no rules to show.'}
                      action={shown() ? { label: 'Show all signals', onClick: () => show(true) } : undefined}
                    />
                  }
                >
                  <div class="min-h-0 flex-1 overflow-y-auto pb-1">
                    <For each={groups().active} keyed={(g) => g.name}>
                      {(g) => <Group group={g()} />}
                    </For>
                    <Show when={groups().active.length === 0}>
                      <p class="px-3 pt-3 pb-1 text-terminal-text">Nothing to act on now.</p>
                    </Show>
                    <Show when={quiet() > 0}>
                      <button
                        type="button"
                        aria-expanded={showQuiet() ? 'true' : 'false'}
                        class="w-full px-3 py-2 text-left text-xs text-terminal-muted outline-none hover:text-terminal-text focus-visible:text-terminal-text focus-visible:underline"
                        onClick={() => setShowQuiet((on) => !on)}
                      >
                        {showQuiet() ? 'Hide rules without a signal' : `Show ${quiet()} ${quiet() === 1 ? 'rule' : 'rules'} without a signal`}
                      </button>
                      <Show when={showQuiet()}>
                        <For each={groups().quiet} keyed={(g) => g.name}>
                          {(g) => <Group group={g()} />}
                        </For>
                      </Show>
                    </Show>
                  </div>
                  <p class="shrink-0 border-t border-terminal-border px-3 py-1.5 text-xs text-terminal-muted">
                    <Show when={last()}>{(day) => <>As of the US close on {formatSession(day())}. </>}</Show>
                    {testSummary(list())}
                  </p>
                </Show>
              )}
            </Show>
          </div>
        </Show>
      </Show>
    </Show>
  );
}

function Tab(props: { label: string; checked: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.checked ? 'true' : 'false'}
      tabindex={props.checked ? 0 : -1}
      class={[
        'shrink-0 rounded-ui px-2 py-1 text-xs whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand/50',
        props.checked ? 'bg-terminal-accent font-medium text-terminal-text' : 'text-terminal-muted hover:text-terminal-text',
      ]}
      onClick={() => props.onPick()}
    >
      {props.label}
    </button>
  );
}

/** One rule: its title, what it says now, since when, and whether it beat chance on history. The numbers of the test and its past confirmations open under it. */
function Row(props: { signal: Signal; withTicker: boolean; last: string | null; open: boolean; onToggle: () => void }) {
  const s = () => props.signal;
  const note = () => (s().state === null ? s().reasons.join('. ') : s().detail);
  const since = () => {
    const from = s().since;
    if (!from || s().state === null) return null;
    return `${s().state === 'invalidated' ? 'On' : 'Since'} ${formatSession(from, props.last)}`;
  };
  const past = () => [...s().events].reverse();
  const numbers = () => testNumbers(s().test);
  return (
    <li class="px-3 py-1.5" data-pm-signal={s().id}>
      <div class="flex items-baseline gap-3">
        <span class="min-w-0 flex-1 leading-5 break-words text-terminal-text">{s().title}</span>
        <Show when={props.withTicker}>
          <span class="shrink-0 text-xs font-medium text-terminal-text">{s().symbol}</span>
        </Show>
      </div>
      <Show when={note()}>
        <p class="mt-0.5 text-xs leading-4 break-words whitespace-pre-line text-terminal-text/80">{note()}</p>
      </Show>
      <div class="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-terminal-muted">
        <Show when={since()}>
          <span>{since()}</span>
        </Show>
        <Show when={s().test}>{(test) => <span data-pm-signal-verdict={test().verdict}>{VERDICT_NAMES[test().verdict]}</span>}</Show>
        <Show when={s().events.length > 0 || numbers()}>
          <button
            type="button"
            aria-expanded={props.open ? 'true' : 'false'}
            aria-label={`History of ${s().title}`}
            class="flex items-center gap-0.5 rounded outline-none hover:text-terminal-text focus-visible:ring-2 focus-visible:ring-brand/50"
            onClick={() => props.onToggle()}
          >
            History
            <Icon icon={ChevronDown} size={12} class={props.open ? 'rotate-180' : ''} />
          </button>
        </Show>
      </div>
      <Show when={props.open && numbers()}>
        <p class="mt-1.5 text-xs leading-4 text-terminal-text/80" data-pm-signal-test="">
          {numbers()}
        </p>
      </Show>
      <Show when={props.open && s().events.length > 0}>
        <ol class="mt-1.5 space-y-1.5 border-l border-terminal-border pl-3 text-xs" data-pm-signal-history="">
          <For each={past()} keyed={(e) => `${e.session} ${e.state}`}>
            {(e) => (
              <li>
                <div class="flex items-center gap-1.5 text-terminal-muted">
                  <StateIcon state={e().state} />
                  <span class="text-terminal-text">{formatSession(e().session, props.last)}</span>
                  {STATE_NAMES[e().state]}
                </div>
                <Show when={e().detail}>
                  <p class="mt-0.5 pl-[19px] leading-4 break-words whitespace-pre-line text-terminal-text/80">{e().detail}</p>
                </Show>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </li>
  );
}

import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { User } from 'lucide';
import type { MarketHandle } from '../data/client';
import type { TradeGap } from '../data/tape';
import { EmptyState } from '../ui/EmptyState';
import type { MarketInstrument } from './env';
import { transportLabel } from './market';
import { gapText } from './trades/gaps';

/** A market widget whose group names no full instrument yet. */
export function NoInstrument() {
  return (
    <div class="flex h-full w-full items-center justify-center text-center text-terminal-muted">
      <div>
        <div class="mb-2 text-lg font-medium">No instrument selected</div>
        <div class="text-sm">Please select a trading instrument in the selector</div>
      </div>
    </div>
  );
}

/** In place of a market widget's body: no instrument yet, or its data is given only after a sign-in (see shownMarket). */
export function NoMarket(props: { instrument: MarketInstrument | null; signIn: string }) {
  return (
    <Show when={props.instrument} fallback={<NoInstrument />}>
      <EmptyState icon={User} title="Not signed in" text={props.signIn} />
    </Show>
  );
}

/** An error from the data source, above the widget's content. */
export function WidgetErrorLine(props: { message: string }) {
  return (
    <div class="shrink-0 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-500 dark:border-red-800 dark:bg-red-950/30" role="alert">
      {props.message}
    </div>
  );
}

/** The place of a tape where prints are missing: the stream was not connected, and the history no longer reaches back to them. */
export function TapeGapLine(props: { gap: TradeGap }) {
  return (
    <div
      class="flex h-full items-center gap-2 px-2 text-[10px] leading-none text-terminal-muted"
      title="The stream was not connected at this time: its trades are missing from the tape."
      data-pm-tape-gap=""
    >
      <span class="flex-1 border-t border-dashed border-terminal-border" />
      <span class="shrink-0">{gapText(props.gap)}</span>
      <span class="flex-1 border-t border-dashed border-terminal-border" />
    </div>
  );
}

// ---- settings drawer parts ---------------------------------------------------

/** A titled block of the settings drawer. */
export function SettingsSection(props: { title: string; hint?: string; children: JSX.Element }) {
  return (
    <section class="space-y-4 border-b border-terminal-border pb-6 last:border-b-0 last:pb-0">
      <div>
        <h3 class="text-sm font-medium text-terminal-text">{props.title}</h3>
        <Show when={props.hint}>
          <p class="text-xs text-terminal-muted">{props.hint}</p>
        </Show>
      </div>
      {props.children}
    </section>
  );
}

const fieldId = (() => {
  let n = 0;
  return () => `pm-field-${++n}`;
})();

/** A labelled native select. A saved value that is not among the options is shown too. */
export function SelectField<T extends string | number>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = fieldId();
  const options = () => (props.options.some((o) => o.value === props.value) ? props.options : [...props.options, { value: props.value, label: String(props.value) }]);
  return (
    <div class="space-y-1">
      <label for={id} class="text-xs text-terminal-text">
        {props.label}
      </label>
      <select
        id={id}
        class="h-9 w-full rounded-md border border-terminal-border bg-terminal-widget px-3 text-sm text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
        onChange={(e) => {
          const picked = options()[e.currentTarget.selectedIndex];
          if (picked) props.onChange(picked.value);
        }}
      >
        <For each={options()}>
          {(o) => (
            <option value={String(o.value)} selected={o.value === props.value}>
              {o.label}
            </option>
          )}
        </For>
      </select>
    </div>
  );
}

/** A switch with a label and an optional hint, the switch on the right. */
export function ToggleField(props: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div class="flex items-center justify-between gap-3">
      <div class="space-y-1">
        <div class="text-xs text-terminal-text">{props.label}</div>
        <Show when={props.hint}>
          <p class="text-xs text-terminal-muted">{props.hint}</p>
        </Show>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.checked ? 'true' : 'false'}
        aria-label={props.label}
        class={['inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors', props.checked ? 'bg-brand' : 'bg-terminal-border']}
        onClick={() => props.onChange(!props.checked)}
      >
        <span class={['pointer-events-none block h-5 w-5 rounded-full bg-terminal-bg shadow-lg transition-transform', props.checked ? 'translate-x-5' : 'translate-x-0']} />
      </button>
    </div>
  );
}

/**
 * A text field whose draft stays local while typing and is saved 300 ms after
 * the last key (and at once on blur), so each keystroke is not a server write.
 */
export function TextField(props: {
  label: string;
  value: string;
  placeholder?: string;
  inputMode?: 'numeric' | 'decimal' | 'text';
  hint?: string;
  onCommit: (value: string) => void;
}) {
  const id = fieldId();
  const [draft, setDraft] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const commit = () => {
    clearTimeout(timer);
    timer = undefined;
    const d = draft();
    if (d !== null && d !== props.value) props.onCommit(d);
    setDraft(null);
  };
  onCleanup(() => {
    if (timer) commit();
  });
  return (
    <div class="space-y-1">
      <label for={id} class="text-xs text-terminal-text">
        {props.label}
      </label>
      <input
        id={id}
        type="text"
        inputmode={props.inputMode ?? 'text'}
        value={draft() ?? props.value}
        placeholder={props.placeholder}
        class="h-9 w-full rounded-md border border-terminal-border bg-terminal-widget px-3 text-sm text-terminal-text outline-none placeholder:text-terminal-muted focus-visible:ring-2 focus-visible:ring-brand/50"
        onInput={(e) => {
          setDraft(e.currentTarget.value);
          clearTimeout(timer);
          timer = setTimeout(commit, 300);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      <Show when={props.hint}>
        <p class="text-xs text-terminal-muted">{props.hint}</p>
      </Show>
    </div>
  );
}

/**
 * A small number field in a widget toolbar: the draft stays local while
 * typing and is saved, clamped by `read`, 300 ms after the last key (and at
 * once on blur or Enter), so each keystroke is not a server write.
 */
export function InlineNumber(props: { label: string; value: number; read: (raw: string) => number; onCommit: (value: number) => void; class?: string; title?: string }) {
  const [draft, setDraft] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const commit = () => {
    clearTimeout(timer);
    timer = undefined;
    const d = draft();
    setDraft(null);
    if (d === null) return;
    const v = props.read(d);
    if (v !== props.value) props.onCommit(v);
  };
  onCleanup(() => {
    if (timer) commit();
  });
  return (
    <label class="flex items-center gap-1 text-terminal-muted" title={props.title}>
      {props.label}
      <input
        value={draft() ?? String(props.value)}
        inputmode="numeric"
        class={props.class ?? 'w-10 rounded border border-terminal-border bg-terminal-accent/30 px-1 py-0.5 text-terminal-text outline-none'}
        onInput={(e) => {
          setDraft(e.currentTarget.value);
          clearTimeout(timer);
          timer = setTimeout(commit, 300);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
    </label>
  );
}

/** Where the data of a market widget comes from: instrument, transport and provider. */
export function DataSourceInfo(props: { instrument: MarketInstrument | null; handle: MarketHandle | null }) {
  return (
    <div class="space-y-1 rounded-md bg-terminal-widget/50 p-2 text-xs text-terminal-muted" data-pm-data-source="">
      <Show when={props.instrument} fallback={<div>No instrument selected</div>}>
        {(i) => (
          <>
            <div>
              <strong class="text-terminal-text">Exchange:</strong> {i().exchange}
            </div>
            <div>
              <strong class="text-terminal-text">Symbol:</strong> {i().symbol}
            </div>
            <div>
              <strong class="text-terminal-text">Market:</strong> {i().market}
            </div>
          </>
        )}
      </Show>
      <Show when={props.handle}>
        {(h) => (
          <>
            <div>
              <strong class="text-terminal-text">Method:</strong> {transportLabel(h())}
            </div>
            <Show when={h().provider()}>
              {(p) => (
                <div>
                  <strong class="text-terminal-text">Provider:</strong> {p()}
                </div>
              )}
            </Show>
            <Show when={h().error()}>{(err) => <div class="text-red-400">{err().message}</div>}</Show>
          </>
        )}
      </Show>
    </div>
  );
}

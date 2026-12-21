import { For, Show } from 'solid-js';
import type { IconNode } from 'lucide';
import { Icon } from './Icon';

const RADIO_STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Arrow keys move the choice inside a radiogroup (the WAI-ARIA radio group pattern). */
export function onRadioKeys(e: KeyboardEvent & { currentTarget: HTMLElement }): void {
  const step = RADIO_STEP[e.key];
  if (!step) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const i = radios.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = radios[(i + step + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

/** A row of mutually exclusive options. */
export function Segmented<T extends string>(props: { label: string; value: T; options: readonly { id: T; label: string; icon?: IconNode }[]; onChange: (id: T) => void }) {
  return (
    <div role="radiogroup" aria-label={props.label} class="flex rounded-ui border border-terminal-border bg-terminal-bg p-0.5" onKeyDown={onRadioKeys}>
      <For each={props.options}>
        {(o) => (
          <button
            type="button"
            role="radio"
            aria-checked={o.id === props.value ? 'true' : 'false'}
            tabindex={o.id === props.value ? 0 : -1}
            class={`flex flex-1 items-center justify-center gap-1.5 rounded-ui px-2 py-1.5 text-xs transition-colors ${o.id === props.value ? 'bg-terminal-accent text-terminal-text shadow-sm' : 'text-terminal-muted hover:text-terminal-text'}`}
            onClick={() => props.onChange(o.id)}
          >
            <Show when={o.icon}>{(icon) => <Icon icon={icon()} size={14} />}</Show>
            {o.label}
          </button>
        )}
      </For>
    </div>
  );
}

export function Switch(props: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked ? 'true' : 'false'}
      aria-label={props.label}
      class={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${props.checked ? 'bg-brand' : 'bg-terminal-muted/40'}`}
      onClick={() => props.onChange(!props.checked)}
    >
      <span class={`absolute left-0 top-0.5 h-4 w-4 rounded-full shadow transition-transform ${props.checked ? 'translate-x-4 bg-brand-ink' : 'translate-x-0.5 bg-white'}`} />
    </button>
  );
}

/** A section of a settings panel. */
export function Section(props: { title: string; hint?: string | undefined; children: import('@solidjs/web').JSX.Element }) {
  return (
    <section class="space-y-2">
      <div>
        <h3 class="text-xs font-medium uppercase tracking-wide text-terminal-muted">{props.title}</h3>
        <Show when={props.hint}>
          <p class="mt-0.5 text-xs text-terminal-muted/80">{props.hint}</p>
        </Show>
      </div>
      {props.children}
    </section>
  );
}

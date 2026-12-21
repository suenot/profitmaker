import { Show } from 'solid-js';
import type { IconNode } from 'lucide';
import { Icon } from './Icon';

/** A whole-widget message: a large icon, a title and a line of text (the React empty states), with the next step where there is one. */
export function EmptyState(props: { icon: IconNode; title: string; text: string; action?: { label: string; onClick: () => void } | undefined }) {
  return (
    <div class="flex h-full flex-col items-center justify-center p-4 text-center">
      <Icon icon={props.icon} size={48} class="mb-4 text-terminal-text/80" />
      <h3 class="mb-2 text-lg font-medium text-terminal-text">{props.title}</h3>
      <p class="text-terminal-muted">{props.text}</p>
      <Show when={props.action}>
        {(action) => (
          <button type="button" class="mt-4 rounded-ui bg-brand px-3 py-1.5 text-sm font-medium text-brand-ink hover:opacity-90" onClick={() => action().onClick()}>
            {action().label}
          </button>
        )}
      </Show>
    </div>
  );
}

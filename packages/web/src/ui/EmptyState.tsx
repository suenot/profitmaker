import type { IconNode } from 'lucide';
import { Icon } from './Icon';

/** A whole-widget message: a large icon, a title and a line of text (the React empty states). */
export function EmptyState(props: { icon: IconNode; title: string; text: string }) {
  return (
    <div class="flex h-full flex-col items-center justify-center p-4 text-center">
      <Icon icon={props.icon} size={48} class="mb-4 text-terminal-text/80" />
      <h3 class="mb-2 text-lg font-medium text-terminal-text">{props.title}</h3>
      <p class="text-terminal-muted">{props.text}</p>
    </div>
  );
}

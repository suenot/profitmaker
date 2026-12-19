import { AlertTriangle, Trash2 } from 'lucide';
import { Icon } from '../ui/Icon';
import type { WidgetInfo } from '../widgets/catalog';

/** The body of a widget whose content is ported in Phase 4 (the frame marks it pending). */
export function PendingBody(props: { info: WidgetInfo }) {
  return (
    <div class="flex h-full items-center justify-center text-xs text-terminal-muted">
      {props.info.title}
    </div>
  );
}

/** A saved widget whose type no build or module provides (React: UnknownWidgetPlaceholder). */
export function UnknownWidget(props: { type: string; onRemove: () => void }) {
  return (
    <div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-terminal-muted">
      <Icon icon={AlertTriangle} size={28} class="text-yellow-500" />
      <div class="text-sm text-terminal-text">
        Widget <span class="font-mono text-terminal-text">'{props.type}'</span> is not installed or its module is disabled
      </div>
      <button
        type="button"
        onClick={() => props.onRemove()}
        class="flex items-center gap-2 rounded-md border border-terminal-border px-3 py-1.5 text-sm text-terminal-text transition-colors duration-200 hover:bg-terminal-accent/60 active:bg-terminal-accent/80"
      >
        <Icon icon={Trash2} size={14} />
        Remove widget
      </button>
    </div>
  );
}

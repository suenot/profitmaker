import { For, Show } from 'solid-js';
import type { Widget } from '@profitmaker/types/contract';
import { freeViewport } from '../lib/viewport';
import type { Bus } from '../sync/bus';
import { collapsePatch, displayTitle } from './frames';

const CHIP_WIDTH = 200;
const ZONE_ITEM_HEIGHT = 40;

/** The strip of collapsed widgets at the bottom of the window; a chip expands its widget. */
export function CollapsedZone(props: { widgets: () => readonly Widget[]; bus: Bus }) {
  // A hidden widget is not on the dashboard, collapsed or not (the work area skips it too).
  const collapsed = () => props.widgets().filter((w) => w.is_visible && w.is_minimized);
  return (
    <Show when={collapsed().length > 0}>
      <div
        class="fixed right-[var(--pm-dock,0px)] bottom-0 left-0 z-[9999] flex items-center justify-center gap-2 border-t border-terminal-border bg-terminal-accent/20 p-2 backdrop-blur-sm"
        data-pm-collapsed-zone=""
        style={{ height: `${ZONE_ITEM_HEIGHT + 16}px` }}
      >
        <For each={collapsed()}>
          {(w) => (
            <button
              type="button"
              data-pm-collapsed-chip={w.id}
              class="flex max-w-[200px] min-w-0 [transform:translate(0,0)] items-center rounded-md border border-terminal-border bg-terminal-widget/80 px-3 py-2 text-terminal-text shadow-sm transition-all duration-200 hover:scale-105 hover:bg-terminal-widget hover:shadow-md"
              style={{ width: `${CHIP_WIDTH}px`, height: `${ZONE_ITEM_HEIGHT - 8}px` }}
              title={`Click to expand: ${displayTitle(w)}`}
              onClick={() => void props.bus.widgets.update(w.id, collapsePatch(w, props.widgets(), freeViewport()))}
            >
              <span class="truncate text-xs font-medium">{displayTitle(w)}</span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

import { Errored, Loading, Show } from 'solid-js';
import { Dialog } from '@kobalte/core/dialog';
import { X } from 'lucide';
import type { Widget } from '@profitmaker/types/contract';
import { Icon } from '../ui/Icon';
import { displayTitle } from '../windows/frames';
import { createWidgetEnv, type WidgetEnvDeps } from './env';
import { widgetModule } from './registry';

/**
 * The right-hand panel with a widget's settings (React: SettingsDrawer and
 * WidgetSettingsManager). Escape, a backdrop click and the close button
 * dismiss it; the light backdrop keeps the widget being set up visible.
 */
export function SettingsDrawer(props: { open: boolean; widget: Widget | undefined; deps: WidgetEnvDeps; onClose: () => void }) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="pm-drawer-overlay fixed inset-0 z-[10001] bg-black/20 backdrop-blur-sm" />
        <Dialog.Content
          data-pm-settings-drawer=""
          class="pm-drawer fixed inset-y-0 right-0 z-[10002] flex h-full w-80 flex-col gap-0 border-l border-terminal-border bg-terminal-bg p-0 text-terminal-text shadow-lg outline-none"
        >
          <div class="flex h-12 shrink-0 items-center border-b border-terminal-border bg-terminal-accent/60 px-4 pr-12">
            <Dialog.Title class="truncate text-sm font-medium text-terminal-text">{`${props.widget ? displayTitle(props.widget) : 'Widget'} Settings`}</Dialog.Title>
          </div>
          <div class="min-h-0 flex-1 overflow-auto p-4" data-pm-pending={props.widget && !widgetModule(props.widget.type)?.Settings ? 'port' : undefined}>
            <Show when={props.widget} keyed>
              {(w) => <SettingsBody widget={w} deps={props.deps} />}
            </Show>
          </div>
          <Dialog.CloseButton class="absolute top-4 right-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50" aria-label="Close">
            <Icon icon={X} size={16} />
          </Dialog.CloseButton>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

function SettingsBody(props: { widget: Widget; deps: WidgetEnvDeps }) {
  const env = createWidgetEnv(() => props.widget, props.deps);
  const Settings = widgetModule(props.widget.type)?.Settings;
  return (
    <Show when={Settings} fallback={<div class="text-terminal-muted">No settings available for this widget</div>}>
      {(S) => {
        const Panel = S();
        return (
          <Errored
            fallback={(err, reset) => (
              <div class="space-y-2 text-sm" role="alert">
                <div class="text-terminal-text">The settings could not load</div>
                <div class="text-xs break-words text-terminal-muted">{err() instanceof Error ? (err() as Error).message : String(err())}</div>
                <button type="button" class="rounded-ui border border-terminal-border px-3 py-1 text-xs text-terminal-text hover:bg-terminal-accent/60" onClick={() => reset()}>
                  Retry
                </button>
              </div>
            )}
          >
            <Loading fallback={<div class="text-xs text-terminal-muted">Loading…</div>}>
              <Panel {...env} />
            </Loading>
          </Errored>
        );
      }}
    </Show>
  );
}

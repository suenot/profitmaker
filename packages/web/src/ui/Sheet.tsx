import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Dialog } from '@kobalte/core/dialog';
import { X } from 'lucide';
import { Icon } from './Icon';

/**
 * A panel that slides in from the right (Kobalte dialog). modal=false keeps
 * the page behind it live, so a setting previews as it changes.
 */
export function Sheet(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: JSX.Element;
  description?: JSX.Element;
  modal?: boolean;
  width?: string;
  testid?: string;
  children: JSX.Element;
  footer?: JSX.Element;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} modal={props.modal ?? true}>
      <Dialog.Portal>
        <Show when={props.modal !== false}>
          <Dialog.Overlay class="fixed inset-0 z-[20000] bg-black/50" />
        </Show>
        <Dialog.Content
          class="fixed inset-y-0 right-0 z-[20001] flex flex-col border-l border-terminal-border bg-terminal-widget text-terminal-text shadow-2xl outline-none"
          style={{ width: props.width ?? '360px', 'max-width': '100vw' }}
          data-testid={props.testid}
          onInteractOutside={(e) => {
            if (props.modal === false) e.preventDefault();
          }}
        >
          <div class="flex items-start justify-between gap-3 border-b border-terminal-border px-5 py-4">
            <div>
              <Dialog.Title class="text-base font-semibold">{props.title}</Dialog.Title>
              <Show when={props.description}>
                <Dialog.Description class="mt-1 text-xs text-terminal-muted">{props.description}</Dialog.Description>
              </Show>
            </div>
            <Dialog.CloseButton class="rounded-ui p-1 text-terminal-muted hover:bg-terminal-accent hover:text-terminal-text" aria-label="Close">
              <Icon icon={X} size={16} />
            </Dialog.CloseButton>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto">{props.children}</div>
          <Show when={props.footer}>
            <div class="border-t border-terminal-border px-5 py-3">{props.footer}</div>
          </Show>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

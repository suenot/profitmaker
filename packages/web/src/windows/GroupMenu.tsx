import { For, Show } from 'solid-js';
import { Portal } from '@solidjs/web';
import { X } from 'lucide';
import type { ExchangeAccount, Group, Widget } from '@profitmaker/types/contract';
import type { Groups } from '../state/groups';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { SandboxMark } from '../ui/SandboxMark';
import { GROUP_COLOR_NAMES } from './frames';
import { accountName, instrumentPatch } from './instruments';

const configured = (g: Group) => Boolean(g.account || g.exchange || g.market || g.trading_pair);
const colorName = (g: Group) => GROUP_COLOR_NAMES[g.color] ?? 'Unknown';

/**
 * The group menu of a widget header: every group with its color and instrument; a click puts the widget in the
 * group, the cross clears a configured group's instrument. A group's account
 * shows by name, not by id.
 */
export function GroupMenu(props: {
  widget: Widget;
  anchor: DOMRect;
  groups: Groups;
  accounts: () => readonly ExchangeAccount[];
  bus: Bus;
  onClose: () => void;
}) {
  const pick = (id: string) => {
    if (props.widget.group_id !== id) void props.bus.widgets.update(props.widget.id, { group_id: id });
    props.onClose();
  };
  return (
    <Portal>
      <div class="fixed inset-0 z-[10004]" onClick={() => props.onClose()} onContextMenu={(e) => e.preventDefault()} />
      <div
        data-pm-group-menu=""
        class="fixed z-[10005] w-[500px] rounded-md border border-terminal-border bg-terminal-widget shadow-lg"
        style={{ left: `${props.anchor.left}px`, top: `${props.anchor.bottom + window.scrollY + 4}px` }}
      >
        <div class="p-3">
          <div class="max-h-72 overflow-y-auto">
            <For each={props.groups.state.groups}>
              {(g) => (
                <div
                  class={['group relative flex w-full cursor-pointer items-start rounded px-3 py-3 text-sm hover:bg-terminal-accent/20', { 'bg-terminal-accent/30': props.widget.group_id === g.id }]}
                  data-pm-group={g.name}
                  onClick={() => pick(g.id)}
                >
                  <div
                    class="mt-0.5 mr-3 h-3 w-3 shrink-0 rounded-full border"
                    style={{ 'background-color': g.color === 'transparent' ? 'transparent' : g.color, 'border-color': g.color === 'transparent' ? 'var(--border)' : g.color }}
                  />
                  <div class="flex-1 text-left">
                    <Show when={configured(g)} fallback={<span class="text-terminal-muted">{colorName(g)}</span>}>
                      <div class="space-y-1">
                        <div class="flex items-center">
                          <div class="mr-2 h-1.5 w-1.5 shrink-0 rounded-full bg-green-400" title="Configured" />
                          <span class="font-medium text-terminal-text">{colorName(g)} - Configured</span>
                        </div>
                        <div class="pl-3.5 text-xs text-terminal-muted">
                          <Show when={g.account}>
                            {(a) => (
                              <span class="mr-2 inline-flex items-center gap-1">
                                {accountName(a(), props.accounts())}
                                <Show when={props.accounts().some((x) => x.id === a() && x.sandbox === true)}>
                                  <SandboxMark />
                                </Show>
                              </span>
                            )}
                          </Show>
                          <Show when={g.exchange}>{(x) => <span class="mr-2">• {x()}</span>}</Show>
                          <Show when={g.market}>{(m) => <span class="mr-2">• {m()}</span>}</Show>
                          <Show when={g.trading_pair}>{(p) => <span>• {p()}</span>}</Show>
                        </div>
                      </div>
                    </Show>
                  </div>
                  <Show when={configured(g)}>
                    <button
                      type="button"
                      class="shrink-0 rounded p-1 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-terminal-accent/30"
                      title="Reset group settings"
                      onClick={(e) => {
                        e.stopPropagation();
                        void props.bus.groups.update(g.id, instrumentPatch(null));
                      }}
                    >
                      <Icon icon={X} size={12} class="text-terminal-muted hover:text-terminal-text" />
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </div>
      </div>
    </Portal>
  );
}

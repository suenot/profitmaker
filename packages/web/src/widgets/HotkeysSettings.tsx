import { For, Show, createEffect, createSignal } from 'solid-js';
import { HOTKEY_ACTIONS, comboFromEvent, hotkeyLabel, reservedUse, type HotkeyAction } from '../lib/hotkeys';
import type { Hotkeys } from '../state/hotkeys';

const actionLabel = (id: HotkeyAction) => HOTKEY_ACTIONS.find((a) => a.id === id)?.label ?? id;

/**
 * Rebinding of the trading hotkeys (#47), shared by every DOM Ladder and
 * Scalper. Click a key, press the new one. Keys are caught on window in the
 * capture phase, before anything else sees them, so Escape or Space can be
 * bound without closing the drawer or pressing a button.
 */
export function HotkeysSettings(props: { hotkeys: Hotkeys }) {
  const [capturing, setCapturing] = createSignal<HotkeyAction | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const bindings = () => props.hotkeys.state.bindings;

  createEffect(
    () => capturing(),
    (action) => {
      if (!action) return;
      const swallow = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopPropagation();
      };
      // Shift alone is a binding too, but it is also how Shift+T starts, so it
      // is decided on release: no other key in between means Shift alone.
      let shiftAlone = false;
      const assign = (combo: string, swallowRelease: boolean) => {
        const taken = reservedUse(combo);
        if (taken) {
          setNotice(`${hotkeyLabel(combo)} ${taken}, so it cannot be a trading key.`);
          return;
        }
        const displaced = props.hotkeys.setBinding(action, combo);
        setNotice(displaced ? `${hotkeyLabel(combo)} moved here from "${actionLabel(displaced)}", which now has no key.` : null);
        setCapturing(null);
        // The release of the captured key must not click the focused button.
        if (swallowRelease) window.addEventListener('keyup', swallow, { capture: true, once: true });
      };
      const onDown = (e: KeyboardEvent) => {
        swallow(e);
        if (e.repeat) return;
        const combo = comboFromEvent(e);
        if (!combo) return; // a lone Ctrl, Alt or Meta: wait for the key itself
        if (combo === 'Shift') {
          shiftAlone = true;
          return;
        }
        shiftAlone = false;
        assign(combo, true);
      };
      const onUp = (e: KeyboardEvent) => {
        swallow(e);
        if (shiftAlone && e.key === 'Shift') assign('Shift', false);
      };
      window.addEventListener('keydown', onDown, true);
      window.addEventListener('keyup', onUp, true);
      return () => {
        window.removeEventListener('keydown', onDown, true);
        window.removeEventListener('keyup', onUp, true);
      };
    },
  );

  return (
    <div class="space-y-2" data-pm-hotkeys="">
      <div class="text-sm font-medium">Hotkeys</div>
      <div class="space-y-1">
        <For each={HOTKEY_ACTIONS}>
          {(a) => {
            const active = () => capturing() === a.id;
            return (
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs">{a.label}</span>
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    class={[
                      'h-7 min-w-[7rem] rounded border px-2 font-mono text-xs',
                      active() ? 'border-terminal-text bg-terminal-text text-terminal-bg' : 'border-terminal-border hover:bg-terminal-accent/60',
                    ]}
                    aria-label={`Key for ${a.label}`}
                    aria-pressed={active() ? 'true' : 'false'}
                    onClick={() => {
                      setNotice(null);
                      setCapturing(active() ? null : a.id);
                    }}
                  >
                    {active() ? 'Press a key…' : hotkeyLabel(bindings()[a.id])}
                  </button>
                  <button
                    type="button"
                    class="h-7 rounded px-2 text-xs text-terminal-muted hover:bg-terminal-accent/60 disabled:opacity-40"
                    aria-label={`Remove key for ${a.label}`}
                    disabled={!bindings()[a.id]}
                    onClick={() => props.hotkeys.setBinding(a.id, null)}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          }}
        </For>
      </div>
      <Show when={notice()}>
        {(n) => (
          <p role="status" class="text-xs text-amber-400">
            {n()}
          </p>
        )}
      </Show>
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs text-terminal-muted">Shared by every Scalper and DOM Ladder, saved in this browser. Keys work while the widget has focus.</p>
        <button
          type="button"
          class="h-7 shrink-0 rounded border border-terminal-border px-2 text-xs hover:bg-terminal-accent/60"
          onClick={() => {
            setCapturing(null);
            setNotice(null);
            props.hotkeys.reset();
          }}
        >
          Reset keys
        </button>
      </div>
    </div>
  );
}

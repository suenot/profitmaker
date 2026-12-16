import React, { useEffect, useState } from 'react';
import { Button } from '../ui/button';
import {
  HOTKEY_ACTIONS,
  comboFromEvent,
  hotkeyLabel,
  isReservedCombo,
  type HotkeyAction,
} from '../../lib/hotkeys';
import { useHotkeysStore } from '../../store/hotkeysStore';

const actionLabel = (id: HotkeyAction) => HOTKEY_ACTIONS.find((a) => a.id === id)?.label ?? id;

/**
 * Rebinding of the trading hotkeys (#47). Click a key, press the new one.
 * Keys are caught on window in the capture phase, before anything else sees
 * them, so Escape or Space can be bound without closing the settings panel or
 * pressing a button.
 */
const HotkeysSettings: React.FC = () => {
  const bindings = useHotkeysStore((s) => s.bindings);
  const setBinding = useHotkeysStore((s) => s.setBinding);
  const reset = useHotkeysStore((s) => s.reset);
  const [capturing, setCapturing] = useState<HotkeyAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const swallow = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    // Shift alone is a binding too, but it is also how Shift+T starts, so it
    // is decided on release: no other key in between means Shift alone.
    let shiftAlone = false;
    const assign = (combo: string, swallowRelease: boolean) => {
      if (isReservedCombo(combo)) {
        setNotice(`${hotkeyLabel(combo)} toggles Scalper panes, so it cannot be a trading key.`);
        return;
      }
      const displaced = setBinding(capturing, combo);
      setNotice(
        displaced
          ? `${hotkeyLabel(combo)} moved here from "${actionLabel(displaced)}", which now has no key.`
          : null,
      );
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
  }, [capturing, setBinding]);

  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">Hotkeys</div>
      <div className="space-y-1">
        {HOTKEY_ACTIONS.map(({ id, label }) => {
          const active = capturing === id;
          return (
            <div key={id} className="flex items-center justify-between gap-2">
              <span className="text-xs">{label}</span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant={active ? 'default' : 'outline'}
                  size="sm"
                  className="h-7 min-w-[7rem] font-mono text-xs"
                  aria-label={`Key for ${label}`}
                  aria-pressed={active}
                  onClick={() => {
                    setNotice(null);
                    setCapturing(active ? null : id);
                  }}
                >
                  {active ? 'Press a key…' : hotkeyLabel(bindings[id])}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  aria-label={`Remove key for ${label}`}
                  disabled={!bindings[id]}
                  onClick={() => setBinding(id, null)}
                >
                  ×
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      {notice && (
        <p role="status" className="text-xs text-amber-400">
          {notice}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-terminal-muted">
          Shared by every Scalper and DOM Ladder, saved in this browser. Keys work while the widget has focus.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setCapturing(null);
            setNotice(null);
            reset();
          }}
        >
          Reset keys
        </Button>
      </div>
    </div>
  );
};

export default HotkeysSettings;

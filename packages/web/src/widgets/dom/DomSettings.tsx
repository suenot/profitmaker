import type { WidgetEnv } from '../env';
import { HotkeysSettings } from '../HotkeysSettings';

/** DOM Ladder settings: the trading hotkeys and how the wheel works. */
export default function DomSettings(props: WidgetEnv) {
  return (
    <div class="space-y-4">
      <HotkeysSettings hotkeys={props.hotkeys} />
      <p class="text-xs text-terminal-muted">
        Wheel pans the ladder, Shift+wheel changes the row height, Ctrl+wheel changes the price step. Click a bid or ask cell for a limit order there, click
        your own size in a My column to cancel those orders.
      </p>
    </div>
  );
}

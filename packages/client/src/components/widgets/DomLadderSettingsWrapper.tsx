import React from 'react';
import HotkeysSettings from './HotkeysSettings';

/** Settings for the DOM Ladder: its hotkeys (#47) and how the wheel works. */
const DomLadderSettingsWrapper: React.FC<{ widgetId: string; selectedGroupId?: string }> = () => (
  <div className="space-y-4">
    <HotkeysSettings />
    <p className="text-terminal-muted text-xs">
      Wheel pans the ladder, Shift+wheel changes the row height, Ctrl+wheel changes the price step.
    </p>
  </div>
);

export default DomLadderSettingsWrapper;

import React, { useRef } from 'react';
import SettingsDrawer from './SettingsDrawer';
import { useSettingsDrawerStore } from '@/store/settingsDrawerStore';
import { useWidgetRegistry } from '@/modules/registry';

const WidgetSettingsManager: React.FC = () => {
  const { isOpen, widgetId, widgetType, widgetTitle, groupId, closeDrawer } = useSettingsDrawerStore();
  const getDefinition = useWidgetRegistry(s => s.getDefinition);

  // closeDrawer clears the target at once, but the sheet keeps rendering through
  // its slide-out animation: show the last target until it is gone (#194).
  const last = useRef({ widgetId, widgetType, widgetTitle, groupId });
  if (widgetId && widgetType) last.current = { widgetId, widgetType, widgetTitle, groupId };

  const renderSettings = () => {
    const { widgetId, widgetType, groupId } = last.current;
    if (!widgetId || !widgetType) return null;

    const definition = getDefinition(widgetType);
    const Settings = definition?.Settings;
    if (!Settings) {
      return <div className="text-terminal-muted">No settings available for this widget</div>;
    }
    return <Settings widgetId={widgetId} groupId={groupId || undefined} />;
  };

  return (
    <SettingsDrawer
      isOpen={isOpen}
      onClose={closeDrawer}
      title={`${last.current.widgetTitle || 'Widget'} Settings`}
    >
      {renderSettings()}
    </SettingsDrawer>
  );
};

export default WidgetSettingsManager; 
import React from 'react';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { INDICATORS } from '../../lib/indicators';
import { useChartIndicatorsStore } from '../../store/chartIndicatorsStore';

/** Indicator toggles for one Chart widget (#48). */
const ChartIndicatorsSettings: React.FC<{ widgetId: string }> = ({ widgetId }) => {
  const settings = useChartIndicatorsStore((s) => s.getWidget(widgetId).settings);
  const setIndicator = useChartIndicatorsStore((s) => s.setIndicator);

  return (
    <div className="space-y-2">
      <Label className="text-sm font-medium">Indicators</Label>
      {INDICATORS.map((spec) => (
        <div key={spec.id} className="flex items-center justify-between gap-3 py-1">
          <Label htmlFor={`chart-indicator-${widgetId}-${spec.id}`} className="flex flex-col gap-0.5 font-normal">
            <span className="text-terminal-text">{spec.label}</span>
            <span className="text-xs text-terminal-muted">{spec.hint}</span>
          </Label>
          <Switch
            id={`chart-indicator-${widgetId}-${spec.id}`}
            checked={settings[spec.id]}
            onCheckedChange={(on) => setIndicator(widgetId, spec.id, on)}
          />
        </div>
      ))}
    </div>
  );
};

export default ChartIndicatorsSettings;

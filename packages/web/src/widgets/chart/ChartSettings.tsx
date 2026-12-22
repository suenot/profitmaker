import { For, Show, createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { useMarketHandle } from '../market';
import { DataSourceInfo, SelectField, SettingsSection, ToggleField } from '../parts';
import { CHART_DEFAULTS, CHART_ENGINES, CHART_TIMEFRAMES, readChartConfig, toggleIndicator } from './config';
import { INDICATORS } from './indicators';

/**
 * Chart settings. The instrument comes from the window's group (its picker
 * is in the header), and the candles subscription follows the widget, so
 * there are no exchange, market and pair fields and no Connect button as in
 * the React drawer.
 */
export default function ChartSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readChartConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'candles', () => cfg().timeframe);
  return (
    <div class="space-y-6 text-terminal-text" data-pm-settings="chart">
      <SettingsSection title="Data" hint="The chart follows the group's instrument">
        <DataSourceInfo instrument={props.instrument()} handle={handle()} />
      </SettingsSection>
      <SettingsSection title="Chart">
        <div class="grid grid-cols-2 gap-3">
          <SelectField
            label="Timeframe"
            value={cfg().timeframe}
            options={CHART_TIMEFRAMES.map((tf) => ({ value: tf, label: tf }))}
            onChange={(v) => props.setConfig({ timeframe: v })}
          />
          <SelectField label="Engine" value={cfg().engine} options={CHART_ENGINES} onChange={(v) => props.setConfig({ engine: v })} />
        </div>
      </SettingsSection>
      <SettingsSection title="Indicators">
        <For each={INDICATORS}>
          {(spec) => (
            <ToggleField
              label={spec.label}
              hint={spec.hint}
              checked={cfg().indicators.includes(spec.id)}
              onChange={(on) => props.setConfig({ indicators: toggleIndicator(cfg().indicators, spec.id, on) })}
            />
          )}
        </For>
      </SettingsSection>
      <Show when={props.system.runtime()?.features.news !== false}>
        <SettingsSection title="Marks">
          <ToggleField
            label="News"
            hint="Headlines about the pair's coin, at the candle they were published in"
            checked={cfg().news}
            onChange={(on) => props.setConfig({ news: on })}
          />
        </SettingsSection>
      </Show>
      <button
        type="button"
        class="h-9 w-full rounded-md border border-terminal-border text-sm text-terminal-text transition-colors hover:bg-terminal-accent/60"
        onClick={() => props.setConfig({ ...CHART_DEFAULTS })}
      >
        Reset to Default
      </button>
    </div>
  );
}

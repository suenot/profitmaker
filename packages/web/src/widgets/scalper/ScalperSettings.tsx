import { For, createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { HotkeysSettings } from '../HotkeysSettings';
import { useMarketHandle } from '../market';
import { DataSourceInfo, SelectField, SettingsSection, TextField, ToggleField } from '../parts';
import { BOTTOM_SECTIONS, CLUSTER_SECONDS, MAX_PRESETS, PANES, SCALPER_DEFAULTS, TICKS_PER_CANDLE, defaultLayout, readScalperConfig, type PaneId } from './config';

/**
 * Scalper settings: the panes, the bars, the aggregation and the trading
 * hotkeys. The toolbar's pane chips and these switches edit the same config.
 */
export default function ScalperSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readScalperConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'orderbook');
  const setPane = (id: PaneId, on: boolean) => {
    const l = cfg().layout;
    props.setConfig({ layout: { ...l, visible: { ...l.visible, [id]: on } } });
  };
  return (
    <div class="space-y-6 text-terminal-text" data-pm-settings="scalper">
      <SettingsSection title="Data" hint="The book and the prints follow the group's instrument">
        <DataSourceInfo instrument={props.instrument()} handle={handle()} />
      </SettingsSection>
      <SettingsSection title="Panes" hint="Every pane draws on one price axis. Drag a pane's chip in the toolbar to move it; drag the line between two panes to resize them.">
        <For each={PANES}>
          {(p, i) => <ToggleField label={`${p.label} (key ${i() + 1})`} hint={p.title} checked={cfg().layout.visible[p.id]} onChange={(on) => setPane(p.id, on)} />}
        </For>
      </SettingsSection>
      <SettingsSection title="Bars">
        <ToggleField label="Toolbar" hint="Step, panes, quantity and the trade buttons" checked={cfg().showHeader} onChange={(v) => props.setConfig({ showHeader: v })} />
        <ToggleField label="Bottom bar" checked={cfg().showBottomBar} onChange={(v) => props.setConfig({ showBottomBar: v })} />
        <For each={BOTTOM_SECTIONS}>
          {(b) => <ToggleField label={b.label} checked={cfg().bottom[b.id]} onChange={(v) => props.setConfig({ bottom: { ...cfg().bottom, [b.id]: v } })} />}
        </For>
      </SettingsSection>
      <SettingsSection title="Aggregation">
        <div class="grid grid-cols-2 gap-3">
          <SelectField
            label="Cluster candle"
            value={cfg().clusterSeconds}
            options={CLUSTER_SECONDS.map((s) => ({ value: s, label: s < 60 ? `${s} s` : `${s / 60} min` }))}
            onChange={(v) => props.setConfig({ clusterSeconds: v })}
          />
          <SelectField
            label="Prints per tick candle"
            value={cfg().ticksPerCandle}
            options={TICKS_PER_CANDLE.map((n) => ({ value: n, label: String(n) }))}
            onChange={(v) => props.setConfig({ ticksPerCandle: v })}
          />
        </div>
        <ToggleField label="Compact volumes" hint="2.2K and 25.1K in the book and the clusters; your own orders keep every digit" checked={cfg().compactSizes} onChange={(v) => props.setConfig({ compactSizes: v })} />
        <TextField
          label="Size presets"
          value={cfg().presets.join(', ')}
          placeholder="e.g. 0.001, 0.01, 0.1"
          hint={`Up to ${MAX_PRESETS} order sizes, one click away in the toolbar`}
          inputMode="decimal"
          onCommit={(raw) => {
            const list = raw.split(/[\s,;]+/).map(Number).filter((v) => Number.isFinite(v) && v > 0);
            props.setConfig({ presets: Array.from(new Set(list)).slice(0, MAX_PRESETS) });
          }}
        />
        <TextField
          label="Tape: hide prints under this size"
          value={cfg().volumeFilter ? String(cfg().volumeFilter) : ''}
          placeholder="0 shows every print"
          inputMode="decimal"
          onCommit={(raw) => {
            const v = Number(raw.trim() || 0);
            props.setConfig({ volumeFilter: Number.isFinite(v) && v >= 0 ? v : 0 });
          }}
        />
      </SettingsSection>
      <button
        type="button"
        class="h-9 w-full rounded-md border border-terminal-border text-sm text-terminal-text transition-colors hover:bg-terminal-accent/60"
        onClick={() =>
          props.setConfig({ layout: defaultLayout(), showHeader: SCALPER_DEFAULTS.showHeader, showBottomBar: SCALPER_DEFAULTS.showBottomBar, bottom: { ...SCALPER_DEFAULTS.bottom } })
        }
      >
        Reset layout
      </button>
      <HotkeysSettings hotkeys={props.hotkeys} />
      <p class="text-xs text-terminal-muted">
        Wheel pans the price axis, Shift+wheel changes the row height, Ctrl+wheel the price step. Click the bid side of the DOM pane for a limit buy on that row,
        the ask side for a limit sell; click your own size in its outer columns to cancel those orders. Keys 1 to 5 show or hide the panes.
      </p>
    </div>
  );
}

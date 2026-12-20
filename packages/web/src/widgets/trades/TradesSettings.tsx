import { createMemo } from 'solid-js';
import { ArrowDown, ArrowUp } from 'lucide';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { useMarketHandle } from '../market';
import { DataSourceInfo, SelectField, SettingsSection, TextField, ToggleField } from '../parts';
import { StyleSection } from '../StyleSection';
import { TRADES_LIMITS, TRADES_VIEW_DEFAULTS, readTradesConfig, type TradesFilters, type TradesSideFilter, type TradesSortBy } from './view';

/**
 * Trades settings. The subscription follows the widget, so there is no
 * Connect button; the server decides between raw and aggregated prints, so
 * there is no aggregation switch (both were React drawer controls).
 */
export default function TradesSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readTradesConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'trades');
  const setFilter = (patch: Partial<TradesFilters>) => props.setConfig({ filters: { ...cfg().filters, ...patch } });
  return (
    <div class="space-y-6 text-terminal-text" data-pm-settings="trades">
      <SettingsSection title="Trades Configuration" hint="What the tape shows">
        <ToggleField label="Show Table Header" checked={cfg().showTableHeader} onChange={(v) => props.setConfig({ showTableHeader: v })} />
        <ToggleField label="Show Statistics" checked={cfg().showStats} onChange={(v) => props.setConfig({ showStats: v })} />
        <ToggleField
          label="Highlight Large Trades"
          hint="Emphasize prints at or above the threshold below"
          checked={cfg().highlightLarge}
          onChange={(v) => props.setConfig({ highlightLarge: v })}
        />
        <TextField
          label="Large Trade Threshold (quote value)"
          value={String(cfg().largeTradeValue)}
          inputMode="decimal"
          hint="price × amount, so the same number means the same money on every instrument"
          onCommit={(v) => {
            const n = Number(v.replace(/[^0-9.]/g, ''));
            props.setConfig({ largeTradeValue: Number.isFinite(n) ? n : 0 });
          }}
        />
        <ToggleField
          label="Sound on Large Trades"
          hint="Short blip; needs the highlight threshold above"
          checked={cfg().soundOnLarge}
          onChange={(v) => props.setConfig({ soundOnLarge: v })}
        />
        <ToggleField
          label="Merge Same Price"
          hint="Collapse consecutive prints at one price and side into a single row"
          checked={cfg().mergeSamePrice}
          onChange={(v) => props.setConfig({ mergeSamePrice: v })}
        />
        <SelectField
          label="Trades Limit"
          value={cfg().tradesLimit}
          options={TRADES_LIMITS.map((n) => ({ value: n, label: `${n} trades` }))}
          onChange={(v) => props.setConfig({ tradesLimit: v })}
        />
      </SettingsSection>
      <SettingsSection title="Data" hint="The tape follows the group's instrument">
        <DataSourceInfo instrument={props.instrument()} handle={handle()} />
      </SettingsSection>
      <SettingsSection title="Filters">
        <SelectField<TradesSideFilter>
          label="Side"
          value={cfg().filters.side}
          options={[
            { value: 'all', label: 'All trades' },
            { value: 'buy', label: 'Buy only' },
            { value: 'sell', label: 'Sell only' },
          ]}
          onChange={(v) => setFilter({ side: v })}
        />
        <div class="grid grid-cols-2 gap-3">
          <TextField label="Min. price" value={cfg().filters.minPrice} placeholder="0" inputMode="decimal" onCommit={(v) => setFilter({ minPrice: v })} />
          <TextField label="Max. price" value={cfg().filters.maxPrice} placeholder="No limit" inputMode="decimal" onCommit={(v) => setFilter({ maxPrice: v })} />
          <TextField label="Min. volume" value={cfg().filters.minAmount} placeholder="0" inputMode="decimal" onCommit={(v) => setFilter({ minAmount: v })} />
          <TextField label="Max. volume" value={cfg().filters.maxAmount} placeholder="No limit" inputMode="decimal" onCommit={(v) => setFilter({ maxAmount: v })} />
        </div>
      </SettingsSection>
      <SettingsSection title="Sorting" hint="Configure how trades are sorted">
        <div class="flex items-end gap-2">
          <div class="flex-1">
            <SelectField<TradesSortBy>
              label="Sort by"
              value={cfg().sortBy}
              options={[
                { value: 'timestamp', label: 'Time' },
                { value: 'price', label: 'Price' },
                { value: 'amount', label: 'Volume' },
              ]}
              onChange={(v) => props.setConfig({ sortBy: v })}
            />
          </div>
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded-md border border-terminal-border text-terminal-text hover:bg-terminal-accent/60"
            aria-label={cfg().sortOrder === 'asc' ? 'Ascending order' : 'Descending order'}
            onClick={() => props.setConfig({ sortOrder: cfg().sortOrder === 'asc' ? 'desc' : 'asc' })}
          >
            <Icon icon={cfg().sortOrder === 'asc' ? ArrowUp : ArrowDown} size={16} />
          </button>
        </div>
      </SettingsSection>
      <SettingsSection title="Display Options" hint="Configure how trades are displayed">
        <ToggleField
          label="Auto-scroll to new trades"
          hint="Keep the newest trade in view when sorted by time"
          checked={cfg().autoScroll}
          onChange={(v) => props.setConfig({ autoScroll: v })}
        />
      </SettingsSection>
      <StyleSection kind="tape" look={cfg().look} onChange={(look) => props.setConfig({ look: look ?? null })} />
      <button
        type="button"
        class="h-9 w-full rounded-md border border-terminal-border text-sm text-terminal-text transition-colors hover:bg-terminal-accent/60"
        onClick={() => props.setConfig({ ...TRADES_VIEW_DEFAULTS })}
      >
        Reset to Default
      </button>
    </div>
  );
}

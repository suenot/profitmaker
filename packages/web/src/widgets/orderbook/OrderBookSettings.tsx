import { createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { useMarketHandle } from '../market';
import { DataSourceInfo, SelectField, SettingsSection, ToggleField } from '../parts';
import { StyleSection } from '../StyleSection';
import { AMOUNT_DECIMALS, DEPTHS, ORDERBOOK_DEFAULTS, PRICE_DECIMALS, readOrderBookConfig } from './book';

/**
 * Order book settings. The subscription follows the widget (it opens with the
 * widget and closes with it, shared with other widgets on the same book), so
 * there is no Connect button as in the React drawer: the data block says
 * where the data comes from.
 */
export default function OrderBookSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readOrderBookConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'orderbook');
  return (
    <div class="space-y-6 text-terminal-text" data-pm-settings="orderbook">
      <SettingsSection title="Data" hint="The book follows the group's instrument">
        <DataSourceInfo instrument={props.instrument()} handle={handle()} />
      </SettingsSection>
      <SettingsSection title="Display Settings" hint="Configure how order book is displayed">
        <div class="grid grid-cols-2 gap-3">
          <SelectField
            label="Depth"
            value={cfg().displayDepth}
            options={DEPTHS.map((d) => ({ value: d, label: `${d} levels` }))}
            onChange={(v) => props.setConfig({ displayDepth: v })}
          />
          <SelectField
            label="Minimum price decimals"
            value={cfg().priceDecimals}
            options={PRICE_DECIMALS.map((d) => ({ value: d, label: String(d) }))}
            onChange={(v) => props.setConfig({ priceDecimals: v })}
          />
          <SelectField
            label="Volume decimals"
            value={cfg().amountDecimals}
            options={AMOUNT_DECIMALS.map((d) => ({ value: d, label: String(d) }))}
            onChange={(v) => props.setConfig({ amountDecimals: v })}
          />
        </div>
        <ToggleField label="Cumulative volume" checked={cfg().showCumulative} onChange={(v) => props.setConfig({ showCumulative: v })} />
      </SettingsSection>
      <StyleSection kind="book" look={cfg().look} onChange={(look) => props.setConfig({ look: look ?? null })} />
      <button
        type="button"
        class="h-9 w-full rounded-md border border-terminal-border text-sm text-terminal-text transition-colors hover:bg-terminal-accent/60"
        onClick={() => {
          const { look: _look, ...rest } = ORDERBOOK_DEFAULTS;
          props.setConfig(rest);
        }}
      >
        Reset to Default
      </button>
    </div>
  );
}

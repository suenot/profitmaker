import { createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { SelectField, SettingsSection, ToggleField } from '../parts';
import { ORDER_TYPES, TIMES_IN_FORCE, readOrderFormConfig } from './config';

/** Place Order settings: what a new order starts with, and a confirmation step. */
export default function OrderFormSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readOrderFormConfig(props.widget().config));
  return (
    <div class="space-y-6">
      <SettingsSection title="Order defaults">
        <SelectField
          label="Order type the form opens on"
          value={cfg().defaultType}
          options={ORDER_TYPES.map((t) => ({ value: t.id, label: t.label }))}
          onChange={(v) => props.setConfig({ defaultType: v })}
        />
        <SelectField
          label="Time in force of limit orders"
          value={cfg().timeInForce}
          options={TIMES_IN_FORCE.map((t) => ({ value: t.id, label: t.hint }))}
          onChange={(v) => props.setConfig({ timeInForce: v })}
        />
        <ToggleField label="Post only" hint="Limit orders rest on the book or are canceled, never take" checked={cfg().postOnly} onChange={(v) => props.setConfig({ postOnly: v })} />
        <ToggleField label="Reduce only" hint="Orders on derivatives markets only reduce an open position" checked={cfg().reduceOnly} onChange={(v) => props.setConfig({ reduceOnly: v })} />
      </SettingsSection>
      <SettingsSection title="Execution">
        <ToggleField label="Confirm before sending" hint="Buy and Sell ask once more before the order goes out" checked={cfg().confirm} onChange={(v) => props.setConfig({ confirm: v })} />
      </SettingsSection>
      <p class="text-xs text-terminal-muted">
        Orders go to the account and instrument of the widget's group. Amounts and prices are put on the exchange's lot and tick grid before sending: the amount
        down, a buy price down and a sell price up. Post only orders rest on the book, so they are always GTC. Stop orders are not offered yet.
      </p>
    </div>
  );
}

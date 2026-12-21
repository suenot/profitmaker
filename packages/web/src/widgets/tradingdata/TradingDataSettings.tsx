import { createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { SelectField, SettingsSection, TextField, ToggleField } from '../parts';
import { readTradingDataConfig } from './config';

/** User Trading Data settings: which accounts, closed orders, how many fills. */
export default function TradingDataSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readTradingDataConfig(props.widget().config));
  const options = createMemo(() => [
    { value: 'all', label: 'All accounts' },
    ...props.portfolio.accounts().map((a) => ({ value: a.id, label: `${a.label || a.exchange} (${a.exchange})` })),
  ]);
  return (
    <div class="space-y-6">
      <SettingsSection title="Data source" hint="Choose which account(s) to display data for">
        <SelectField label="Accounts" value={cfg().accountId} options={options()} onChange={(v) => props.setConfig({ accountId: v })} />
      </SettingsSection>
      <SettingsSection title="Lists">
        <ToggleField
          label="Show closed orders"
          hint="Include closed and canceled orders"
          checked={cfg().showClosedOrders}
          onChange={(v) => props.setConfig({ showClosedOrders: v })}
        />
        <TextField
          label="Trades limit"
          hint="Maximum number of fills to read per account and wallet (10-1000)"
          value={String(cfg().tradesLimit)}
          inputMode="numeric"
          onCommit={(v) => {
            const n = Number.parseInt(v, 10);
            if (Number.isFinite(n)) props.setConfig({ tradesLimit: Math.min(1000, Math.max(10, n)) });
          }}
        />
      </SettingsSection>
      <p class="text-xs text-terminal-muted">
        Orders and fills are read in the spot and the derivatives wallet of each account, positions in the derivatives one. An open order of an account that may
        trade can be canceled from its row.
      </p>
    </div>
  );
}

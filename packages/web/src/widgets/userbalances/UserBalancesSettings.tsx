import { Show, createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { SelectField, SettingsSection, TextField, ToggleField } from '../parts';
import { DISPLAY_TYPES, readUserBalancesConfig } from './config';

/** User Balances settings: which accounts, table or pie, the total, the dust. */
export default function UserBalancesSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readUserBalancesConfig(props.widget().config));
  const options = createMemo(() => [
    { value: 'all', label: 'All accounts' },
    ...props.portfolio.accounts().map((a) => ({ value: a.id, label: `${a.label || a.exchange} (${a.exchange})` })),
  ]);
  return (
    <div class="space-y-6">
      <SettingsSection title="Accounts" hint="Which accounts the widget loads and shows">
        <SelectField label="Accounts" value={cfg().accountId} options={options()} onChange={(v) => props.setConfig({ accountId: v })} />
      </SettingsSection>
      <SettingsSection title="Display">
        <SelectField label="Display type" value={cfg().displayType} options={DISPLAY_TYPES.map((t) => ({ value: t.id, label: t.label }))} onChange={(v) => props.setConfig({ displayType: v })} />
        <ToggleField
          label="Group by account"
          hint="Table view: one section per account with its USD subtotal"
          checked={cfg().groupByAccount}
          onChange={(v) => props.setConfig({ groupByAccount: v })}
        />
        <ToggleField label="Show total" hint="The total USD value at the bottom" checked={cfg().showTotal} onChange={(v) => props.setConfig({ showTotal: v })} />
      </SettingsSection>
      <SettingsSection title="Small balances">
        <ToggleField label="Hide small amounts" hint="Hide balances below the threshold" checked={cfg().hideSmall} onChange={(v) => props.setConfig({ hideSmall: v })} />
        <Show when={cfg().hideSmall}>
          <TextField
            label="Threshold (USD)"
            value={String(cfg().smallUsd)}
            inputMode="decimal"
            onCommit={(v) => {
              const n = Number.parseFloat(v.replace(',', '.'));
              props.setConfig({ smallUsd: Number.isFinite(n) && n >= 0 ? n : 0 });
            }}
          />
        </Show>
      </SettingsSection>
      <p class="text-xs text-terminal-muted">
        Each account is read in its spot, derivatives and funding wallets; a wallet read twice (a unified account) is counted once. The total counts hidden small
        balances too.
      </p>
    </div>
  );
}

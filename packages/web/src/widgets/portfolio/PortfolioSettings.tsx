import { createMemo } from 'solid-js';
import type { WidgetEnv } from '../env';
import { SettingsSection, TextField } from '../parts';
import { readPortfolioConfig } from './config';

/** Balance settings: hide the dust. */
export default function PortfolioSettings(props: WidgetEnv) {
  const cfg = createMemo(() => readPortfolioConfig(props.widget().config));
  return (
    <div class="space-y-6">
      <SettingsSection title="Table" hint="The total and the allocation still count every asset">
        <TextField
          label="Hide assets worth less than (USD)"
          value={cfg().minUsd ? String(cfg().minUsd) : ''}
          placeholder="0: show all"
          inputMode="decimal"
          onCommit={(v) => {
            const n = Number.parseFloat(v.replace(',', '.'));
            props.setConfig({ minUsd: Number.isFinite(n) && n > 0 ? n : 0 });
          }}
        />
      </SettingsSection>
      <p class="text-xs text-terminal-muted">
        Each account is read in its spot, derivatives and funding wallets; a wallet read twice (a unified account) is counted once. Coins are valued at the bid of a
        USD market of their exchange, USD stablecoins 1:1.
      </p>
    </div>
  );
}

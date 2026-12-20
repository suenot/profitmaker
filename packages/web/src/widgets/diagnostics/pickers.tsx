import { For } from 'solid-js';
import { ArrowUpDown, User } from 'lucide';
import { Icon } from '../../ui/Icon';
import { accountLabel } from '../../windows/instruments';
import { Dropdown, MenuItem } from './parts';
import type { AccountChoice } from './sources';

/** The optional account of the Markets and Pairs diagnostics. */
export function AccountDropdown(props: { choice: AccountChoice }) {
  const c = () => props.choice;
  const text = () => {
    const a = c().account();
    return a ? accountLabel(a) : c().accountId() === null ? 'No account (all exchanges)' : 'Select account...';
  };
  return (
    <Dropdown label="Select Account (Optional)" icon={User} text={text()}>
      {(close) => (
        <>
          <MenuItem
            class="text-terminal-muted"
            onClick={() => {
              c().pickAccount(null);
              close();
            }}
          >
            <Icon icon={User} class="text-terminal-text/60" />
            <span>No account (all exchanges)</span>
          </MenuItem>
          <For each={c().accounts()}>
            {(a) => (
              <MenuItem
                onClick={() => {
                  c().pickAccount(a);
                  close();
                }}
              >
                <Icon icon={User} class="text-terminal-text/70" />
                <div>
                  <div class="font-medium">{accountLabel(a)}</div>
                  <div class="text-xs text-terminal-muted">{a.exchange}</div>
                </div>
              </MenuItem>
            )}
          </For>
        </>
      )}
    </Dropdown>
  );
}

/** The exchange: the account's exchanges, or every exchange the server serves. */
export function ExchangeDropdown(props: { choice: AccountChoice; onPick?: (exchange: string) => void }) {
  const c = () => props.choice;
  return (
    <Dropdown label="Select Exchange" icon={ArrowUpDown} text={c().exchange() ?? 'Select exchange...'}>
      {(close) => (
        <For each={c().exchanges()}>
          {(ex) => (
            <MenuItem
              onClick={() => {
                c().pickExchange(ex);
                props.onPick?.(ex);
                close();
              }}
            >
              <Icon icon={ArrowUpDown} class="text-terminal-text/70" />
              <span>{ex}</span>
            </MenuItem>
          )}
        </For>
      )}
    </Dropdown>
  );
}

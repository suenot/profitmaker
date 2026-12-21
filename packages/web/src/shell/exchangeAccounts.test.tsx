import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { ExchangeAccount } from '@profitmaker/types/contract';
import ExchangeAccounts from './ExchangeAccounts';

afterEach(cleanup);
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(initial: ExchangeAccount[] = []) {
  const [accounts, setAccounts] = createSignal<readonly ExchangeAccount[]>(initial);
  const query = vi.fn(async (name: string, input: Record<string, unknown>) => {
    if (name === 'accounts.create') {
      const a: ExchangeAccount = { id: 'keychain:n1', exchange: input.exchange as string, label: (input.label as string) ?? null, read_only: input.read_only === true, access_level: null, shared: false, source: 'keychain' };
      setAccounts((l) => [...l, a]);
      return a;
    }
    if (name === 'accounts.remove') {
      setAccounts((l) => l.filter((a) => a.id !== input.account_id));
      return { account_id: input.account_id };
    }
    throw new Error(name);
  });
  const bus = {
    accounts,
    query,
    reloadAccounts: vi.fn(async () => undefined),
    upsertAccount: (a: ExchangeAccount) => setAccounts((l) => [...l.filter((x) => x.id !== a.id), a]),
    dropAccount: (id: string) => setAccounts((l) => l.filter((x) => x.id !== id)),
  };
  render(() => <ExchangeAccounts open={true} onOpenChange={() => undefined} bus={bus as never} />);
  flush();
  return { query, bus };
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('Exchange accounts', () => {
  it('saves keys to the keychain from the inputs and clears them', async () => {
    const { query, bus } = setup();
    fireEvent.input(input('Account name'), { target: { value: 'Main' } });
    flush();
    input('API key').value = 'k-123';
    input('Secret').value = 's-456';
    fireEvent.submit(document.querySelector('[data-pm-add-account]')!);
    await tick();
    flush();
    expect(query).toHaveBeenCalledWith('accounts.create', { source: 'keychain', exchange: 'binance', label: 'Main', api_key: 'k-123', secret: 's-456', read_only: false });
    expect(input('API key').value).toBe('');
    expect(input('Secret').value).toBe('');
    expect(bus.reloadAccounts).toHaveBeenCalled();
    expect(document.querySelector('[data-pm-exchange-account="keychain:n1"]')!.textContent).toContain('Main');
  });

  it('keeps a saved account in the list when only the refresh fails, and says so apart', async () => {
    const { bus } = setup();
    bus.reloadAccounts.mockRejectedValueOnce(new Error('offline'));
    input('API key').value = 'k-1';
    input('Secret').value = 's-1';
    fireEvent.submit(document.querySelector('[data-pm-add-account]')!);
    await tick();
    await tick();
    flush();
    expect(document.querySelector('[data-pm-exchange-account="keychain:n1"]')).toBeTruthy();
    expect(screen.getByText('The list could not be refreshed: offline')).toBeTruthy();
  });

  it('asks for both keys before sending anything', async () => {
    const { query } = setup();
    input('API key').value = 'k-only';
    fireEvent.submit(document.querySelector('[data-pm-add-account]')!);
    await tick();
    flush();
    expect(query).not.toHaveBeenCalled();
    expect(screen.getByText('An API key and a secret are needed.')).toBeTruthy();
  });

  it('removes a keychain account after a second click; a MarketMaker account has no remove', async () => {
    const { query } = setup([
      { id: 'keychain:a', exchange: 'bybit', label: 'Bybit', read_only: false, access_level: null, shared: false, source: 'keychain' },
      { id: 'c1', exchange: 'okx', label: 'Cloud', read_only: true, access_level: null, shared: false },
    ]);
    expect(screen.queryByLabelText('Remove Cloud')).toBeNull();
    fireEvent.click(screen.getByLabelText('Remove Bybit'));
    flush();
    fireEvent.click(screen.getByText('Remove'));
    await tick();
    flush();
    expect(query).toHaveBeenCalledWith('accounts.remove', { account_id: 'keychain:a' });
    expect(document.querySelector('[data-pm-exchange-account="keychain:a"]')).toBeNull();
  });
});

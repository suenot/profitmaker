import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import type { SystemEnv } from './env';
import { NoAccounts } from './NoAccounts';

afterEach(cleanup);

describe('NoAccounts', () => {
  it('opens the accounts panel where accounts can be managed', () => {
    const [manageable, setManageable] = createSignal(false);
    const open = vi.fn();
    render(() => <NoAccounts system={{ accounts: { manageable, open } } as unknown as SystemEnv} text="Add an exchange account to view balances" />);
    flush();
    expect(screen.getByText('No exchange accounts')).toBeTruthy();
    // A page with an API token has no accounts of its own to add to.
    expect(screen.queryByRole('button')).toBeNull();
    setManageable(true);
    flush();
    fireEvent.click(screen.getByRole('button', { name: 'Add an account' }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { createSessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import { UserChip } from './UserChip';

const NOW = Date.UTC(2026, 11, 22);
const jwt = (sub: string, hours: number) => `h.${btoa(JSON.stringify({ sub, exp: NOW / 1000 + hours * 3600 }))}.s`;
const user = (id: string) => ({ userId: id, email: `${id}@example.com`, username: null, roles: {} });

beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('UserChip', () => {
  it('asks to sign in again once the sign-in is over, with the other identities still in the menu', () => {
    const sessions = createSessions(null);
    sessions.upsert(jwt('b', 48), user('b'));
    sessions.upsert(jwt('a', 1), user('a'));
    const sso = { status: () => 'authenticated', login: vi.fn(), addLogin: vi.fn(), switchTo: vi.fn(), logout: vi.fn() };
    const [ended, setEnded] = createSignal(false);
    render(() => <UserChip sso={sso as unknown as Sso} sessions={sessions} ended={ended} />);
    flush();
    expect(screen.queryByTestId('sign-in-again')).toBeNull();
    fireEvent.click(screen.getByTestId('user-chip'));
    flush();
    expect(screen.queryByText(/click to sign in again/)).toBeNull();

    // The open menu follows the clock.
    vi.setSystemTime(NOW + 2 * 3600_000);
    sessions.tick();
    setEnded(true);
    flush();
    expect(screen.getAllByText(/Ended: click to sign in again/)).toHaveLength(1);
    fireEvent.click(screen.getByText('b@example.com', { selector: '.text-xs' }));
    expect(sso.switchTo).toHaveBeenCalledWith('b');

    fireEvent.click(screen.getByTestId('sign-in-again'));
    expect(sso.addLogin).toHaveBeenCalledTimes(1);
    expect(sso.login).not.toHaveBeenCalled();
  });
});

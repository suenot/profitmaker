import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { createSessions } from '../session/sessions';
import type { EmailSession } from '../session/email';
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

  /** A self-hosted server that signs people in itself. */
  function selfHosted(o: { signUp?: boolean; sso?: string; state?: 'none' | 'ended' } = {}) {
    const [who, setWho] = createSignal<{ id: string; email: string; name: null } | null>(null);
    const [open, setOpen] = createSignal(false);
    const enter = vi.fn(async (email: string, password: string) => {
      if (password === 'wrong') throw new Error('Wrong email or password.');
      setWho({ id: 'u1', email, name: null });
    });
    const session = {
      user: who,
      state: () => (who() ? 'in' : (o.state ?? 'none')),
      lastEmail: () => (o.state === 'ended' ? 'ada@example.com' : ''),
      signIn: enter,
      signUp: vi.fn(enter),
      signOut: vi.fn(async () => void setWho(null)),
    };
    const sso = { status: () => o.sso ?? 'unauthenticated', login: vi.fn() };
    const email = { session: session as unknown as EmailSession, offered: () => true, signUp: () => o.signUp === true, open, setOpen };
    render(() => <UserChip sso={sso as unknown as Sso} sessions={createSessions(null)} email={email} />);
    flush();
    return { session, sso, open };
  }
  const press = (el: Element) => {
    fireEvent.click(el);
    flush();
  };
  const fill = async (email: string, password: string) => {
    (screen.getByLabelText('Email') as HTMLInputElement).value = email;
    (screen.getByLabelText('Password') as HTMLInputElement).value = password;
    fireEvent.submit(document.querySelector('[data-pm-email-sign-in] form')!);
    await new Promise((r) => setTimeout(r, 0));
    flush();
  };

  it('signs in with an email where the server offers it, and out again', async () => {
    const { session, open } = selfHosted();
    press(screen.getByTestId('email-sign-in'));
    await fill('ada@example.com', 'wrong');
    expect(screen.getByText('Wrong email or password.')).toBeTruthy();
    await fill('ada@example.com', 'right');
    expect(open()).toBe(false);
    press(screen.getByTestId('user-chip'));
    expect(screen.getByText('ada@example.com')).toBeTruthy();
    press(screen.getByText('Log out'));
    expect(session.signOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('email-sign-in')).toBeTruthy();
  });

  it('creates an account only where the server lets anyone in', async () => {
    selfHosted();
    press(screen.getByTestId('email-sign-in'));
    expect(screen.queryByText('Create an account')).toBeNull();
    expect(screen.getByText('No account? Ask whoever runs this server.')).toBeTruthy();
    cleanup();

    const { session } = selfHosted({ signUp: true });
    press(screen.getByTestId('email-sign-in'));
    press(screen.getByText('Create an account'));
    await fill('ada@example.com', 'right one');
    expect(session.signUp).toHaveBeenCalledWith('ada@example.com', 'right one');
  });

  it('keeps the MarketMaker sign-in in the same form, unless the auth service is out of reach', () => {
    const { sso } = selfHosted();
    press(screen.getByTestId('email-sign-in'));
    press(screen.getByText('Sign in with MarketMaker'));
    expect(sso.login).toHaveBeenCalledTimes(1);
    cleanup();
    selfHosted({ sso: 'unknown' });
    press(screen.getByTestId('email-sign-in'));
    expect(screen.queryByText('Sign in with MarketMaker')).toBeNull();
  });

  it('asks for the password only once the email session is over', () => {
    selfHosted({ state: 'ended' });
    press(screen.getByTestId('sign-in-again'));
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ada@example.com');
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
    fireEvent.keyDown(document, { key: 'Escape' });
    flush();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });
});

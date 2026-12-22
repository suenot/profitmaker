import { Show, createSignal, onSettled, untrack } from 'solid-js';
import { LogIn, LogOut, TriangleAlert } from 'lucide';
import type { EmailSession } from '../session/email';
import { Icon } from '../ui/Icon';
import { createChange } from './accounts/change';
import { Field, FormError, SubmitButton, field } from './accounts/fields';

/** The sign-in with an email and a password that this server keeps (runtime features email_sign_in, email_sign_up). */
export interface EmailSignIn {
  session: EmailSession;
  /** The server signs people in itself. */
  offered: () => boolean;
  /** Anyone may create an account on it. */
  signUp: () => boolean;
  /** Whether the form is open; the accounts panel opens it too. */
  open: () => boolean;
  setOpen: (open: boolean) => void;
}

/** Closes a menu under the top bar on a click outside of it and on Escape. */
export function closesOutside(root: () => HTMLElement | undefined, open: () => boolean, close: () => void): void {
  onSettled(() => {
    const onDown = (e: MouseEvent) => {
      const el = root();
      if (open() && el && !el.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open()) close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  });
}

/**
 * "Sign in" of a self-hosted server: a button of the top bar with the form
 * under it. The MarketMaker sign-in stands in the same form where the auth
 * service answers this page.
 */
export function EmailSignInButton(props: { email: EmailSignIn; marketMaker?: (() => void) | undefined }) {
  let root: HTMLDivElement | undefined;
  closesOutside(() => root, () => props.email.open(), () => props.email.setOpen(false));
  const ended = () => props.email.session.state() === 'ended';
  return (
    <div class="relative" ref={(el) => (root = el)}>
      <button
        type="button"
        data-testid={ended() ? 'sign-in-again' : 'email-sign-in'}
        class={[
          'flex h-8 items-center gap-1.5 whitespace-nowrap rounded-ui px-3 text-xs text-terminal-text transition-colors',
          ended() ? 'bg-amber-500/15 hover:bg-amber-500/25' : 'bg-terminal-accent/60 hover:bg-terminal-accent',
        ]}
        title={ended() ? 'Your sign-in has ended. Orders and accounts need it.' : 'Sign in to this server'}
        aria-haspopup="dialog"
        aria-expanded={props.email.open() ? 'true' : 'false'}
        onClick={() => props.email.setOpen(!props.email.open())}
      >
        <Icon icon={ended() ? TriangleAlert : LogIn} size={14} class={ended() ? 'text-amber-500' : ''} />
        <span>{ended() ? 'Sign in again' : 'Sign in'}</span>
      </button>
      <Show when={props.email.open()}>
        <EmailForm email={props.email} marketMaker={props.marketMaker} />
      </Show>
    </div>
  );
}

function EmailForm(props: { email: EmailSignIn; marketMaker?: (() => void) | undefined }) {
  const [creating, setCreating] = createSignal(false);
  const change = createChange();
  let emailInput: HTMLInputElement | undefined;
  let passwordInput: HTMLInputElement | undefined;
  onSettled(() => (emailInput?.value ? passwordInput : emailInput)?.focus());

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const { session, setOpen } = props.email;
    // Read once, for the request: the password is never put in a signal or the browser's storage.
    const [email, password] = [emailInput?.value ?? '', passwordInput?.value ?? ''];
    if (!email.trim() || !password) return change.fail('Enter an email and a password.');
    const enter = creating() ? session.signUp : session.signIn;
    void change.run(async () => {
      await enter(email, password);
      if (passwordInput) passwordInput.value = '';
      setOpen(false);
    });
  };

  return (
    <div role="dialog" aria-label={creating() ? 'Create an account' : 'Sign in'} class="absolute right-0 top-10 z-[11000] w-72 space-y-3 rounded-ui border border-terminal-border bg-terminal-widget p-3 text-sm shadow-lg" data-pm-email-sign-in="">
      <form class="space-y-2" onSubmit={submit} onInput={change.clear}>
        <p class="text-xs text-terminal-muted">{creating() ? 'The account exists only on this server.' : 'Use your account on this server.'}</p>
        <Field label="Email">
          <input ref={(el) => (emailInput = el)} class={field} type="email" name="email" autocomplete="username" required value={untrack(() => props.email.session.lastEmail())} />
        </Field>
        <Field label="Password">
          <input ref={(el) => (passwordInput = el)} class={field} type="password" name="password" autocomplete={creating() ? 'new-password' : 'current-password'} required minlength={creating() ? 6 : undefined} />
        </Field>
        <Show when={creating()}>
          <p class="text-xs text-terminal-muted">At least 6 characters. This server cannot email you a new one if you lose it.</p>
        </Show>
        <FormError text={change.error()} />
        <SubmitButton busy={change.busy()}>{creating() ? 'Create account' : 'Sign in'}</SubmitButton>
      </form>
      <Show when={props.email.signUp()} fallback={<p class="text-xs text-terminal-muted">No account? Ask whoever runs this server.</p>}>
        <button
          type="button"
          class="text-xs text-terminal-text underline underline-offset-2 hover:text-brand-text"
          onClick={() => {
            change.clear();
            setCreating((c) => !c);
          }}
        >
          {creating() ? 'I have an account' : 'Create an account'}
        </button>
      </Show>
      <Show when={props.marketMaker}>
        {(signIn) => (
          <div class="border-t border-terminal-border pt-3">
            <button type="button" class="flex w-full items-center justify-center gap-2 rounded-ui border border-terminal-border px-3 py-1.5 text-sm text-terminal-text hover:bg-terminal-accent/40" onClick={() => signIn()()}>
              Sign in with MarketMaker
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}

/** Who is signed in with an email, and the way out. */
export function EmailChip(props: { session: EmailSession }) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  closesOutside(() => root, open, () => setOpen(false));
  const email = () => props.session.user()?.email ?? '';
  return (
    <div class="relative" ref={(el) => (root = el)}>
      <button
        type="button"
        data-testid="user-chip"
        class="rounded-full p-0.5 transition-colors hover:bg-terminal-accent/50"
        title={`Signed in as ${email()}`}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="flex h-7 w-7 items-center justify-center rounded-full bg-terminal-accent text-[10px] text-terminal-text">{email().slice(0, 2).toUpperCase()}</span>
      </button>
      <Show when={open()}>
        <div class="absolute right-0 top-10 z-[11000] w-64 rounded-ui border border-terminal-border bg-terminal-widget p-1 shadow-lg" role="menu">
          <div class="px-2 py-1.5">
            <div class="truncate text-xs text-terminal-text">{email()}</div>
            <div class="text-[10px] text-terminal-muted">Account on this server</div>
          </div>
          <div class="my-1 border-t border-terminal-border" />
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-terminal-muted hover:bg-terminal-accent/30 hover:text-terminal-negative"
            onClick={() => {
              setOpen(false);
              void props.session.signOut();
            }}
          >
            <Icon icon={LogOut} size={14} /> Log out
          </button>
        </div>
      </Show>
    </div>
  );
}

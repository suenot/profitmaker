import { For, Match, Show, Switch, createSignal, onSettled } from 'solid-js';
import { Check, LogIn, LogOut, Plus, TriangleAlert } from 'lucide';
import type { Sessions, SsoUser } from '../session/sessions';
import type { Sso } from '../session/sso';
import { Icon } from '../ui/Icon';
import { EmailChip, EmailSignInButton, type EmailSignIn } from './EmailSignIn';

const initialsOf = (u: SsoUser) => (u.email || u.username || '?').slice(0, 2).toUpperCase();

function Avatar(props: { user: SsoUser; size?: number }) {
  return (
    <span
      class="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-terminal-accent text-[10px] text-terminal-text"
      style={{ width: `${props.size ?? 28}px`, height: `${props.size ?? 28}px` }}
    >
      <Show when={props.user.avatarUrl} fallback={initialsOf(props.user)}>
        {(src) => <img src={src()} alt={props.user.email} class="h-full w-full object-cover" />}
      </Show>
    </span>
  );
}

/**
 * The one sign-in control of the navbar: "Login with MarketMaker" when no
 * identity is signed in, else the active identity's avatar with a menu of
 * every identity (switch, sign in again when it has ended), add login and log
 * out. "Sign in again" stands next to it once the active sign-in is over.
 * Hidden while the auth service was not reached and nothing is saved, and on
 * a server without SSO (local mode: the page uses the server's own token).
 * Exchange accounts have their own button next to it (ExchangeAccounts).
 *
 * A self-hosted server also signs people in itself (EmailSignIn): then one
 * "Sign in" opens a form with both ways, and an email account has its own chip.
 */
export function UserChip(props: ChipProps & { email?: EmailSignIn }) {
  const unreached = () => props.sso.status() === 'unknown' && props.sessions.state().sessions.length === 0;
  const enabled = () => props.enabled?.() ?? true;
  return (
    <Switch>
      <Match when={!props.sessions.user() && props.email?.session.user() ? props.email : undefined}>{(email) => <EmailChip session={email().session} />}</Match>
      <Match when={!props.sessions.active() && props.email?.offered() ? props.email : undefined}>
        {(email) => <EmailSignInButton email={email()} marketMaker={enabled() && !unreached() ? () => props.sso.login() : undefined} />}
      </Match>
      <Match when={enabled() && !unreached()}>
        <SsoChip {...props} />
      </Match>
    </Switch>
  );
}

interface ChipProps {
  sso: Sso;
  sessions: Sessions;
  enabled?: () => boolean;
  ended?: () => boolean;
}

function SsoChip(props: ChipProps) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  onSettled(() => {
    const onDown = (e: MouseEvent) => {
      if (open() && root && !root.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  });
  const all = () => props.sessions.state().sessions;
  const activeId = () => props.sessions.active()?.id ?? null;
  return (
    <Show
      when={props.sessions.active()}
      fallback={
        <button
          type="button"
          data-testid="login-button"
          class="flex h-8 items-center space-x-1.5 whitespace-nowrap rounded-ui max-md:h-11 bg-terminal-accent/60 px-3 text-xs text-terminal-text transition-colors hover:bg-terminal-accent"
          title="Sign in with your MarketMaker account"
          onClick={() => props.sso.login()}
        >
          <Icon icon={LogIn} size={14} />
          <span class="max-md:hidden">Login with MarketMaker</span>
          <span class="md:hidden">Sign in</span>
        </button>
      }
    >
      {(session) => {
        // An expired active session keeps the chip, so the other identities stay one click away.
        const user = () => session().user;
        return (
        <div class="relative flex items-center gap-1.5" ref={(el) => (root = el)}>
          <Show when={props.ended?.()}>
            <button
              type="button"
              data-testid="sign-in-again"
              class="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-ui bg-amber-500/15 px-3 text-xs text-terminal-text transition-colors hover:bg-amber-500/25"
              title="Your sign-in has ended. Orders and accounts need it."
              onClick={() => props.sso.addLogin()}
            >
              <Icon icon={TriangleAlert} size={14} class="text-amber-500" />
              <span>Sign in again</span>
            </button>
          </Show>
          <button
            type="button"
            data-testid="user-chip"
            class="relative rounded-full p-0.5 transition-colors hover:bg-terminal-accent/50"
            title={`${user().username || user().email} — switch identity`}
            onClick={() => setOpen((v) => !v)}
          >
            <Avatar user={user()} />
            <Show when={all().length > 1}>
              <span class="absolute -bottom-0.5 -right-0.5 h-[14px] min-w-[14px] rounded-full border border-terminal-widget bg-terminal-accent px-0.5 text-center text-[9px] leading-[14px] text-terminal-text">{all().length}</span>
            </Show>
          </button>
          <Show when={open()}>
            <div class="absolute right-0 top-10 z-[11000] w-64 rounded-ui border border-terminal-border bg-terminal-widget p-1 shadow-lg" role="menu">
              <div class="px-2 py-1 text-[10px] uppercase tracking-wide text-terminal-muted">Accounts</div>
              <div class="max-h-72 overflow-auto">
                <For each={all()}>
                  {(s) => {
                    const stale = () => props.sessions.stale(s);
                    const active = () => s.id === activeId();
                    return (
                      <button
                        type="button"
                        class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-terminal-accent/30"
                        title={stale() ? 'Sign-in has ended: sign in again' : active() ? 'Active identity' : 'Switch to this identity'}
                        onClick={() => {
                          setOpen(false);
                          if (stale()) props.sso.addLogin();
                          else if (!active()) props.sso.switchTo(s.id);
                        }}
                      >
                        <Avatar user={s.user} />
                        <span class="min-w-0 flex-1">
                          <span class="block truncate text-xs">{s.user.username || s.user.email}</span>
                          <span class="block truncate text-[10px] text-terminal-muted">
                            <Show when={stale()} fallback={s.user.email}>
                              <span class="inline-flex items-center gap-1 text-terminal-negative">
                                <Icon icon={TriangleAlert} size={10} /> Ended: click to sign in again
                              </span>
                            </Show>
                          </span>
                        </span>
                        <Show when={active()}>
                          <Icon icon={Check} size={14} class="shrink-0 text-terminal-positive" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
              <div class="my-1 border-t border-terminal-border" />
              <button type="button" class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-terminal-text hover:bg-terminal-accent/30" onClick={() => { setOpen(false); props.sso.addLogin(); }}>
                <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-terminal-border">
                  <Icon icon={Plus} size={14} class="text-terminal-muted" />
                </span>
                Add login
              </button>
              <button type="button" class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-terminal-muted hover:bg-terminal-accent/30 hover:text-terminal-negative" onClick={() => { setOpen(false); void props.sso.logout(); }}>
                <span class="flex h-7 w-7 shrink-0 items-center justify-center">
                  <Icon icon={LogOut} size={14} />
                </span>
                <span class="truncate">Log out {user().username || user().email}</span>
              </button>
            </div>
          </Show>
        </div>
        );
      }}
    </Show>
  );
}

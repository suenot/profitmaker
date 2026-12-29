import { For, Show, createEffect, createSignal, onSettled } from 'solid-js';
import { Bell, Bot, KeyRound, Plus, SlidersHorizontal, X } from 'lucide';
import type { Sessions } from '../session/sessions';
import type { Sso } from '../session/sso';
import type { Notifications } from '../state/notifications';
import type { Workspace } from '../state/workspace';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { AnimatedLogo } from './AnimatedLogo';
import { COLOR_MODES } from './colorModes';
import type { AppearanceState } from './appearanceState';
import type { EmailSignIn } from './EmailSignIn';
import { UserChip } from './UserChip';

/**
 * Top bar: the logo, dashboard tabs (switch, rename on double click, close,
 * add), notifications, the appearance menu and the sign-in control. The URL
 * hash follows the active dashboard (#dashboard/<id>) both ways.
 */
export function TabNavigation(props: {
  workspace: Workspace;
  bus: Bus;
  notifications: Notifications;
  appearance: AppearanceState;
  sso: Sso;
  sessions: Sessions;
  /** The sign-in with an email that a self-hosted server offers. */
  email?: EmailSignIn;
  /** False on a server without SSO (local mode): no sign-in control. */
  ssoEnabled?: () => boolean;
  /** The active sign-in is over and could not be renewed. */
  signInEnded?: () => boolean;
  onOpenNotifications: () => void;
  onOpenAppearance: () => void;
  /** Whether the user can manage exchange accounts here: a local install with an OS keychain, or a sign-in (an expired one too: the panel asks to sign in again). */
  accounts?: () => boolean;
  onOpenAccounts?: () => void;
  /** Whether this computer runs an agent host: the button that opens the agent column shows. */
  agent?: () => boolean;
  agentOpen?: () => boolean;
  onToggleAgent?: () => void;
}) {
  const [editing, setEditing] = createSignal<string | null>(null);
  const [title, setTitle] = createSignal('');
  const dashboards = () => props.workspace.state.dashboards;
  const activeId = () => props.workspace.state.active_dashboard_id;

  // The hash follows the tab, and a typed hash picks the tab. A link to a
  // dashboard that is not loaded yet waits for the first load from the
  // server; a tab click or a link to an unknown dashboard drops it.
  const hashId = () => /^#dashboard\/(.+)$/.exec(window.location.hash)?.[1] ?? null;
  const writeHash = (id: string | null | undefined) => {
    if (id && window.location.hash !== `#dashboard/${id}`) history.replaceState(null, '', `#dashboard/${id}`);
  };
  let link: string | null = hashId();
  let ready = false;
  const follow = () => {
    if (link && props.workspace.dashboard(link)) {
      if (link !== activeId()) props.bus.dashboards.setActive(link);
      link = null;
      return;
    }
    if (link && props.bus.synced()) link = null;
    if (!link) writeHash(activeId());
  };
  const select = (id: string) => {
    link = null;
    props.bus.dashboards.setActive(id);
    writeHash(id);
  };
  onSettled(() => {
    ready = true;
    follow();
    const onHash = () => {
      link = hashId();
      follow();
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  });
  createEffect(
    () => [activeId(), dashboards().length, props.bus.synced()] as const,
    () => {
      if (ready) follow();
    },
  );

  // On a narrow screen the tabs scroll: keep the active one in sight.
  let tablist: HTMLDivElement | undefined;
  createEffect(
    () => [activeId(), dashboards().length] as const,
    ([id]) => {
      queueMicrotask(() => tablist?.querySelector<HTMLElement>(`[data-dashboard-tab="${id}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
    },
  );

  const save = () => {
    const id = editing();
    const t = title().trim();
    if (id && t) void props.bus.dashboards.update(id, { title: t });
    setEditing(null);
    setTitle('');
  };
  const cancel = () => {
    setEditing(null);
    setTitle('');
  };
  const modeIcon = () => (COLOR_MODES.find((m) => m.id === props.appearance.appearance().mode) ?? COLOR_MODES[2]!).icon;

  return (
    <div class="mb-0 flex h-auto flex-col border-b border-terminal-border bg-terminal-bg pb-0">
      <div class="flex h-12 justify-between px-2">
        <div class="flex h-full min-w-0">
          <div class="flex shrink-0 items-center px-2 max-md:hidden">
            <AnimatedLogo size={32} class="transition-opacity hover:opacity-80" />
          </div>
          <div ref={(el) => (tablist = el)} class="hide-scrollbar flex h-full min-w-0 overflow-x-auto" role="tablist" aria-label="Dashboards">
            <For each={dashboards()}>
              {(d) => (
                <div
                  role="tab"
                  aria-selected={activeId() === d.id ? 'true' : 'false'}
                  tabindex={activeId() === d.id ? 0 : -1}
                  data-dashboard-tab={d.id}
                  class={`flex h-full cursor-pointer items-center whitespace-nowrap px-4 ${activeId() === d.id ? 'text-terminal-text' : 'text-terminal-muted hover:bg-terminal-accent/10'}`}
                  onClick={() => {
                    if (editing() !== d.id) select(d.id);
                  }}
                  onKeyDown={(e) => {
                    // Keys on the close button or the rename field are theirs.
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      select(d.id);
                    } else if (e.key === 'F2') {
                      e.preventDefault();
                      setEditing(d.id);
                      setTitle(d.title);
                    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault();
                      const tabs = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
                      const i = tabs.indexOf(e.currentTarget);
                      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
                      next?.focus();
                      next?.click();
                    }
                  }}
                >
                  <Show
                    when={editing() === d.id}
                    fallback={
                      <span
                        class="select-none text-sm"
                        onDblClick={(e) => {
                          e.stopPropagation();
                          setEditing(d.id);
                          setTitle(d.title);
                        }}
                      >
                        {d.title}
                      </span>
                    }
                  >
                    <input
                      type="text"
                      aria-label="Dashboard name"
                      class="w-full min-w-[80px] max-w-[200px] border-none bg-transparent text-sm outline-none"
                      value={title()}
                      ref={(el) => queueMicrotask(() => el.focus())}
                      onInput={(e) => setTitle(e.currentTarget.value)}
                      onBlur={save}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          save();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancel();
                        }
                      }}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </Show>
                  <Show when={dashboards().length > 1 && editing() !== d.id}>
                    <button
                      type="button"
                      class="ml-2 rounded-sm p-1.5 text-terminal-muted max-md:p-3 transition-colors hover:bg-terminal-widget/50 hover:text-terminal-negative"
                      title={`Close ${d.title}`}
                      aria-label={`Close dashboard ${d.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (dashboards().length > 1) void props.bus.dashboards.remove(d.id);
                      }}
                    >
                      <Icon icon={X} size={14} />
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
          <button
            type="button"
            class="flex h-full w-11 shrink-0 items-center justify-center text-terminal-muted hover:bg-terminal-accent/20"
            title="New dashboard"
            aria-label="New dashboard"
            onClick={() => props.bus.dashboards.create('Dashboard', { description: 'New dashboard' })}
          >
            <Icon icon={Plus} size={18} />
          </button>
        </div>
        <div class="flex h-full shrink-0 items-center space-x-3 max-md:space-x-0">
          <button type="button" class="relative rounded-full p-2 max-md:p-[13px] transition-colors hover:bg-terminal-accent/50" title="Notifications" data-testid="notifications-button" onClick={() => props.onOpenNotifications()}>
            <Icon icon={Bell} size={18} class="text-terminal-muted" />
            <Show when={props.notifications.unreadCount() > 0}>
              <span class="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-600 p-0 text-xs text-white">
                {props.notifications.unreadCount() > 99 ? '99+' : props.notifications.unreadCount()}
              </span>
            </Show>
          </button>
          <Show when={props.accounts?.()}>
            <button type="button" class="rounded-full p-2 max-md:p-[13px] transition-colors hover:bg-terminal-accent/50" title="Exchange accounts" aria-label="Exchange accounts" data-pm-open-accounts="" onClick={() => props.onOpenAccounts?.()}>
              <Icon icon={KeyRound} size={18} class="text-terminal-muted" />
            </button>
          </Show>
          <Show when={props.agent?.()}>
            <button
              type="button"
              class={`rounded-full p-2 max-md:p-[13px] transition-colors hover:bg-terminal-accent/50 ${props.agentOpen?.() ? 'bg-terminal-accent/50 text-terminal-text' : 'text-terminal-muted'}`}
              title="Agent (Ctrl+`)"
              aria-label="Agent"
              aria-pressed={props.agentOpen?.() ? 'true' : 'false'}
              data-pm-toggle-agent=""
              onClick={() => props.onToggleAgent?.()}
            >
              <Icon icon={Bot} size={18} />
            </button>
          </Show>
          <AppearanceMenu appearance={props.appearance} onCustomize={() => props.onOpenAppearance()} icon={modeIcon()} />
          <UserChip sso={props.sso} sessions={props.sessions} {...(props.email ? { email: props.email } : {})} {...(props.ssoEnabled ? { enabled: props.ssoEnabled } : {})} {...(props.signInEnded ? { ended: props.signInEnded } : {})} />
        </div>
      </div>
    </div>
  );
}

/** Light, dark or auto, and the way to the full appearance settings. */
function AppearanceMenu(props: { appearance: AppearanceState; onCustomize: () => void; icon: import('lucide').IconNode }) {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  onSettled(() => {
    const onDown = (e: MouseEvent) => {
      if (open() && root && !root.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  });
  return (
    <div class="relative" ref={(el) => (root = el)}>
      <button type="button" ref={(el) => (trigger = el)} class="rounded-full p-2 max-md:p-[13px] transition-colors hover:bg-terminal-accent/50" title="Appearance" aria-label="Appearance" aria-haspopup="menu" aria-expanded={open() ? 'true' : 'false'} onClick={() => setOpen((v) => !v)}>
        <Icon icon={props.icon} size={18} class="text-terminal-muted" />
      </button>
      <Show when={open()}>
        <div role="menu" class="absolute right-0 top-10 z-[11000] w-48 rounded-ui border border-terminal-border bg-terminal-widget p-1 text-sm text-terminal-text shadow-lg">
          <div class="px-2 py-1.5 text-sm font-semibold">Appearance</div>
          <div class="my-1 h-px bg-terminal-border" />
          <For each={COLOR_MODES}>
            {(m) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={props.appearance.appearance().mode === m.id ? 'true' : 'false'}
                class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-terminal-accent"
                onClick={() => {
                  props.appearance.update({ mode: m.id });
                  setOpen(false);
                }}
              >
                <Icon icon={m.icon} size={14} class="text-terminal-muted" />
                {m.label}
                <Show when={props.appearance.appearance().mode === m.id}>
                  <span class="ml-auto">•</span>
                </Show>
              </button>
            )}
          </For>
          <div class="my-1 h-px bg-terminal-border" />
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-terminal-accent"
            onClick={() => {
              setOpen(false);
              trigger?.focus(); // the panel gives focus back here when it closes
              props.onCustomize();
            }}
          >
            <Icon icon={SlidersHorizontal} size={14} class="text-terminal-muted" />
            Customize…
          </button>
        </div>
      </Show>
    </div>
  );
}

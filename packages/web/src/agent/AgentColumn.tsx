import { Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from 'solid-js';
import { RotateCw, SlidersHorizontal, X, type IconNode } from 'lucide';
import type { ServerTarget } from '../server/http';
import { ProposalCards } from '../shell/OrderProposals';
import type { Prefs } from '../state/prefs';
import type { Bus } from '../sync/bus';
import { Icon } from '../ui/Icon';
import { Segmented } from '../ui/controls';
import { themeVersion } from '../widgets/chart/palette';
import { trackPointer } from '../windows/pointer';
import { AgentSettings } from './AgentSettings';
import { createAgentHost, type AgentHost } from './host';
import { seesLine } from './sees';
import { createAgentSession } from './session';
import type { openTerminalSocket } from './socket';
import { mountTerminal, type AgentTerminal } from './terminal';
import { clampWidth, DEFAULT_WIDTH, MIN_WIDTH } from './width';

/** How often an open column asks the host whether the agent still reaches the terminal. */
const CHECK_MS = 30_000;

/**
 * The agent column: the user's own Claude Code or Codex in a terminal at the
 * right edge, next to what it looks at. It is mounted only while it is open;
 * the session runs in the agent host and is there again at the next opening.
 * Orders the agent proposes show here, above the terminal.
 */
export default function AgentColumn(props: {
  bus: Bus;
  prefs: Prefs;
  target: ServerTarget;
  onClose: () => void;
  /** The column is on screen (true) or gone: while it is, it shows the order proposals. */
  onShown: (shown: boolean) => void;
  /** Tests put their own in. */
  host?: AgentHost;
  mount?: typeof mountTerminal;
  open?: typeof openTerminalSocket;
}) {
  const host = untrack(() => props.host ?? createAgentHost(props.target));
  const session = untrack(() => createAgentSession({ host, preset: props.prefs.state.agent_preset, ...(props.open ? { open: props.open } : {}) }));
  const [settings, setSettings] = createSignal(false);
  let box: HTMLDivElement | undefined;
  let term: AgentTerminal | null = null;

  const presets = () => session.status()?.presets ?? [];
  const usable = () => presets().filter((p) => p.available && p.enabled);
  const label = () => presets().find((p) => p.id === session.preset())?.label ?? (session.preset() === 'codex' ? 'Codex' : 'Claude Code');

  onSettled(() => {
    let gone = false;
    const mount = props.mount ?? mountTerminal;
    mount(box!, { onInput: session.send, onSize: session.resize }).then((t) => {
      if (gone) return t.dispose();
      term = t;
      session.attach(t);
      t.focus();
    }, session.refuse);
    void session.connect();
    props.onShown(true);
    const check = () => {
      if (document.visibilityState === 'visible') void session.check();
    };
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      session.dispose();
      props.onShown(false);
    };
  });
  createEffect(themeVersion, () => term?.recolor());

  // ---- width: --pm-dock on the page is what the work area leaves free ----
  const [viewport, setViewport] = createSignal(window.innerWidth);
  const [dragged, setDragged] = createSignal<number | null>(null);
  const width = () => clampWidth(dragged() ?? props.prefs.state.agent_width, viewport());
  const setWidth = (w: number) => props.prefs.set('agent_width', clampWidth(w, window.innerWidth));
  let stopDrag: (() => void) | undefined;
  onSettled(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });
  const page = document.documentElement;
  createEffect(width, (w) => {
    page.style.setProperty('--pm-dock', `${w}px`);
    page.dataset.pmDocked = '';
  });
  onCleanup(() => {
    stopDrag?.();
    page.style.removeProperty('--pm-dock');
    delete page.dataset.pmDocked;
  });

  // ---- what the agent sees: the visible candles move without a signal, so it is read every second ----
  const [tick, setTick] = createSignal(0);
  onSettled(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  });
  const sees = createMemo(() => {
    tick();
    return seesLine(props.bus.focus(), props.prefs.state.tz);
  });

  const connect = (restart = false) => {
    void session.connect(restart);
    term?.focus();
  };

  return (
    <aside
      class="fixed inset-y-0 right-0 z-[9990] flex flex-col border-l border-terminal-border bg-terminal-bg text-xs text-terminal-text max-md:!w-full max-md:z-[10060]"
      style={{ width: `${width()}px` }}
      aria-label="Agent"
      data-pm-agent=""
    >
      <div
        role="separator"
        tabindex={0}
        aria-label="Width of the agent column"
        aria-orientation="vertical"
        aria-valuenow={width()}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={clampWidth(Number.MAX_SAFE_INTEGER, viewport())}
        title="Drag to resize, double-click for the usual width"
        class="pm-agent-edge absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none max-md:hidden"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const from = width() + e.clientX;
          stopDrag = trackPointer(e, e.currentTarget, {
            frame: (p) => setDragged(from - p.x),
            end: (p, moved) => {
              if (moved) setWidth(from - p.x);
              setDragged(null);
            },
          });
        }}
        onDblClick={() => setWidth(DEFAULT_WIDTH)}
        onKeyDown={(e) => {
          const step = (e.shiftKey ? 64 : 16) * (e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0);
          if (!step) return;
          e.preventDefault();
          setWidth(width() + step);
        }}
      />
      <div class="flex h-12 shrink-0 items-center gap-1 border-b border-terminal-border bg-terminal-widget pr-2 pl-3">
        <Show when={usable().length > 1} fallback={<span class="text-sm font-medium">{label()}</span>}>
          <Segmented
            label="Agent"
            value={session.preset()}
            options={usable()}
            onChange={(id) => {
              if (id === session.preset()) return;
              props.prefs.set('agent_preset', id);
              void session.use(id);
              term?.focus();
            }}
          />
        </Show>
        <span class="flex-1" />
        <HeaderButton icon={RotateCw} label={`Restart ${label()}`} disabled={session.view().kind === 'connecting' || session.status() === null} onClick={() => connect(true)} />
        <HeaderButton icon={SlidersHorizontal} label="Agent settings" pressed={settings()} disabled={session.status() === null} onClick={() => setSettings((v) => !v)} />
        <HeaderButton icon={X} label="Close (Ctrl+`)" onClick={() => props.onClose()} />
      </div>
      <Show when={props.bus.proposals().length > 0}>
        <div class="max-h-1/2 shrink-0 space-y-2 overflow-y-auto border-b border-terminal-border p-2" data-pm-proposals="">
          <ProposalCards bus={props.bus} fluid />
        </div>
      </Show>
      <div class="relative min-h-0 flex-1">
        <div ref={(el) => (box = el)} class="pm-agent-terminal absolute inset-0 overflow-hidden pt-2 pr-1 pb-1 pl-3" data-pm-agent-terminal="" />
        <Switch>
          <Match when={session.view().kind === 'connecting'}>
            <div class="pm-agent-late absolute inset-0 bg-terminal-bg p-4 text-terminal-muted" role="status">
              Starting {label()}…
            </div>
          </Match>
          <Match when={session.view().kind === 'replaced'}>
            <Message title="This session is open in another window" text="A session shows in one place at a time." action="Use it here" onAction={() => connect()} />
          </Match>
          <Match when={session.view().kind === 'offline'}>
            <Message title="The agent host does not answer" text="It runs on this computer next to the terminal. The page keeps trying." action="Try now" onAction={() => connect()} />
          </Match>
          <Match when={session.view().kind === 'none'}>
            <Message title="No agent on this computer" text="Install Claude Code or Codex, sign in to it, then check again." action="Check again" onAction={() => connect()} />
          </Match>
          <Match when={session.view().kind === 'off'}>
            <Message title="Agents are switched off" text="Switch on Claude Code or Codex in the agent settings." action="Open settings" onAction={() => setSettings(true)} />
          </Match>
          <Match when={errorOf(session.view())}>
            {(text) => <Message title={`${label()} did not start`} text={text()} action="Try again" onAction={() => connect()} />}
          </Match>
        </Switch>
        <Show when={settings() ? session.status() : null}>
          {(s) => (
            <AgentSettings
              status={s()}
              onSave={async (policy) => {
                await host.setPolicy(policy);
                void session.connect();
              }}
              onClose={() => {
                setSettings(false);
                term?.focus();
              }}
            />
          )}
        </Show>
      </div>
      <Show when={session.view().kind === 'ended'}>
        <Strip text={endedText(label(), session.view())} action="Start again" onAction={() => connect()} />
      </Show>
      <Show when={session.lost() && session.view().kind === 'live'}>
        <Strip text={`${label()} can no longer reach the terminal. A restart keeps the conversation.`} action="Restart" onAction={() => connect(true)} />
      </Show>
      <div class="flex h-[38px] shrink-0 items-center border-t border-terminal-border px-3 text-[11px] text-terminal-muted" data-pm-agent-sees="">
        <span class="truncate" title={sees()}>
          Agent sees: {sees()}
        </span>
      </div>
    </aside>
  );
}

type AnyView = ReturnType<ReturnType<typeof createAgentSession>['view']>;
const errorOf = (v: AnyView) => (v.kind === 'error' ? v.message : null);
const endedText = (label: string, v: AnyView) => (v.kind === 'ended' && v.code ? `${label} ended with code ${v.code}.` : `${label} ended.`);

function HeaderButton(props: { icon: IconNode; label: string; disabled?: boolean; pressed?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      class={`rounded-ui p-2 text-terminal-muted transition-colors hover:bg-terminal-accent/50 hover:text-terminal-text disabled:pointer-events-none disabled:opacity-40 ${props.pressed ? 'bg-terminal-accent/50 text-terminal-text' : ''}`}
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <Icon icon={props.icon} size={16} />
    </button>
  );
}

/** Why there is no terminal to show, and what to do about it. */
function Message(props: { title: string; text: string; action: string; onAction: () => void }) {
  return (
    <div class="absolute inset-0 space-y-3 overflow-y-auto bg-terminal-bg p-4" role="status" data-pm-agent-message="">
      <p class="text-sm font-medium">{props.title}</p>
      <p class="max-w-[42ch] leading-relaxed break-words text-terminal-muted">{props.text}</p>
      <button type="button" class="rounded-ui bg-brand px-3 py-1.5 text-brand-ink hover:opacity-90" onClick={() => props.onAction()}>
        {props.action}
      </button>
    </div>
  );
}

/** A line under the terminal: its last output stays readable. */
function Strip(props: { text: string; action: string; onAction: () => void }) {
  return (
    <div class="flex shrink-0 items-center justify-between gap-3 border-t border-terminal-border bg-terminal-widget px-3 py-2" role="status" data-pm-agent-strip="">
      <span>{props.text}</span>
      <button type="button" class="shrink-0 rounded-ui bg-brand px-3 py-1.5 text-brand-ink hover:opacity-90" onClick={() => props.onAction()}>
        {props.action}
      </button>
    </div>
  );
}

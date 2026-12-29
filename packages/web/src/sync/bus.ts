import { createSignal } from 'solid-js';
import type {
  CommandInput,
  CommandName,
  CommandOutput,
  Dashboard,
  ExchangeAccount,
  DashboardWithWidgets,
  Group,
  MarginLoan,
  MarginMode,
  StateChangedEvent,
  Widget,
  WidgetPosition,
} from '@profitmaker/types/contract';
import { randomId } from '../lib/ids';
import { nowUs } from '../lib/time';
import { freeViewport } from '../lib/viewport';
import type { Backend } from '../persist/backend';
import { runCommand } from '../server/commands';
import { ApiError, type ServerTarget } from '../server/http';
import type { Stream } from '../server/stream';
import { LEGACY_BACKFILL_FLAG, LEGACY_WIDGETS_KEY, SYNC_IMPORTED_FLAG, missingKeys, type LegacyPatch } from '../state/legacy';
import { sanitizeDashboard, sanitizeGroup, sanitizeWidget, isRow } from '../state/sanitize';
import type { Stores } from '../state/stores';
import { collapsePatch, displayTitle } from '../windows/frames';
import type { ConditionalOrder, Order } from '@profitmaker/types/contract';
import { readChartConfig } from '../widgets/chart/config';

/**
 * The command bus: the page as a live mirror of the user's state on the
 * server (the React client's SyncBridge, on API v2).
 *
 * - The server is the source of truth. When the stream signs in, the page
 *   loads dashboards, groups and settings (server wins). An empty server gets
 *   the local workspace once (`sync.imported`).
 * - Every change the page makes is applied to the stores at once and sent as
 *   a catalog command, over the stream when it is signed in, else over HTTP.
 *   Commands to one item go one after another; an item created here gets the
 *   server's id when the create is answered.
 * - `state:changed` events from other pages, MCP and the CLI are applied as
 *   they come; the page skips its own echo (origin) and stale events (rev).
 * - `ui:command` (an agent driving the page) is carried out and answered.
 */

export type UnavailableAccounts = NonNullable<CommandOutput<'accounts.list'>['unavailable']>;

export interface BusDeps {
  stream: Stream;
  stores: Stores;
  backend: Backend;
  target: ServerTarget;
  /** Ids this page writes with: the stream's connection id and the HTTP client id. */
  ownOrigins: () => readonly string[];
  notify?: (title: string, message?: string) => void;
  /** Debounce of frame writes (drag end, resize end, raise), ms. */
  framesDelayMs?: number;
  /** The local identity (SSO session id or "token") that holds a token, kept with the settings copy. */
  identity?: (token: string | undefined) => string | null;
}

const LOCAL = 'local-';
const isLocal = (id: string) => id.startsWith(LOCAL);
const MAX_FRAMES_PER_WRITE = 200;
/** Commands whose input has a key or a secret: over plain HTTP they are not sent, with or without a token. */
const CARRIES_SECRET: ReadonlySet<CommandName> = new Set<CommandName>(['accounts.create', 'accounts.update', 'assetfeed.setKey']);

export type Bus = ReturnType<typeof createBus>;

export function createBus(deps: BusDeps) {
  const { stream, stores, backend, target } = deps;
  const { workspace, groups, userSettings } = stores;
  const framesDelayMs = deps.framesDelayMs ?? 400;

  let lastRev = 0;
  let hydrating: Promise<void> | null = null;
  /** True once the first load from the server ended, with the server's state or (on failure) the saved copy. */
  const [synced, setSynced] = createSignal(false);
  /** The user's central exchange accounts (names for group menus and pickers); loaded with the state. */
  const [accounts, setAccounts] = createSignal<readonly ExchangeAccount[]>([]);
  /** The identity (`deps.identity`) the accounts were loaded for: a list that arrives after a switch belongs to the old one. */
  const [accountsOwner, setAccountsOwner] = createSignal<string | null>(null);
  const [accountsUnavailable, setAccountsUnavailable] = createSignal<UnavailableAccounts | null>(null);
  // Account-list reads in flight: only the newest one's answer is applied.
  let accountsRead = 0;
  let buffered: StateChangedEvent[] = [];
  const chains = new Map<string, Promise<unknown>>();
  /** Optimistic id -> the server's id, once its create is answered. */
  const created = new Map<string, Promise<string>>();
  /** Frames changed here and not sent yet (they go in one batch after a pause). */
  const pendingFrames = new Map<string, WidgetPosition>();
  /** Frames sent and not answered yet. */
  const sendingFrames = new Map<string, WidgetPosition>();
  /**
   * Widget configs this page wrote that the server has not answered yet,
   * oldest first. An answer or event can be older than the newest of them;
   * the config on screen stays (two settings changed in a row both keep).
   */
  const sendingConfigs = new Map<string, Record<string, unknown>[]>();
  let framesTimer: ReturnType<typeof setTimeout> | null = null;
  const offs: Array<() => void> = [];

  const owner = () => stream.userId();

  /** Over the signed-in stream, else over HTTP. */
  function exec<N extends CommandName>(name: N, input: CommandInput<N>): Promise<CommandOutput<N>> {
    if (stream.ready()) return stream.command(name, input);
    return runCommand(target, name, input, CARRIES_SECRET.has(name) ? { carriesSecret: true } : {});
  }

  /** Writes are sent only for a signed-in page; otherwise the change stays local, as before. */
  const online = () => stream.ready();

  const resolveId = async (id: string): Promise<string> => (isLocal(id) ? ((await created.get(id)) ?? id) : id);

  /** Runs fn after the earlier commands of the same item. */
  function inOrder<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    chains.set(key, settled);
    void settled.then(() => {
      if (chains.get(key) === settled) chains.delete(key);
    });
    return next;
  }

  function failed(what: string, err: unknown) {
    const code = err instanceof ApiError ? err.code : 'INTERNAL';
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[bus] ${what} failed`, err);
    if (code === 'NETWORK') return; // offline: the change stays here
    deps.notify?.(`Could not save: ${what}`, message);
    // The server has the truth: load it again.
    void hydrate().catch(() => undefined);
  }

  function write<T>(key: string, what: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (!online()) return Promise.resolve(undefined);
    return inOrder(key, fn).catch((err: unknown) => {
      failed(what, err);
      return undefined;
    });
  }

  // ---- hydrate ------------------------------------------------------------

  /**
   * Copies the local workspace into a server with no dashboards. Every local
   * item gets a promise of its server id first, so a command or a frame made
   * while the import runs waits for it and goes to the new id. Groups the
   * server has already (an import cut short earlier) are matched by name.
   */
  async function importLocal(serverGroups: readonly Group[]): Promise<void> {
    const waiting = new Map<string, (id: string) => void>();
    const expect = (localId: string) => {
      if (!isLocal(localId) || created.has(localId)) return;
      created.set(localId, new Promise<string>((resolve) => waiting.set(localId, resolve)));
    };
    const settle = (localId: string, id: string) => {
      waiting.get(localId)?.(id);
      waiting.delete(localId);
      remapFrames(localId, id);
    };
    for (const g of groups.state.groups) expect(g.id);
    for (const d of workspace.state.dashboards) {
      expect(d.id);
      for (const w of d.widgets) expect(w.id);
    }
    try {
      const byName = new Map(serverGroups.map((g) => [g.name, g.id]));
      const groupIds = new Map<string, string>();
      for (const g of groups.state.groups) {
        const id =
          byName.get(g.name) ??
          (
            await exec('groups.create', {
              name: g.name,
              ...(g.color ? { color: g.color as never } : {}),
              ...(g.trading_pair ? { trading_pair: g.trading_pair } : {}),
              ...(g.exchange ? { exchange: g.exchange } : {}),
              ...(g.market ? { market: g.market } : {}),
              ...(g.account ? { account: g.account } : {}),
              ...(g.description ? { description: g.description } : {}),
            })
          ).id;
        groupIds.set(g.id, id);
        settle(g.id, id);
      }
      for (const d of workspace.state.dashboards) {
        const dash = await exec('dashboards.create', { title: d.title, ...(d.description ? { description: d.description } : {}), is_default: d.is_default });
        settle(d.id, dash.id);
        for (const w of d.widgets) {
          const out = await exec('widgets.add', {
            dashboard_id: dash.id,
            type: w.type,
            // The frame on screen now: a gesture made during the import is in the store already.
            position: { ...w.position },
            default_title: w.default_title,
            ...(w.user_title ? { user_title: w.user_title } : {}),
            ...(w.group_id ? { group_id: groupIds.get(w.group_id) ?? w.group_id } : {}),
            config: { ...w.config },
            show_group_selector: w.show_group_selector,
            is_visible: w.is_visible,
          });
          settle(w.id, out.id);
        }
      }
      console.info('[bus] imported the local workspace into an empty server');
    } finally {
      // Cut short: what waits falls back to the local id, and the next import starts afresh for these items.
      for (const [localId, resolve] of waiting) {
        resolve(localId);
        created.delete(localId);
      }
    }
  }

  async function load(): Promise<void> {
    const user = owner();
    // The identity of the socket's own token, not the one selected now: after a
    // switch the old socket still answers for the old user until it reconnects.
    const identity = deps.identity?.(stream.authToken()) ?? null;
    const [dashList, groupList, settings] = await Promise.all([exec('dashboards.list', {}), exec('groups.list', {}), exec('settings.list', {})]);
    if (user) userSettings.setAll(user, settings.settings, identity);
    const serverHasData = dashList.dashboards.length > 0 || groupList.groups.length > 0;
    const localHasData = workspace.state.dashboards.length > 0 || groups.state.groups.length > 0;
    // A server with groups but no dashboards can be an import cut short: it goes on.
    if (dashList.dashboards.length === 0 && localHasData && !(await backend.getMeta(SYNC_IMPORTED_FLAG))) {
      await importLocal(groupList.groups);
      await backend.setMeta(SYNC_IMPORTED_FLAG, true);
      return load();
    }
    if (!serverHasData) return;
    const full = await Promise.all(dashList.dashboards.map((d) => exec('dashboards.get', { dashboard_id: d.id })));
    workspace.setAll((full as DashboardWithWidgets[]).map((d) => ({ ...d, widgets: d.widgets.map(withLocalFrame) })));
    groups.setAll(groupList.groups);
  }

  /**
   * The old client's per-widget settings for the server widgets of this
   * user, once: only keys the server config lacks, so a value set since is
   * kept. The flag is set when every write went through; a failure tries
   * again on the next load.
   */
  async function backfillLegacy(): Promise<void> {
    const user = owner();
    if (!user) return;
    const patches = (await backend.getMeta(LEGACY_WIDGETS_KEY)) as Record<string, LegacyPatch[]> | undefined;
    if (!patches) return;
    const flag = `${LEGACY_BACKFILL_FLAG}:${user}`;
    if (await backend.getMeta(flag)) return;
    const writes: Promise<unknown>[] = [];
    for (const d of workspace.state.dashboards) {
      for (const w of d.widgets) {
        if (isLocal(w.id)) continue;
        const add: Record<string, unknown> = {};
        for (const p of patches[w.id] ?? []) if (p.type === w.type) Object.assign(add, missingKeys(w.config, p.patch));
        if (Object.keys(add).length === 0) continue;
        const config = { ...(w.config as Record<string, unknown>), ...add };
        // Not through write(): a failure must reach this function, so the flag waits for the next load.
        writes.push(inOrder(w.id, async () => workspace.upsertWidget(withLocalFrame(await exec('widgets.update', { widget_id: w.id, config })))));
      }
    }
    await Promise.all(writes);
    await backend.setMeta(flag, { ts_us: Date.now() * 1000, widgets: writes.length });
    if (writes.length > 0) console.info(`[bus] carried the old client's settings of ${writes.length} widget(s) to the server`);
  }

  /** Loads the user's state from the server; events that arrive meanwhile are applied after it. */
  function hydrate(): Promise<void> {
    if (hydrating) return hydrating;
    buffered = [];
    hydrating = load()
      .then(() => {
        // The identity of the transport exec is about to use: the socket's token while it is ready, else the HTTP one.
        const owner = deps.identity?.(stream.ready() ? stream.authToken() : target.token()) ?? null;
        const seq = ++accountsRead;
        void exec('accounts.list', {})
          .then((r) => {
            // A later read (after an account was added or removed) wins over this one.
            if (seq !== accountsRead) return;
            setAccounts(r.accounts);
            setAccountsUnavailable(r.unavailable ?? []);
            setAccountsOwner(owner);
          })
          .catch((err: unknown) => console.warn('[bus] could not load the exchange accounts', err));
        const replay = buffered;
        buffered = [];
        hydrating = null;
        for (const e of replay) applyEvent(e);
        setSynced(true);
        void backfillLegacy().catch((err: unknown) => console.warn('[bus] could not carry the widget settings of the old client to the server', err));
      })
      .catch((err: unknown) => {
        hydrating = null;
        buffered = [];
        console.warn('[bus] could not load the state from the server; staying on the saved copy', err);
        setSynced(true);
        throw err;
      });
    return hydrating;
  }

  // ---- remote events ------------------------------------------------------

  function applyEvent(e: StateChangedEvent): void {
    switch (e.domain) {
      case 'dashboard': {
        if (e.action === 'deleted') return workspace.removeDashboard(e.id);
        const d = sanitizeDashboard({ ...(isRow(e.data) ? e.data : {}), widgets: [] });
        if (d) {
          const { widgets: _w, ...dashboard } = d;
          workspace.upsertDashboard(dashboard as Dashboard);
        }
        return;
      }
      case 'widget': {
        if (e.action === 'deleted') return workspace.removeWidget(e.id);
        const dashboardId = isRow(e.data) && typeof e.data.dashboard_id === 'string' ? e.data.dashboard_id : '';
        const w = sanitizeWidget(e.data, dashboardId);
        if (w) workspace.upsertWidget(withLocalFrame(w));
        return;
      }
      case 'group': {
        if (e.action === 'deleted') return groups.remove(e.id);
        const g = sanitizeGroup(e.data);
        if (g) groups.upsert(g);
        return;
      }
      case 'settings': {
        const user = owner();
        if (!user || !isRow(e.data) || typeof e.data.key !== 'string') return; // widget settings: Phase 4
        userSettings.set(user, e.data.key, e.action === 'deleted' ? null : e.data.value);
        return;
      }
      case 'conditional_order':
        return onConditionalEvent(e.data);
      default:
        return;
    }
  }

  function onStateChanged(e: StateChangedEvent): void {
    if (e.origin && deps.ownOrigins().includes(e.origin)) return;
    if (e.rev <= lastRev) return;
    lastRev = e.rev;
    if (hydrating) buffered.push(e);
    else applyEvent(e);
  }

  // ---- ui:command ---------------------------------------------------------

  // ---- conditional orders (kept by the server, contract 1.8.0) ----
  const [conditionals, setConditionals] = createSignal<readonly ConditionalOrder[]>([]);
  const conditionalListeners = new Set<(o: ConditionalOrder) => void>();
  const upsertConditional = (list: readonly ConditionalOrder[], o: ConditionalOrder) => {
    const rest = list.filter((x) => x.id !== o.id);
    return o.status === 'active' ? [o, ...rest] : rest;
  };
  // Events that arrive while a list is loading: the reply may predate them, so they go on top of it.
  let duringLoad: ConditionalOrder[] | null = null;
  async function loadConditionals(): Promise<void> {
    const seen: ConditionalOrder[] = [];
    duringLoad = seen;
    try {
      const r = await exec('conditional.list', { status: 'active' });
      if (duringLoad === seen) setConditionals(seen.reduce(upsertConditional, r.orders));
    } catch {
      // Signed out or an older server: no list.
    } finally {
      if (duringLoad === seen) duringLoad = null;
    }
  }
  function onConditionalEvent(data: unknown): void {
    if (!isRow(data) || typeof data.id !== 'string' || typeof data.status !== 'string') return;
    const o = data as unknown as ConditionalOrder;
    duringLoad?.push(o);
    setConditionals((list) => upsertConditional(list, o));
    for (const fn of conditionalListeners) fn(o);
  }

  // ---- order proposals (orders.propose): shown until the owner answers or another page settles them ----
  const [proposals, setProposals] = createSignal<readonly ProposalView[]>([]);
  const dropProposal = (id: string) => setProposals((list) => list.filter((p) => p.proposal_id !== id));
  // A card this page is answering stays until it shows its own result: the broadcast only marks it settled.
  const holding = new Set<string>();
  // Proposals belong to one signed-in user: another sign-in clears them.
  let proposalsOwner: string | null = null;
  const proposalsFor = (uid: string | null) => {
    if (uid === proposalsOwner) return;
    holding.clear();
    setProposals([]);
    proposalsOwner = uid;
  };

  // Charts on screen: each knows its widget (an id changes when the server names the widget) and reads its view when asked.
  const charts = new Set<{ widgetId: () => string; view: () => readonly [number, number] | null }>();
  function chartRange(widgetId: string): { from_ts_us: number; to_ts_us: number } | null {
    for (const c of charts) {
      if (c.widgetId() !== widgetId) continue;
      const v = c.view();
      return v && { from_ts_us: v[0] * 1000, to_ts_us: v[1] * 1000 };
    }
    return null;
  }

  /** What the user looks at: the active dashboard, the widget in front, its group, and a chart's timeframe and visible candles. */
  function focusState() {
    const d = workspace.active();
    const shown = (d?.widgets ?? []).filter((w) => w.is_visible && !w.is_minimized);
    const front = shown.reduce<(typeof shown)[number] | undefined>((a, b) => (!a || (b.position.z_index ?? 0) > (a.position.z_index ?? 0) ? b : a), undefined);
    const g = front ? groups.of(front) : undefined;
    return {
      dashboard: d ? { id: d.id, title: d.title } : null,
      widget: front ? { id: front.id, type: front.type, title: displayTitle(front) } : null,
      group: g ? { id: g.id, name: g.name, color: g.color, account: g.account, exchange: g.exchange, market: g.market, symbol: g.trading_pair } : null,
      // The timeframe the chart shows (its defaults and fallbacks), not the raw config.
      chart: front?.type === 'chart' ? { timeframe: readChartConfig(front.config).timeframe, range: chartRange(front.id) } : null,
    };
  }

  function uiState() {
    const active = workspace.active();
    return {
      activeDashboardId: workspace.state.active_dashboard_id ?? undefined,
      widgets: (active?.widgets ?? []).map((w) => ({ id: w.id, type: w.type })),
    };
  }

  function handleUiCommand(type: string, payload: unknown): { ok: boolean; error?: string; data?: unknown } {
    const p = isRow(payload) ? payload : {};
    try {
      switch (type) {
        case 'set_active_dashboard': {
          const id = String(p.dashboardId ?? '');
          if (!workspace.dashboard(id)) return { ok: false, error: `dashboard ${id} is not open in this page` };
          workspace.setActive(id);
          return { ok: true };
        }
        case 'bring_widget_to_front': {
          const id = String(p.widgetId ?? '');
          if (!workspace.widget(id)) return { ok: false, error: `widget ${id} is not in this page` };
          api.widgets.bringToFront(id);
          return { ok: true };
        }
        case 'set_widget_settings': {
          const id = String(p.widgetId ?? '');
          const w = workspace.widget(id);
          if (!w) return { ok: false, error: `widget ${id} is not in this page` };
          const settings = isRow(p.settings) ? p.settings : {};
          api.widgets.update(id, { config: { ...w.config, ...settings } });
          return { ok: true };
        }
        case 'get_ui_state':
          return { ok: true, data: uiState() };
        case 'get_focus':
          return { ok: true, data: focusState() };
        case 'collapse_widget':
        case 'expand_widget': {
          const id = String(p.widgetId ?? '');
          const w = workspace.widget(id);
          if (!w) return { ok: false, error: `widget ${id} is not in this page` };
          // Already as asked: nothing to do.
          if (w.is_minimized === (type === 'collapse_widget')) return { ok: true };
          // Slots of the widget's own dashboard, which may not be the active one.
          const siblings = workspace.dashboard(w.dashboard_id)?.widgets ?? [w];
          api.widgets.update(id, collapsePatch(w, siblings, freeViewport()));
          return { ok: true };
        }
        case 'propose_order': {
          const view = p as unknown as ProposalView;
          if (typeof view.proposal_id !== 'string') return { ok: false, error: 'a proposal needs an id' };
          proposalsFor(stream.userId());
          setProposals((list) => (list.some((x) => x.proposal_id === view.proposal_id) ? list : [...list, view]));
          return { ok: true };
        }
        case 'proposal_settled': {
          const id = String(p.proposal_id ?? '');
          if (holding.has(id)) setProposals((list) => list.map((x) => (x.proposal_id === id ? { ...x, status: String(p.status ?? 'settled') } : x)));
          else dropProposal(id);
          return { ok: true };
        }
        default:
          return { ok: false, error: `Unknown command '${type}'` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---- frames -------------------------------------------------------------

  /**
   * A widget as the server sent it, with the frame this page changed and the
   * server has not confirmed yet. A command answer or an event can be older
   * than a raise or a drag that is still waiting for the batch (or on its
   * way); the frame on screen stays, and the batch makes the server agree.
   */
  /** A widget took the server's id: its frames waiting for the server follow it. */
  function remapFrames(from: string, to: string) {
    for (const frames of [pendingFrames, sendingFrames]) {
      const f = frames.get(from);
      if (f) {
        frames.delete(from);
        frames.set(to, f);
      }
    }
    const configs = sendingConfigs.get(from);
    if (configs) {
      sendingConfigs.delete(from);
      sendingConfigs.set(to, configs);
    }
  }

  /** The widget as the server sent it, with the frame and config this page changed and the server has not confirmed. */
  function withLocalFrame(w: Widget): Widget {
    const local = pendingFrames.get(w.id) ?? sendingFrames.get(w.id);
    const configs = sendingConfigs.get(w.id);
    const config = configs?.[configs.length - 1];
    if (!local && !config) return w;
    return { ...w, ...(local ? { position: { ...local } } : {}), ...(config ? { config: { ...config } } : {}) };
  }

  function flushFrames(): void {
    framesTimer = null;
    if (!online() || pendingFrames.size === 0) {
      pendingFrames.clear();
      return;
    }
    const batch = [...pendingFrames.entries()];
    pendingFrames.clear();
    for (const [id, position] of batch) sendingFrames.set(id, position);
    void write('frames', 'widget frames', async () => {
      const frames = await Promise.all(batch.map(async ([id, position]) => ({ widget_id: await resolveId(id), position })));
      const ready = frames.filter((f) => !isLocal(f.widget_id));
      for (let i = 0; i < ready.length; i += MAX_FRAMES_PER_WRITE) {
        await exec('widgets.setFrames', { frames: ready.slice(i, i + MAX_FRAMES_PER_WRITE) });
      }
    }).finally(() => {
      // By value: a widget may have taken its server id meanwhile, and a newer frame of it may be on its way already.
      const sent = new Set(batch.map(([, position]) => position));
      for (const [id, position] of sendingFrames) if (sent.has(position)) sendingFrames.delete(id);
    });
  }

  function queueFrames(frames: ReadonlyArray<{ widget_id: string; position: WidgetPosition }>) {
    if (!online()) return;
    for (const f of frames) pendingFrames.set(f.widget_id, { ...f.position });
    if (framesTimer) clearTimeout(framesTimer);
    framesTimer = setTimeout(flushFrames, framesDelayMs);
  }

  // ---- actions --------------------------------------------------------------

  type WidgetPatch = Pick<
    CommandInput<'widgets.update'>,
    'user_title' | 'config' | 'group_id' | 'show_group_selector' | 'is_visible' | 'is_minimized' | 'position' | 'pre_collapse_position'
  >;
  type GroupPatch = Omit<CommandInput<'groups.update'>, 'group_id'>;

  const api = {
    dashboards: {
      setActive: (id: string) => workspace.setActive(id),
      create(title: string, opts: { description?: string; is_default?: boolean } = {}): string {
        const localId = randomId(LOCAL);
        const t = nowUs();
        workspace.upsertDashboard({ id: localId, title, description: opts.description ?? null, is_default: opts.is_default ?? false, layout: {}, created_ts_us: t, updated_ts_us: t });
        workspace.setActive(localId);
        if (online()) {
          const done = inOrder(localId, () => exec('dashboards.create', { title, ...opts }))
            .then((d) => {
              workspace.renameDashboard(localId, d.id);
              workspace.upsertDashboard(d);
              return d.id;
            })
            .catch((err: unknown) => {
              failed('a new dashboard', err);
              return localId;
            });
          created.set(localId, done);
        }
        return localId;
      },
      update(id: string, patch: { title?: string; description?: string; is_default?: boolean; layout?: Record<string, unknown> }) {
        workspace.doc.update((d) => {
          const dash = d.dashboards.find((x) => x.id === id);
          if (!dash) return;
          if (patch.title !== undefined) dash.title = patch.title;
          if (patch.description !== undefined) dash.description = patch.description;
          if (patch.is_default !== undefined) dash.is_default = patch.is_default;
          if (patch.layout !== undefined) dash.layout = patch.layout;
        });
        return write(id, 'the dashboard', async () => workspace.upsertDashboard(await exec('dashboards.update', { dashboard_id: await resolveId(id), ...patch })));
      },
      /** Deletes with every widget; the caller asked the user first. */
      remove(id: string) {
        workspace.removeDashboard(id);
        return write(id, 'the dashboard removal', async () => exec('dashboards.delete', { dashboard_id: await resolveId(id), confirm: true }));
      },
    },
    widgets: {
      add(dashboardId: string, input: { type: string; position: WidgetPosition; default_title?: string; user_title?: string; group_id?: string; config?: Record<string, unknown>; show_group_selector?: boolean }): string {
        const localId = randomId(LOCAL);
        const t = nowUs();
        workspace.upsertWidget({
          id: localId,
          dashboard_id: dashboardId,
          type: input.type,
          default_title: input.default_title ?? input.type,
          user_title: input.user_title ?? null,
          position: { ...input.position },
          pre_collapse_position: null,
          config: input.config ?? {},
          group_id: input.group_id ?? null,
          show_group_selector: input.show_group_selector ?? true,
          is_visible: true,
          is_minimized: false,
          created_ts_us: t,
          updated_ts_us: t,
        });
        if (online()) {
          const done = inOrder(localId, async () =>
            exec('widgets.add', {
              ...input,
              dashboard_id: await resolveId(dashboardId),
              ...(input.group_id ? { group_id: await resolveId(input.group_id) } : {}),
            }),
          )
            .then((w) => {
              // Frames and configs changed meanwhile follow the widget to its server id and stay on screen.
              remapFrames(localId, w.id);
              workspace.renameWidget(localId, w.id);
              workspace.upsertWidget(withLocalFrame(w));
              return w.id;
            })
            .catch((err: unknown) => {
              failed('a new widget', err);
              return localId;
            });
          created.set(localId, done);
        }
        return localId;
      },
      update(id: string, patch: WidgetPatch) {
        workspace.patchWidget(id, (w) => {
          for (const [k, v] of Object.entries(patch)) if (v !== undefined) (w as unknown as Record<string, unknown>)[k] = v;
        });
        // A frame in this update is newer than one waiting for the batch or on its way: it replaces them.
        const position = patch.position ? { ...patch.position } : null;
        if (position && pendingFrames.has(id)) pendingFrames.set(id, position);
        if (position && sendingFrames.has(id)) sendingFrames.set(id, position);
        const config = patch.config ? { ...patch.config } : null;
        if (config) sendingConfigs.set(id, [...(sendingConfigs.get(id) ?? []), config]);
        return write(id, 'the widget', async () => {
          const group = patch.group_id ? await resolveId(patch.group_id) : patch.group_id;
          workspace.upsertWidget(withLocalFrame(await exec('widgets.update', { widget_id: await resolveId(id), ...patch, ...(group === undefined ? {} : { group_id: group }) })));
        }).finally(() => {
          // By value: the widget may have taken its server id meanwhile; a newer frame stays.
          if (position) for (const [key, frame] of sendingFrames) if (frame === position) sendingFrames.delete(key);
          if (config) {
            for (const [key, list] of sendingConfigs) {
              const rest = list.filter((c) => c !== config);
              if (rest.length === list.length) continue;
              if (rest.length) sendingConfigs.set(key, rest);
              else sendingConfigs.delete(key);
            }
          }
        });
      },
      /** New frames now; the server gets them in one batch after a pause (drag and resize end, raise). */
      setFrames(frames: ReadonlyArray<{ widget_id: string; position: WidgetPosition }>) {
        workspace.setFrames(frames);
        queueFrames(frames);
      },
      /** Above every other widget of its dashboard: the highest z-index + 1. */
      bringToFront(id: string) {
        const position = workspace.raise(id);
        if (position) queueFrames([{ widget_id: id, position }]);
      },
      remove(id: string) {
        workspace.removeWidget(id);
        pendingFrames.delete(id);
        return write(id, 'the widget removal', async () => exec('widgets.remove', { widget_id: await resolveId(id) }));
      },
    },
    groups: {
      select: (id: string) => groups.select(id),
      create(input: Omit<CommandInput<'groups.create'>, never>): string {
        const localId = randomId(LOCAL);
        const t = nowUs();
        groups.upsert({
          id: localId,
          name: input.name,
          color: input.color ?? 'transparent',
          trading_pair: input.trading_pair ?? null,
          account: input.account ?? null,
          exchange: input.exchange ?? null,
          market: input.market ?? null,
          description: input.description ?? null,
          created_ts_us: t,
          updated_ts_us: t,
        });
        if (online()) {
          const done = inOrder(localId, () => exec('groups.create', input))
            .then((g) => {
              groups.rename(localId, g.id);
              groups.upsert(g);
              workspace.doc.update((d) => {
                for (const dash of d.dashboards) for (const w of dash.widgets) if (w.group_id === localId) w.group_id = g.id;
              });
              return g.id;
            })
            .catch((err: unknown) => {
              failed('a new group', err);
              return localId;
            });
          created.set(localId, done);
        }
        return localId;
      },
      update(id: string, patch: GroupPatch) {
        groups.doc.update((d) => {
          const g = d.groups.find((x) => x.id === id);
          if (!g) return;
          for (const [k, v] of Object.entries(patch)) if (v !== undefined) (g as unknown as Record<string, unknown>)[k] = v;
        });
        return write(id, 'the group', async () => groups.upsert(await exec('groups.update', { group_id: await resolveId(id), ...patch })));
      },
      remove(id: string) {
        groups.remove(id);
        workspace.doc.update((d) => {
          for (const dash of d.dashboards) for (const w of dash.widgets) if (w.group_id === id) w.group_id = null;
        });
        return write(id, 'the group removal', async () => exec('groups.delete', { group_id: await resolveId(id) }));
      },
    },
    settings: {
      /** One user setting; null removes it. */
      set(key: string, value: unknown) {
        const user = owner();
        if (user) userSettings.set(user, key, value);
        return write(`setting:${key}`, `the setting ${key}`, async (): Promise<void> => {
          if (value === null || value === undefined) await exec('settings.delete', { key });
          else await exec('settings.set', { key, value });
        });
      },
    },
  };

  return {
    ...api,
    hydrate,
    synced,
    accounts,
    accountsOwner,
    /** The key sources that did not give their accounts, such as a locked vault (contract 1.21.0); null until the accounts were read. */
    accountsUnavailable,
    /** Reads the exchange accounts again: after one was added or removed (accounts.create, accounts.remove). Only the latest read is applied. */
    reloadAccounts: async () => {
      const owner = deps.identity?.(stream.ready() ? stream.authToken() : target.token()) ?? null;
      const seq = ++accountsRead;
      const r = await exec('accounts.list', {});
      if (seq !== accountsRead) return;
      setAccounts(r.accounts);
      setAccountsUnavailable(r.unavailable ?? []);
      setAccountsOwner(owner);
    },
    /** Puts an account the server just added or changed into the list at once; a changed one keeps its place. */
    upsertAccount: (a: ExchangeAccount) => setAccounts((list) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a])),
    /** Takes an account the server just removed off the list at once. */
    dropAccount: (id: string) => setAccounts((list) => list.filter((x) => x.id !== id)),
    /** Active conditional orders the server keeps (take profit, stop loss, trailing stop, stop entries). */
    conditionals,
    /** Called for every change of a conditional order (fired, failed, canceled); returns the unsubscribe. */
    onConditional: (fn: (o: ConditionalOrder) => void) => {
      conditionalListeners.add(fn);
      return () => conditionalListeners.delete(fn);
    },
    reloadConditionals: loadConditionals,
    /** Puts an order the server answered with into the list (a cancel over HTTP, where no change event follows). */
    applyConditional: (o: ConditionalOrder) => {
      duringLoad?.push(o);
      setConditionals((list) => upsertConditional(list, o));
    },
    /** Orders an agent proposed, waiting for the owner's Confirm or Reject. */
    proposals,
    dismissProposal: (id: string) => {
      holding.delete(id);
      dropProposal(id);
    },
    /** The card answering a proposal keeps it until it has shown the result. */
    holdProposal: (id: string, on: boolean) => {
      if (on) holding.add(id);
      else holding.delete(id);
    },
    /** A read command of the catalog (market lists, account data), over the stream when it is open, else HTTP. */
    query: <N extends CommandName>(name: N, input: CommandInput<N>): Promise<CommandOutput<N>> => exec(name, input),
    /** The answer to ui.getState, for tests. */
    uiState,
    /** The answer to ui.getFocus: the agent column shows it. Everything in it is reactive but the chart's range, which is read at the call. */
    focus: focusState,
    /** A chart on screen tells what it shows, in ms, when asked; returns the unregister. */
    registerChart: (widgetId: () => string, view: () => readonly [number, number] | null) => {
      const chart = { widgetId, view };
      charts.add(chart);
      return () => void charts.delete(chart);
    },
    start() {
      offs.push(
        stream.on('hello', () => {
          lastRev = 0; // the server's counter may have restarted
        }),
        stream.on('authenticated', () => {
          proposalsFor(stream.userId());
          void loadConditionals();
          void hydrate().catch(() => undefined);
        }),
        // A renewed sign-in lasts longer, and so do the orders that need it.
        stream.onRenewed(() => void loadConditionals()),
        stream.on('state:changed', (m) => onStateChanged(m.event)),
        stream.on('ui:command', (m) => {
          const r = handleUiCommand(m.type, m.payload);
          stream.send({ op: 'ui:result', command_id: m.command_id, ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.data === undefined ? {} : { data: r.data }) });
        }),
      );
    },
    stop() {
      for (const off of offs.splice(0)) off();
      if (framesTimer) clearTimeout(framesTimer);
      framesTimer = null;
    },
    /** Waits for every write in flight (tests, sign-out). */
    async settle(): Promise<void> {
      if (framesTimer) {
        clearTimeout(framesTimer);
        flushFrames();
      }
      while (chains.size) await Promise.all(chains.values());
    },
  };
}

export type { Group, Widget };

/** What the user looks at, as ui.getFocus answers it. */
export type Focus = ReturnType<Bus['focus']>;

/** An order proposal as the page holds it (orders.propose). */
export interface ProposalView {
  proposal_id: string;
  status: string;
  expires_ts_us: number;
  note: string | null;
  order: {
    account_id: string;
    exchange: string;
    market: string;
    symbol: string;
    side: 'buy' | 'sell';
    type: 'limit' | 'market';
    amount: number;
    price?: number;
    reduce_only?: boolean;
    post_only?: boolean;
    time_in_force?: string;
    /** Kept by the exchange as a trigger order, and an attached take profit and stop loss (contract 1.9.0). */
    trigger_price?: number;
    trigger_when?: 'above' | 'below';
    /** The leverage of the order, where the exchange takes it with each one (1.29.0). */
    leverage?: number;
    /** Margin mode and loan choice for `market: 'margin'` proposals (contract 1.34.0). */
    margin_mode?: MarginMode;
    loan?: MarginLoan;
    take_profit?: { trigger_price: number };
    stop_loss?: { trigger_price: number };
  };
  /** The order the exchange accepted (placed), when known. */
  placed?: Order | null;
}

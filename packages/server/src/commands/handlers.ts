import { BUILTIN_WIDGET_TYPES } from '@profitmaker/types';
import type { CommandArgs, CommandName, CommandOutput, UiResult, Widget, WidgetPosition } from '@profitmaker/types/contract';
import { ContractError, marketRegistry } from '../market';
import { checkOrderLeverage } from '../market/leverage';
import { accountQueries, marketQueries, tradeQueries } from '../market/queries';
import { isMarginMarket, marginOrderParams, refuseMarginConditional } from '../providers/marginOrders';
import { runtimeInfo } from '../routes/runtime';
import { broadcastUiCommand, dispatchUiCommand } from '../services/uiCommands';
import { claim, createProposal, getProposal, onProposalSettled, settle, view, waitFor } from '../services/proposals';
import { newsSources, searchNews } from '../services/news';
import { listSignals } from '../services/signals';
import { assetFeedKey, assetFeedMentions, removeAssetFeedKey, setAssetFeedKey } from '../services/assetfeed';
import { MAX_ACTIVE_CONDITIONAL, closesWhen, levelAtDistance } from '@profitmaker/types/contract';
import { repos, type WidgetPatch } from '../db';
import { accountRequestForOwner, NEEDS_OWN_SIGN_IN, ownerOf } from '../market/queries';
import { accountGrants, createAccount, isAttended, keySourcesFor, removeAccount, revokeAccount, revokeStanding, shareAccount, updateAccount } from '../keys/registry';
import { KeyError, ownerKey, type KeyOwner } from '../keys/types';
import { emitStateChanged } from '../services/stateEvents';
import { conditionalEngine, toConditionalOrder } from '../services/conditional';
import { heldSignIns } from '../services/heldSignIns';
import { endGrant, grantForOrder } from '../services/standingGrants';
import * as state from '../services/terminalState';
import type { Actor } from '../services/terminalState';
import { internalJson, type CallerHeaders } from './internal';
import { fromPosition, toDashboard, toGroup, toWidget } from './mappers';

export interface CommandContext {
  /** The request that carried the command (headers for SSO account reads). */
  request: Request;
  caller: CallerHeaders;
  userId: string;
}

type Handler<N extends CommandName> = (
  ctx: CommandContext,
  input: CommandArgs<N>,
) => Promise<{ value: CommandOutput<N>; provider?: string }>;

/** One handler per catalog command; a missing one is a type error. */
export type CommandHandlers = { [N in CommandName]: Handler<N> };

const enc = encodeURIComponent;
type Row = Record<string, unknown>;

/** Only the fields that were given: a present key is a change, and null clears. */
function given<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const actor = (ctx: CommandContext): Actor => ({ userId: ctx.userId, clientId: ctx.caller.clientId });

async function ui(ctx: CommandContext, type: string, payload: unknown): Promise<{ value: UiResult }> {
  const r = await dispatchUiCommand({ userId: ctx.userId, type, payload });
  if (!r.ok) {
    if (r.error?.includes('No UI client')) throw ContractError.of('NO_UI_CLIENT', 'No terminal page is connected. Open the terminal and try again.');
    if (r.error?.includes('timed out')) throw ContractError.of('TIMEOUT', 'The terminal page did not answer in time.');
    throw ContractError.of('BAD_REQUEST', r.error ?? 'The terminal page refused the command.');
  }
  return { value: { ok: true, command_id: r.id, ...(r.data === undefined ? {} : { data: r.data }) } };
}

async function patchWidget(ctx: CommandContext, widgetId: string, patch: WidgetPatch): Promise<{ value: Widget }> {
  return { value: toWidget(await state.updateWidget(actor(ctx), widgetId, patch)) };
}

/** Change a part of a widget's frame, keeping the rest of it. */
async function reframe(ctx: CommandContext, widgetId: string, change: Partial<WidgetPosition>): Promise<{ value: Widget }> {
  const current = toWidget(await state.getWidget(actor(ctx), widgetId));
  return patchWidget(ctx, widgetId, { position: fromPosition({ ...current.position, ...change }) });
}

async function moduleLifecycle(ctx: CommandContext, path: string, body: unknown) {
  const result = await internalJson(ctx.caller, 'POST', path, body, { operator: true });
  return { value: { ok: true as const, result } };
}

function routedToCcxt(order: { exchange: string; provider?: string }): boolean {
  const [provider] = marketRegistry.candidates({
    exchange: order.exchange,
    market: 'margin',
    dataType: 'orders',
    ...(order.provider ? { provider: order.provider } : {}),
  });
  return provider?.id === 'ccxt';
}

/** Refuses margin conditional orders up front when ccxt would place them (#468, #494). */
function checkMarginConditionalSupport(order: { exchange: string; market?: string; provider?: string }): void {
  if (!isMarginMarket(order.market)) return;
  if (routedToCcxt(order)) refuseMarginConditional(order.exchange);
}

/** Validates margin proposals up front when ccxt would place them (#468, #494). */
function checkMarginProposalSupport(order: {
  exchange: string;
  market?: string;
  provider?: string;
  margin_mode?: string;
  loan?: string;
  reduce_only?: boolean;
  trigger_price?: number;
  take_profit?: unknown;
  stop_loss?: unknown;
}): void {
  if (!isMarginMarket(order.market)) return;
  if (!routedToCcxt(order)) return;
  marginOrderParams('place', undefined, order.exchange, {
    ...(order.margin_mode ? { marginMode: order.margin_mode } : {}),
    ...(order.loan !== undefined ? { marginLoan: order.loan } : {}),
    ...(order.reduce_only ? { reduceOnly: true } : {}),
    ...(order.trigger_price !== undefined ? { triggerPrice: order.trigger_price } : {}),
    ...(order.take_profit ? { takeProfit: order.take_profit } : {}),
    ...(order.stop_loss ? { stopLoss: order.stop_loss } : {}),
  });
}

/** One change of the caller's exchange accounts. A key source's refusal names no key; anything else is reported without the input. */
async function withAccounts<T>(ctx: CommandContext, failed: string, run: (owner: KeyOwner) => Promise<T>): Promise<{ value: T }> {
  const owner = await ownerOf(ctx.request);
  if (!owner) throw ContractError.of('UNAUTHORIZED', 'exchange accounts are managed from the terminal page');
  try {
    return { value: await run(owner) };
  } catch (error) {
    if (error instanceof KeyError) throw ContractError.of(error.code, error.message);
    throw ContractError.of('UPSTREAM_UNAVAILABLE', `the key source ${failed}`);
  }
}

export const handlers: CommandHandlers = {
  'dashboards.list': async (ctx) => ({ value: { dashboards: (await state.listDashboards(actor(ctx))).map(toDashboard) } }),
  'dashboards.get': async (ctx, i) => {
    const { dashboard, widgets } = await state.getDashboard(actor(ctx), i.dashboard_id);
    return { value: { ...toDashboard(dashboard), widgets: widgets.map(toWidget) } };
  },
  'dashboards.create': async (ctx, i) => {
    const row = await state.createDashboard(actor(ctx), { title: i.title, ...given({ description: i.description, isDefault: i.is_default }) });
    return { value: toDashboard(row) };
  },
  'dashboards.update': async (ctx, i) => {
    const patch = given({ title: i.title, description: i.description, isDefault: i.is_default, layout: i.layout });
    return { value: toDashboard(await state.updateDashboard(actor(ctx), i.dashboard_id, patch)) };
  },
  'dashboards.delete': async (ctx, i) => {
    if (i.confirm !== true) throw ContractError.of('BAD_REQUEST', 'dashboards.delete needs confirm: true after the user agreed');
    await state.deleteDashboard(actor(ctx), i.dashboard_id);
    return { value: { deleted: i.dashboard_id } };
  },
  'dashboards.setActive': (ctx, i) => ui(ctx, 'set_active_dashboard', { dashboardId: i.dashboard_id }),

  'widgets.listTypes': async (ctx) => {
    const modules: Array<{ type: string; module_id: string; title?: string }> = [];
    try {
      const r = await internalJson<{ modules?: Row[]; data?: Row[] }>(ctx.caller, 'GET', '/api/modules');
      for (const m of (r.modules ?? r.data ?? []) as any[]) {
        const widgets = m?.manifest?.frontend?.widgets ?? m?.frontend?.widgets ?? [];
        const moduleId = String(m?.id ?? m?.manifest?.id ?? '');
        for (const w of widgets) {
          if (typeof w?.type === 'string' && moduleId) modules.push({ type: w.type, module_id: moduleId, ...(typeof w.title === 'string' ? { title: w.title } : {}) });
        }
      }
    } catch {
      // The module list is optional; built-in types are always there.
    }
    return { value: { builtin: [...BUILTIN_WIDGET_TYPES], modules } };
  },
  'widgets.list': async (ctx, i) => ({ value: { widgets: (await state.listWidgets(actor(ctx), i.dashboard_id)).map(toWidget) } }),
  'widgets.add': async (ctx, i) => {
    const row = await state.addWidget(actor(ctx), {
      dashboardId: i.dashboard_id,
      type: i.type,
      position: fromPosition(i.position),
      ...given({
        defaultTitle: i.default_title,
        userTitle: i.user_title,
        groupId: i.group_id,
        config: i.config,
        showGroupSelector: i.show_group_selector,
        isVisible: i.is_visible,
      }),
    });
    return { value: toWidget(row) };
  },
  'widgets.update': (ctx, i) =>
    patchWidget(
      ctx,
      i.widget_id,
      given({
        userTitle: i.user_title,
        config: i.config,
        groupId: i.group_id,
        showGroupSelector: i.show_group_selector,
        isVisible: i.is_visible,
        isMinimized: i.is_minimized,
        position: i.position === undefined ? undefined : fromPosition(i.position),
        preCollapsePosition:
          i.pre_collapse_position === undefined ? undefined : i.pre_collapse_position === null ? null : fromPosition(i.pre_collapse_position),
      }),
    ),
  'widgets.move': (ctx, i) => reframe(ctx, i.widget_id, { x: i.x, y: i.y }),
  'widgets.resize': (ctx, i) => reframe(ctx, i.widget_id, { width: i.width, height: i.height }),
  'widgets.setFrames': async (ctx, i) => {
    const rows = await state.setWidgetFrames(actor(ctx), i.frames.map((f) => ({ id: f.widget_id, position: fromPosition(f.position) })));
    return { value: { widgets: rows.map(toWidget) } };
  },
  'widgets.rename': (ctx, i) => patchWidget(ctx, i.widget_id, { userTitle: i.title }),
  'widgets.duplicate': async (ctx, i) => {
    const w = toWidget(await state.getWidget(actor(ctx), i.widget_id));
    // A collapsed widget sits in the strip: copy the frame it had before, not the strip slot.
    const frame = w.is_minimized && w.pre_collapse_position ? w.pre_collapse_position : w.position;
    const row = await state.addWidget(actor(ctx), {
      dashboardId: w.dashboard_id,
      type: w.type,
      position: fromPosition({ ...frame, x: frame.x + 24, y: frame.y + 24 }),
      defaultTitle: w.default_title,
      userTitle: w.user_title,
      groupId: w.group_id,
      config: w.config,
      showGroupSelector: w.show_group_selector,
      isVisible: true,
    });
    return { value: toWidget(row) };
  },
  'widgets.remove': async (ctx, i) => {
    await state.removeWidget(actor(ctx), i.widget_id);
    return { value: { deleted: i.widget_id } };
  },

  'groups.list': async (ctx) => ({ value: { groups: (await state.listGroups(actor(ctx))).map(toGroup) } }),
  'groups.create': async (ctx, i) => {
    const row = await state.createGroup(actor(ctx), {
      name: i.name,
      ...given({
        color: i.color,
        tradingPair: i.trading_pair,
        exchange: i.exchange,
        market: i.market,
        account: i.account,
        description: i.description,
      }),
    });
    return { value: toGroup(row) };
  },
  'groups.update': async (ctx, i) => {
    const patch = given({
      name: i.name,
      color: i.color,
      description: i.description,
      tradingPair: i.trading_pair,
      exchange: i.exchange,
      market: i.market,
      account: i.account,
    });
    return { value: toGroup(await state.updateGroup(actor(ctx), i.group_id, patch)) };
  },
  'groups.setContext': async (ctx, i) => {
    const patch = given({ tradingPair: i.trading_pair, exchange: i.exchange, market: i.market, account: i.account });
    return { value: toGroup(await state.updateGroup(actor(ctx), i.group_id, patch)) };
  },
  'groups.assignWidget': (ctx, i) => patchWidget(ctx, i.widget_id, { groupId: i.group_id }),
  'groups.delete': async (ctx, i) => {
    await state.deleteGroup(actor(ctx), i.group_id);
    return { value: { deleted: i.group_id } };
  },

  'market.exchanges': () => marketQueries.exchanges(),
  'market.symbols': (_ctx, i) => marketQueries.symbols(i),
  'market.info': (_ctx, i) => marketQueries.info(i),
  'market.ticker': (_ctx, i) => marketQueries.ticker(i),
  'market.orderbook': (_ctx, i) => marketQueries.orderbook(i),
  'market.trades': (_ctx, i) => marketQueries.trades(i),
  'market.footprint': (_ctx, i) => marketQueries.footprint(i),
  'market.candles': (_ctx, i) => marketQueries.candles(i),
  'market.futuresStats': (_ctx, i) => marketQueries.futuresStats(i),

  'news.search': async (_ctx, i) => ({ value: await searchNews(i) }),
  'news.sources': async () => ({ value: await newsSources() }),
  'signals.list': async (ctx, i) => ({ value: await listSignals(ctx.request, i) }),
  'assetfeed.mentions': async (ctx, i) => ({ value: await assetFeedMentions(ctx.userId, i) }),
  'assetfeed.key': async (ctx) => ({ value: await assetFeedKey(ctx.userId) }),
  'assetfeed.setKey': async (ctx, i) => ({ value: await setAssetFeedKey(ctx.userId, i) }),
  'assetfeed.removeKey': async (ctx) => ({ value: await removeAssetFeedKey(ctx.userId) }),

  'accounts.list': (ctx) => accountQueries.list(ctx.request),
  'accounts.sources': async (ctx) => ({ value: { sources: keySourcesFor(await ownerOf(ctx.request)) } }),
  'accounts.create': async (ctx, i) =>
    withAccounts(ctx, 'did not keep the account', (owner) =>
      createAccount(owner, i.source, {
        exchange: i.exchange,
        label: i.label ?? null,
        apiKey: i.api_key,
        secret: i.secret,
        ...(i.password ? { password: i.password } : {}),
        ...(i.sub_account ? { subAccount: i.sub_account } : {}),
        readOnly: i.read_only,
      }),
    ),
  'accounts.update': async (ctx, i) => {
    if ((i.api_key === undefined) !== (i.secret === undefined)) throw ContractError.of('BAD_REQUEST', 'a new API key needs its secret, and a new secret its key');
    return withAccounts(ctx, 'did not change the account', (owner) =>
      updateAccount(owner, i.account_id, {
        ...(i.label === undefined ? {} : { label: i.label }),
        ...(i.api_key !== undefined && i.secret !== undefined ? { keys: { apiKey: i.api_key, secret: i.secret } } : {}),
        ...(i.password === undefined ? {} : { password: i.password }),
        ...(i.sub_account === undefined ? {} : { subAccount: i.sub_account }),
        ...(i.read_only === undefined ? {} : { readOnly: i.read_only }),
        ...(i.read_key === undefined ? {} : { readKey: i.read_key && { apiKey: i.read_key.api_key, secret: i.read_key.secret, ...(i.read_key.password ? { password: i.read_key.password } : {}) } }),
      }),
    );
  },
  'accounts.remove': async (ctx, i) =>
    withAccounts(ctx, 'did not remove the account', async (owner) => {
      await removeAccount(owner, i.account_id);
      return { account_id: i.account_id };
    }),
  'accounts.grants': async (ctx, i) =>
    withAccounts(ctx, 'did not say who has access', async (owner) => ({ account_id: i.account_id, grants: await accountGrants(owner, i.account_id) })),
  'accounts.share': async (ctx, i) =>
    withAccounts(ctx, 'did not share the account', async (owner) => ({ account_id: i.account_id, grant: await shareAccount(owner, i.account_id, i.email, i.access_level) })),
  'accounts.revoke': async (ctx, i) =>
    withAccounts(ctx, 'did not end the access', async (owner) => {
      await revokeAccount(owner, i.account_id, i.grant_id);
      return { account_id: i.account_id, grant_id: i.grant_id };
    }),
  'account.balances': (ctx, i) => accountQueries.balances(ctx.request, i),
  'account.orders': (ctx, i) => accountQueries.orders(ctx.request, i),
  'account.positions': (ctx, i) => accountQueries.positions(ctx.request, i),
  'account.myTrades': (ctx, i) => accountQueries.myTrades(ctx.request, i),
  'account.ledger': (ctx, i) => accountQueries.ledger(ctx.request, i),
  'account.leverageMarkets': (ctx, i) => accountQueries.leverageMarkets(ctx.request, i),
  'account.leverages': (ctx, i) => accountQueries.leverages(ctx.request, i),
  'account.transferWallets': (ctx, i) => accountQueries.transferWallets(ctx.request, i),
  'account.transferBalances': (ctx, i) => accountQueries.transferBalances(ctx.request, i),
  'account.setLeverage': (ctx, i) => tradeQueries.setLeverage(ctx.request, i),
  'account.transfer': (ctx, i) => tradeQueries.transfer(ctx.request, i),
  'orders.place': (ctx, i) => tradeQueries.place(ctx.request, i),
  'conditional.create': async (ctx, i) => {
    const owner = await ownerOf(ctx.request);
    if (!owner) throw ContractError.of('UNAUTHORIZED', NEEDS_OWN_SIGN_IN);
    if (isAttended(i.account_id)) {
      throw ContractError.of('NOT_SUPPORTED', 'KeyBook asks you before it gives the keys of this account, so the server cannot place an order with them later. Use a stop or take profit that the exchange keeps');
    }
    checkOrderLeverage(i);
    checkMarginConditionalSupport(i);
    if ((await repos.conditional.countActive(ctx.userId)) >= MAX_ACTIVE_CONDITIONAL) {
      throw ContractError.of('CONFLICT', `at most ${MAX_ACTIVE_CONDITIONAL} active conditional orders; cancel some first`);
    }
    // The keys with trade access now: a read-only account is refused before anything is kept.
    await accountRequestForOwner(owner, i, 'trade');
    // Leave to place it with the owner signed out, when they asked for that: refused, there is no order.
    const grant = await grantForOrder(owner, i.account_id, i.without_sign_in_us);
    // With steps the row starts at the first distance; the engine moves it on (services/conditional.ts).
    const first = i.steps?.[0]?.percent;
    const fromEntry = first !== undefined && (i.kind === 'take_profit' || i.kind === 'stop_loss') ? { when: closesWhen(i.kind, i.side), level: levelAtDistance(i.kind, i.side, i.entry_price!, first) } : null;
    const order: Parameters<typeof repos.conditional.create>[0] = {
      userId: ctx.userId,
      ssoUserId: ownerKey(owner),
      accountId: i.account_id,
      exchange: i.exchange,
      market: i.market,
      symbol: i.symbol,
      side: i.side,
      amount: i.amount,
      kind: i.kind,
      // A trailing stop's direction follows its side: a sell trails below the best price.
      when: i.kind === 'trailing_stop' ? (i.side === 'sell' ? 'below' : 'above') : (fromEntry?.when ?? i.when!),
      triggerPrice: i.kind === 'trailing_stop' ? null : (fromEntry?.level ?? i.trigger_price ?? null),
      trailPercent: i.kind === 'trailing_stop' ? (first ?? i.trail_percent ?? null) : null,
      trailAmount: i.kind === 'trailing_stop' ? (i.trail_amount ?? null) : null,
      peakPrice: null,
      orderType: i.order_type,
      limitPrice: i.order_type === 'limit' ? (i.limit_price ?? null) : null,
      reduceOnly: i.reduce_only,
      ocoGroup: i.oco_group ?? null,
      grantId: grant?.id ?? null,
      grantUntilUs: grant?.untilUs ?? null,
      steps: i.steps ?? null,
      entryPrice: fromEntry ? i.entry_price! : null,
      leverage: i.leverage ?? null,
    };
    const row = await repos.conditional.create(order).catch(async (error: unknown) => {
      // No order, so no permission either.
      if (grant) await revokeStanding(i.account_id, grant.id).catch(() => undefined);
      throw error;
    });
    // Legs of one group are created one by one: a leg must not stay armed once a sibling was placed.
    // Checked after the insert: a sibling placed meanwhile either cancels this row with its group or is seen here.
    // A sibling still being placed (triggered) is left alone: if it fails, this leg must keep guarding.
    let placedSibling = false;
    if (row.ocoGroup) {
      try {
        placedSibling = (await repos.conditional.list(ctx.userId, true)).some((r) => r.ocoGroup === row.ocoGroup && r.id !== row.id && r.status === 'placed');
      } catch {
        placedSibling = false; // Unknown: keep the leg watched, as any other; its group still cancels it on a fire.
      }
    }
    if (placedSibling) {
      const canceled = await repos.conditional.cancel(ctx.userId, row.id).catch(() => null);
      // Not canceled (a database error): it stays watched, so it is never active and unwatched.
      if (!canceled) conditionalEngine()?.add(row);
      else void endGrant(repos.conditional, canceled);
      throw ContractError.of('CONFLICT', 'another order of its group was already placed');
    }
    conditionalEngine()?.add(row);
    // This request's token was checked before the order was there to hold it for.
    if (owner.kind === 'sso' && owner.bearer) heldSignIns.offer(owner.ssoUserId, owner.bearer);
    const value = toConditionalOrder(row);
    emitStateChanged({ userId: ctx.userId, domain: 'conditional_order', action: 'created', id: row.id, data: value });
    return { value };
  },
  'conditional.list': async (ctx, i) => ({ value: { orders: (await repos.conditional.list(ctx.userId, i.status === 'all')).map(toConditionalOrder) } }),
  'conditional.cancel': async (ctx, i) => {
    const row = await repos.conditional.cancel(ctx.userId, i.id);
    if (!row) {
      const mine = (await repos.conditional.list(ctx.userId, true)).find((r) => r.id === i.id);
      if (!mine) throw ContractError.of('NOT_FOUND', `no conditional order ${i.id}`);
      throw ContractError.of('BAD_REQUEST', `the conditional order is already ${mine.status}`);
    }
    conditionalEngine()?.remove(row.id);
    void endGrant(repos.conditional, row);
    const value = toConditionalOrder(row);
    emitStateChanged({ userId: ctx.userId, domain: 'conditional_order', action: 'updated', id: row.id, data: value });
    return { value };
  },
  'orders.propose': async (ctx, i) => {
    const { note, wait_s, ...order } = i;
    checkOrderLeverage(order);
    checkMarginProposalSupport(order);
    const p = createProposal(ctx.userId, order, note ?? null);
    // The open pages show it; the first page's acknowledgement says it is on screen.
    const shown = await dispatchUiCommand({ userId: ctx.userId, type: 'propose_order', payload: { ...view(p), order, note: p.note } });
    if (!shown.ok) {
      // The page may have answered on a new socket (a lost acknowledgement): a Confirm already under way settles it.
      if (p.status !== 'pending') return { value: view(wait_s > 0 ? await waitFor(p, wait_s * 1000) : p) };
      settle(p, 'failed', null, 'no terminal page showed it');
      if (shown.error?.includes('No UI client')) throw ContractError.of('NO_UI_CLIENT', 'No terminal page is connected. Open the terminal and try again.');
      throw ContractError.of('TIMEOUT', 'The terminal page did not show the proposal in time.');
    }
    return { value: view(wait_s > 0 ? await waitFor(p, wait_s * 1000) : p) };
  },
  'orders.confirmProposal': async (ctx, i) => {
    const p = getProposal(i.proposal_id, ctx.userId);
    if (!p) throw ContractError.of('NOT_FOUND', `no proposal ${i.proposal_id}`);
    // Exactly once: a second Confirm (another tab) finds it no longer pending.
    if (!claim(p)) throw ContractError.of('BAD_REQUEST', `the proposal is already ${p.status === 'placing' ? 'being placed' : p.status}`);
    try {
      const placed = await tradeQueries.place(ctx.request, p.input as Parameters<typeof tradeQueries.place>[1]);
      settle(p, 'placed', placed.value);
    } catch (err) {
      settle(p, 'failed', null, err instanceof Error ? err.message : String(err));
    }
    return { value: view(p) };
  },
  'orders.rejectProposal': async (ctx, i) => {
    const p = getProposal(i.proposal_id, ctx.userId);
    if (!p) throw ContractError.of('NOT_FOUND', `no proposal ${i.proposal_id}`);
    if (p.status !== 'pending') throw ContractError.of('BAD_REQUEST', `the proposal is already ${p.status === 'placing' ? 'being placed' : p.status}`);
    settle(p, 'rejected', null, 'the owner rejected it');
    return { value: view(p) };
  },
  'orders.cancel': (ctx, i) => tradeQueries.cancel(ctx.request, i),
  'orders.cancelAll': (ctx, i) => tradeQueries.cancelAll(ctx.request, i),

  'settings.list': async (ctx) => ({ value: { settings: await state.listSettings(actor(ctx)) } }),
  'settings.get': async (ctx, i) => ({ value: { key: i.key, value: await state.getSetting(actor(ctx), i.key) } }),
  'settings.set': async (ctx, i) => {
    await state.setSetting(actor(ctx), i.key, i.value);
    return { value: { key: i.key, value: i.value } };
  },
  'settings.delete': async (ctx, i) => {
    await state.deleteSetting(actor(ctx), i.key);
    return { value: { deleted: i.key } };
  },

  'providers.list': async () => ({ value: { providers: marketRegistry.info() } }),
  'modules.search': async (ctx, i) => {
    const r = await internalJson<{ results?: unknown[] }>(ctx.caller, 'GET', `/api/modules/search?q=${enc(i.query)}`);
    const results = (r.results ?? []).flatMap((x) => {
      const m = x as Row;
      if (typeof m.name !== 'string' || typeof m.version !== 'string') return [];
      return [
        {
          name: m.name,
          version: m.version,
          ...(typeof m.description === 'string' ? { description: m.description } : {}),
          ...(Array.isArray(m.keywords) ? { keywords: m.keywords.filter((k): k is string => typeof k === 'string') } : {}),
          ...(m.source === 'catalog' || m.source === 'npm' ? { source: m.source as 'catalog' | 'npm' } : {}),
        },
      ];
    });
    return { value: { results } };
  },
  'modules.install': (ctx, i) => moduleLifecycle(ctx, '/api/modules/install', given({ name: i.name, version: i.version, url: i.url })),
  'modules.enable': (ctx, i) => moduleLifecycle(ctx, `/api/modules/${enc(i.id)}/enable`, {}),
  'modules.disable': (ctx, i) => moduleLifecycle(ctx, `/api/modules/${enc(i.id)}/disable`, {}),
  'runtime.info': async () => ({ value: runtimeInfo() }),

  'ui.getState': (ctx) => ui(ctx, 'get_ui_state', {}),
  'ui.bringWidgetToFront': (ctx, i) => ui(ctx, 'bring_widget_to_front', { dashboardId: i.dashboard_id, widgetId: i.widget_id }),
  'ui.setWidgetSettings': (ctx, i) => ui(ctx, 'set_widget_settings', { widgetId: i.widget_id, widgetType: i.widget_type, settings: i.settings }),
  'ui.collapseWidget': (ctx, i) => ui(ctx, 'collapse_widget', { widgetId: i.widget_id }),
  'ui.expandWidget': (ctx, i) => ui(ctx, 'expand_widget', { widgetId: i.widget_id }),
  'ui.getFocus': (ctx) => ui(ctx, 'get_focus', {}),
};

// Every settled proposal closes its dialog in the user's other pages.
onProposalSettled((p) => broadcastUiCommand(p.userId, 'proposal_settled', { proposal_id: p.id, status: p.status }));
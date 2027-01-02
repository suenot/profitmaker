import type { DashboardWithWidgets, Group, Market, WidgetPosition } from '@profitmaker/types/contract';
import { GroupColors } from '@profitmaker/types/group-colors';
import { MIN_HEIGHT, MIN_WIDTH } from '@profitmaker/wm-core';
import { transparentOf } from '../state/groups';
import type { NotificationType } from '../state/notifications';
import type { Bus } from '../sync/bus';
import { widgetInfo } from '../widgets/catalog';
import { MARKETS } from '../windows/instruments';

export const MAX_OPEN_LINK_EXCHANGES = 6;
export const MAX_OPEN_LINK_SEARCH_LENGTH = 1024;
export const MAX_OPEN_LINK_PAIR_LENGTH = 64;
export const MAX_OPEN_LINK_EXCHANGE_LENGTH = 64;
export const MAX_OPEN_LINK_EXCHANGES_PARAM_LENGTH = 400;
export const MAX_OPEN_LINK_MARKET_LENGTH = 32;

const ALLOWED_VALUE_RE = /^[A-Za-z0-9._\-:/]+$/;
const BAR_HEIGHT = 86;
const GRID_PAD = 12;
const GRID_GAP = 12;
const INNER_GAP = 8;
const CHART_SHARE = 0.62;

export interface OpenLink {
  pair: string;
  exchanges: string[];
  market: Market;
}

export type ParseOpenLinkResult = { ok: true; value: OpenLink } | { ok: false; error: string } | null;

export interface PairWidgetFrames {
  chart: WidgetPosition;
  orderbook: WidgetPosition;
}

export interface OpenLinkDeps {
  bus: Pick<Bus, 'query' | 'dashboards' | 'groups' | 'widgets'>;
  notify: (n: { type: NotificationType; title: string; message?: string; persistent?: boolean }) => void;
  viewport: () => { width: number; height: number };
  replaceUrl: (url: string) => void;
  pathname?: string;
  hash?: string;
  alive?: () => boolean;
}

export interface OpenLinkResult {
  created: boolean;
  dashboardId?: string;
  opened: Array<{ exchange: string; symbol: string }>;
  errors: string[];
}

function isMarket(value: string): value is Market {
  return (MARKETS as readonly string[]).includes(value);
}

/**
 * Parses a link query string (?pair=ETH/BTC&exchanges=binance,kucoin&market=spot).
 * Returns null when none of pair, exchanges or market is present, so unrelated
 * query parameters are ignored.
 */
export function parseOpenLink(search: string): ParseOpenLinkResult {
  if (!search || search === '?') return null;
  if (search.length > MAX_OPEN_LINK_SEARCH_LENGTH) {
    // Only refuse when it looks like an open-link query or exceeds safe bounds for a link.
    if (/(?:^|[?&])(pair|exchanges|market)=/i.test(search)) {
      return { ok: false, error: 'The link query is too long.' };
    }
    return null;
  }

  const params = new URLSearchParams(search);
  const hasAny = params.has('pair') || params.has('exchanges') || params.has('market');
  if (!hasAny) return null;

  const rawPair = (params.get('pair') ?? '').trim();
  if (!rawPair) {
    return { ok: false, error: 'The link is missing a trading pair (pair=BASE/QUOTE).' };
  }
  if (rawPair.length > MAX_OPEN_LINK_PAIR_LENGTH) {
    return { ok: false, error: 'The pair value is too long.' };
  }
  if (!ALLOWED_VALUE_RE.test(rawPair)) {
    return { ok: false, error: 'Invalid characters in pair.' };
  }
  const slash = rawPair.indexOf('/');
  if (slash <= 0 || slash === rawPair.length - 1 || rawPair.lastIndexOf('/') !== slash) {
    return { ok: false, error: 'Invalid pair format (use BASE/QUOTE).' };
  }

  const rawExchanges = (params.get('exchanges') ?? '').trim();
  if (!rawExchanges) {
    return { ok: false, error: 'The link is missing exchanges (exchanges=binance,kucoin).' };
  }
  if (rawExchanges.length > MAX_OPEN_LINK_EXCHANGES_PARAM_LENGTH) {
    return { ok: false, error: 'The exchanges value is too long.' };
  }

  const exchanges: string[] = [];
  const seen = new Set<string>();
  for (const part of rawExchanges.split(',')) {
    const id = part.trim().toLowerCase();
    if (!id) continue;
    if (id.length > MAX_OPEN_LINK_EXCHANGE_LENGTH) {
      return { ok: false, error: 'An exchange id in the link is too long.' };
    }
    if (!ALLOWED_VALUE_RE.test(id)) {
      return { ok: false, error: 'Invalid characters in exchanges.' };
    }
    if (seen.has(id)) continue;
    seen.add(id);
    exchanges.push(id);
  }
  if (exchanges.length === 0) {
    return { ok: false, error: 'The link is missing exchanges (exchanges=binance,kucoin).' };
  }
  if (exchanges.length > MAX_OPEN_LINK_EXCHANGES) {
    return { ok: false, error: `Too many exchanges in the link (at most ${MAX_OPEN_LINK_EXCHANGES}).` };
  }

  const rawMarket = params.has('market') ? (params.get('market') ?? '').trim().toLowerCase() : 'spot';
  const marketValue = rawMarket || 'spot';
  if (marketValue.length > MAX_OPEN_LINK_MARKET_LENGTH) {
    return { ok: false, error: 'The market value is too long.' };
  }
  if (!ALLOWED_VALUE_RE.test(marketValue)) {
    return { ok: false, error: 'Invalid characters in market.' };
  }
  if (!isMarket(marketValue)) {
    return { ok: false, error: `Unsupported market "${marketValue}" (use spot, margin or futures).` };
  }

  return { ok: true, value: { pair: rawPair.toUpperCase(), exchanges, market: marketValue } };
}

/**
 * Places one chart and one order book per exchange in a grid inside the
 * desktop work area, keeping every window at or above wm-core minimums. Rows
 * that do not fit at the minimum height overlap: a later row covers the lower
 * part of the one above it, never its header.
 */
export function layoutPairWidgets(count: number, viewport: { width: number; height: number }): PairWidgetFrames[] {
  if (count <= 0) return [];
  const usableW = Math.max(0, Math.floor(viewport.width) - GRID_PAD * 2);
  const usableH = Math.max(0, Math.floor(viewport.height) - BAR_HEIGHT - GRID_PAD * 2);
  const twoColCellW = Math.floor((usableW - GRID_GAP) / 2);
  const cols = count > 2 && twoColCellW >= MIN_WIDTH * 2 + INNER_GAP ? 2 : 1;
  const rows = Math.ceil(count / cols);
  const cellW = Math.max(MIN_WIDTH * 2 + INNER_GAP, Math.floor((usableW - GRID_GAP * (cols - 1)) / cols));
  const cellH = Math.max(MIN_HEIGHT, Math.floor((usableH - GRID_GAP * (rows - 1)) / rows));
  const chartW = Math.max(MIN_WIDTH, Math.min(cellW - INNER_GAP - MIN_WIDTH, Math.floor((cellW - INNER_GAP) * CHART_SHARE)));
  const bookW = Math.max(MIN_WIDTH, cellW - INNER_GAP - chartW);
  const rowStep = rows > 1 ? Math.max(0, Math.min(cellH + GRID_GAP, Math.floor((usableH - cellH) / (rows - 1)))) : 0;

  const frames: PairWidgetFrames[] = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = GRID_PAD + col * (cellW + GRID_GAP);
    const y = GRID_PAD + row * rowStep;
    frames.push({
      chart: { x, y, width: chartW, height: cellH, z_index: i * 2 + 1 },
      orderbook: { x: x + chartW + INNER_GAP, y, width: bookW, height: cellH, z_index: i * 2 + 2 },
    });
  }
  return frames;
}

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
}

/** The group a widget shows on screen, as `Groups.of` picks it: a group that is gone falls back to the transparent one. */
function groupForWidget(widget: DashboardWithWidgets['widgets'][number], groups: readonly Group[], selectedGroupId: string | null): Group | undefined {
  if (widget.group_id) return groups.find((g) => g.id === widget.group_id) ?? transparentOf(groups);
  const showsGroup = widgetInfo(widget.type)?.showGroupSelector ?? widget.show_group_selector;
  if (!showsGroup) return undefined;
  return groups.find((g) => g.id === selectedGroupId) ?? transparentOf(groups);
}

/**
 * Builds a shareable market-data link from a dashboard's widget groups.
 * Never includes an account id. Returns null when no group has a valid pair
 * and exchange.
 */
export function buildOpenLink(
  dashboard: DashboardWithWidgets | undefined,
  groups: readonly Group[],
  selectedGroupId: string | null,
  origin: string,
  pathname = '/',
): string | null {
  if (!dashboard) return null;
  const counts = new Map<string, { pair: string; market: Market; count: number; exchanges: string[] }>();
  for (const w of dashboard.widgets) {
    const g = groupForWidget(w, groups, selectedGroupId);
    if (!g || !g.exchange || !g.trading_pair) continue;
    const exchange = g.exchange.trim().toLowerCase();
    const pair = g.trading_pair.trim().toUpperCase();
    const rawMarket = (g.market ?? 'spot').trim().toLowerCase();
    const market: Market = isMarket(rawMarket) ? rawMarket : 'spot';
    if (!ALLOWED_VALUE_RE.test(exchange) || !ALLOWED_VALUE_RE.test(pair)) continue;
    const key = `${pair}\0${market}`;
    let entry = counts.get(key);
    if (!entry) {
      entry = { pair, market, count: 0, exchanges: [] };
      counts.set(key, entry);
    }
    entry.count++;
    if (!entry.exchanges.includes(exchange) && entry.exchanges.length < MAX_OPEN_LINK_EXCHANGES) {
      entry.exchanges.push(exchange);
    }
  }
  let best: { pair: string; market: Market; count: number; exchanges: string[] } | undefined;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  if (!best || best.exchanges.length === 0) return null;
  const check = parseOpenLink(`?pair=${encodeQueryValue(best.pair)}&exchanges=${best.exchanges.map(encodeQueryValue).join(',')}&market=${best.market}`);
  if (!check?.ok) return null;
  const path = pathname || '/';
  const marketPart = best.market === 'spot' ? '' : `&market=${encodeQueryValue(best.market)}`;
  return `${origin}${path}?pair=${encodeQueryValue(best.pair)}&exchanges=${best.exchanges.map(encodeQueryValue).join(',')}${marketPart}`;
}

/**
 * Copies a generated link to the clipboard, reporting the outcome as plain
 * notification text.
 */
export async function copyOpenLink(
  url: string,
  notify: (n: { type: NotificationType; title: string; message?: string }) => void,
  clipboard: { writeText(text: string): Promise<void> } | undefined = typeof navigator === 'undefined' ? undefined : navigator.clipboard,
): Promise<boolean> {
  if (!clipboard?.writeText) {
    notify({ type: 'info', title: 'Copy this link', message: url });
    return false;
  }
  try {
    await clipboard.writeText(url);
    notify({ type: 'success', title: 'Link copied', message: url });
    return true;
  } catch {
    notify({ type: 'info', title: 'Copy this link', message: url });
    return false;
  }
}

/**
 * The listed symbol a link's pair stands for. Contracts are listed with their
 * settlement coin (BTC/USDT:USDT), so on futures a plain BASE/QUOTE also finds
 * the perpetual settled in the quote coin, then the one settled in the base coin.
 */
export function symbolForPair(pair: string, market: Market, symbols: readonly string[]): string | undefined {
  const [base, quote] = pair.split('/');
  const names = market === 'futures' && !pair.includes(':') ? [pair, `${pair}:${quote}`, `${pair}:${base}`] : [pair];
  for (const name of names) {
    const upper = name.toUpperCase();
    const match = symbols.find((s) => s === name) ?? symbols.find((s) => s.toUpperCase() === upper);
    if (match) return match;
  }
  return undefined;
}

/**
 * Checks the requested exchanges and pair against the server's public market
 * catalog, creates a new dashboard with one group, a chart and an order book
 * per valid exchange, and replaces the address query with #dashboard/<id>.
 */
export async function openFromLink(parsed: OpenLink, deps: OpenLinkDeps): Promise<OpenLinkResult> {
  const pathname = deps.pathname ?? (typeof window === 'undefined' ? '/' : window.location.pathname);
  const hash = deps.hash ?? (typeof window === 'undefined' ? '' : window.location.hash);
  const stillAlive = () => deps.alive?.() ?? true;

  let exchangeList: string[];
  try {
    exchangeList = (await deps.bus.query('market.exchanges', {})).exchanges;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.notify({ type: 'error', title: `Could not open ${parsed.pair}`, message: `Could not load exchanges: ${message}` });
    return { created: false, opened: [], errors: [message] };
  }
  if (!stillAlive()) return { created: false, opened: [], errors: [] };

  const byLower = new Map(exchangeList.map((id) => [id.toLowerCase(), id]));
  const checks = await Promise.all(
    parsed.exchanges.map(async (exchange): Promise<{ ok: true; exchange: string; symbol: string } | { ok: false; error: string }> => {
      const canonical = byLower.get(exchange);
      if (!canonical) return { ok: false, error: `Unknown exchange: ${exchange}.` };
      try {
        const res = await deps.bus.query('market.symbols', { exchange: canonical, market: parsed.market });
        const match = symbolForPair(parsed.pair, parsed.market, res.symbols);
        if (!match) return { ok: false, error: `${canonical} does not have ${parsed.pair} on ${parsed.market}.` };
        return { ok: true, exchange: canonical, symbol: match };
      } catch {
        return { ok: false, error: `Could not check ${parsed.pair} on ${canonical} (${parsed.market}).` };
      }
    }),
  );
  if (!stillAlive()) return { created: false, opened: [], errors: [] };

  const opened: Array<{ exchange: string; symbol: string }> = [];
  const errors: string[] = [];
  for (const c of checks) {
    if (c.ok) opened.push({ exchange: c.exchange, symbol: c.symbol });
    else errors.push(c.error);
  }

  if (opened.length === 0) {
    deps.replaceUrl(`${pathname}${hash}`);
    deps.notify({ type: 'error', title: `Could not open ${parsed.pair}`, message: errors.join(' ') });
    return { created: false, opened, errors };
  }

  const frames = layoutPairWidgets(opened.length, deps.viewport());
  const description = `${parsed.pair} on ${opened.map((x) => x.exchange).join(', ')} (${parsed.market})`;
  const dashboardId = deps.bus.dashboards.create(parsed.pair, { description });
  deps.replaceUrl(`${pathname}#dashboard/${dashboardId}`);

  const colors = GroupColors.slice(1);
  for (let i = 0; i < opened.length; i++) {
    const item = opened[i]!;
    const frame = frames[i]!;
    const groupId = deps.bus.groups.create({
      name: `${item.exchange} ${item.symbol}`,
      color: colors[i % colors.length]!,
      exchange: item.exchange,
      market: parsed.market,
      trading_pair: item.symbol,
    });
    deps.bus.widgets.add(dashboardId, {
      type: 'chart',
      default_title: 'Chart',
      group_id: groupId,
      show_group_selector: true,
      position: frame.chart,
    });
    deps.bus.widgets.add(dashboardId, {
      type: 'orderbook',
      default_title: 'Order Book',
      group_id: groupId,
      show_group_selector: true,
      position: frame.orderbook,
    });
  }

  if (errors.length > 0) {
    deps.notify({ type: 'warning', title: `Opened ${parsed.pair} with warnings`, message: errors.join(' ') });
  }
  return { created: true, dashboardId, opened, errors };
}

import { levelAtDistance, stepAt, type ConditionalOrder } from '@profitmaker/types/contract';
import type { ConditionalPatch, ConditionalRow, Repositories } from '../db/repositories';
import { needsSsoSignIn } from '../keys/registry';
import { ownerFromKey } from '../keys/types';
import { keysNeedSignIn } from './authAccounts';
import { heldSignIns } from './heldSignIns';

/**
 * The conditional-order engine: take profit, stop loss, trailing stop and
 * trigger entries that the server keeps and fires itself (contract 1.8.0).
 *
 * Each active order watches the last price of its symbol through the stream
 * hub (one upstream source per symbol, shared with the pages). When the price
 * crosses, the order is claimed in the database (it fires once, also with two
 * server processes), placed with the owner's keys fetched server-to-server,
 * and marked placed or failed. A placed order cancels the rest of its
 * oco_group. Active orders are loaded again at start, so a restart loses none;
 * a trailing stop's best price is saved at most every few seconds, and each
 * save reaches the owner's pages, which draw the level from it.
 *
 * An order with steps changes its distance with time (contract 1.25.0). The step
 * in force follows from the clock and the order's creation time, so a restart
 * between two steps changes nothing. When a step starts, the new level is saved
 * and sent to the pages, and the last price is checked against it at once: the
 * order can fire without a price change.
 *
 * Where the key service gives keys only on the owner's sign-in
 * (EXCHANGE_KEYS_URL), the server holds that sign-in while an order waits: an
 * order whose owner stayed away past its end fails with that reason, and
 * sign_in_until_ts_us tells the pages when that is. An order its owner let work
 * longer has a standing grant of its own (services/standingGrants.ts), which
 * also outlives a restart; it is revoked once the order has ended.
 */

export interface PriceWatch {
  (instrument: { exchange: string; market: string; symbol: string }, onPrice: (price: number) => void): () => void;
}

export interface EngineDeps {
  repos: Repositories['conditional'];
  watch: PriceWatch;
  /** Places the order of a fired row; returns the exchange order id. */
  place(row: ConditionalRow): Promise<{ id: string }>;
  /** Tells the owner's pages about a change. */
  notify(row: ConditionalRow): void;
  /** An order starts waiting: keep what placing it will need; the returned function lets go of it. */
  hold?(row: ConditionalRow): () => void;
  /** An order has ended here (placed, failed, or canceled with its group): nothing is placed for it any more. */
  ended?(row: ConditionalRow): void;
  now?: () => number;
  log?: (message: string) => void;
}

/** A trailing stop's best price is written at most this often. */
const PEAK_WRITE_MS = 5_000;

/** A step checks the last price again only when that is this fresh; with an older one it waits for the next price. */
const FRESH_PRICE_MS = 60_000;
/** The longest a timer can wait; a step further away is waited for in parts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const topicOf = (r: Pick<ConditionalRow, 'exchange' | 'market' | 'symbol'>) => `${r.exchange}|${r.market}|${r.symbol}`;

/** The level a row fires at for this best price; null for a fixed trigger. */
export function trailingLevel(r: Pick<ConditionalRow, 'side' | 'trailPercent' | 'trailAmount'>, peak: number): number {
  const down = r.side === 'sell'; // a sell protects a long: it trails below the highest price
  if (r.trailPercent) return down ? peak * (1 - r.trailPercent / 100) : peak * (1 + r.trailPercent / 100);
  return down ? peak - (r.trailAmount ?? 0) : peak + (r.trailAmount ?? 0);
}

/** Whether a row fires at this price, and its best price after it (trailing). */
export function evaluate(r: ConditionalRow, price: number): { fire: boolean; peak: number | null } {
  if (r.kind === 'trailing_stop') {
    const peak = r.peakPrice === null ? price : r.side === 'sell' ? Math.max(r.peakPrice, price) : Math.min(r.peakPrice, price);
    const level = trailingLevel(r, peak);
    return { fire: r.side === 'sell' ? price <= level : price >= level, peak };
  }
  const t = r.triggerPrice ?? NaN;
  return { fire: r.when === 'above' ? price >= t : price <= t, peak: r.peakPrice };
}

const elapsedUs = (r: Pick<ConditionalRow, 'createdAt'>, nowMs: number) => (nowMs - r.createdAt.getTime()) * 1000;

/** What the steps of a row change in it at this moment; null when it has none, or holds the distance in force already. */
export function stepPatch(r: ConditionalRow, nowMs: number): Pick<ConditionalPatch, 'triggerPrice' | 'trailPercent'> | null {
  if (!r.steps?.length) return null;
  const { percent } = r.steps[stepAt(r.steps, elapsedUs(r, nowMs))]!;
  if (r.kind === 'trailing_stop') return percent === r.trailPercent ? null : { trailPercent: percent };
  if (r.entryPrice === null) return null;
  const level = levelAtDistance(r.kind as 'take_profit' | 'stop_loss', r.side as 'buy' | 'sell', r.entryPrice, percent);
  return level === r.triggerPrice ? null : { triggerPrice: level };
}

/** When the next step of a row starts, in milliseconds; null when none is left. */
export function nextStepMs(r: ConditionalRow, nowMs: number): number | null {
  const next = r.steps?.[stepAt(r.steps, elapsedUs(r, nowMs)) + 1];
  return next ? r.createdAt.getTime() + Math.ceil(next.after_us / 1000) : null;
}

interface Topic {
  stop: () => void;
  rows: Map<string, ConditionalRow>;
  /** The last price heard, and when. */
  last: { price: number; at: number } | null;
}

export class ConditionalEngine {
  private topics = new Map<string, Topic>();
  private steps = new Map<string, ReturnType<typeof setTimeout>>();
  private firing = new Set<string>();
  private peakWritten = new Map<string, number>();
  private holds = new Map<string, () => void>();
  private readonly now: () => number;

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Loads every active order; call once at start. */
  async start(): Promise<number> {
    const rows = await this.deps.repos.listActive();
    for (const r of rows) this.add(r);
    return rows.length;
  }

  /** Active orders being watched (tests, health). */
  size(): number {
    let n = 0;
    for (const t of this.topics.values()) n += t.rows.size;
    return n;
  }

  add(row: ConditionalRow): void {
    if (row.status !== 'active') return;
    const key = topicOf(row);
    let t = this.topics.get(key);
    if (!t) {
      const rows = new Map<string, ConditionalRow>();
      const stop = this.deps.watch({ exchange: row.exchange, market: row.market, symbol: row.symbol }, (price) => this.onPrice(key, price));
      t = { stop, rows, last: null };
      this.topics.set(key, t);
    }
    t.rows.set(row.id, row);
    this.applyStep(row);
    this.awaitStep(row);
    if (this.deps.hold && needsSsoSignIn(row.accountId) && !this.holds.has(row.id)) this.holds.set(row.id, this.deps.hold(row));
  }

  private watching(id: string): boolean {
    for (const t of this.topics.values()) if (t.rows.has(id)) return true;
    return false;
  }

  /** Stops watching an order (canceled, or fired elsewhere). */
  remove(id: string): void {
    for (const [key, t] of this.topics) {
      if (!t.rows.delete(id)) continue;
      this.peakWritten.delete(id);
      this.dropStep(id);
      if (t.rows.size === 0) {
        t.stop();
        this.topics.delete(key);
      }
      break;
    }
    // A firing order is still to be placed: fire() lets go after that.
    if (!this.firing.has(id)) this.letGo(id);
  }

  private letGo(id: string): void {
    this.holds.get(id)?.();
    this.holds.delete(id);
  }

  /** Stops every watch (shutdown, tests). */
  stop(): void {
    for (const t of this.topics.values()) t.stop();
    this.topics.clear();
    for (const id of Array.from(this.steps.keys())) this.dropStep(id);
    for (const id of Array.from(this.holds.keys())) this.letGo(id);
  }

  private onPrice(key: string, price: number): void {
    const t = this.topics.get(key);
    if (!t || !(price > 0) || !Number.isFinite(price)) return;
    t.last = { price, at: this.now() };
    for (const row of Array.from(t.rows.values())) {
      this.applyStep(row); // A timer may come late: the clock decides which distance this price meets.
      this.check(row, price);
    }
  }

  private check(row: ConditionalRow, price: number): void {
    if (this.firing.has(row.id)) return;
    const { fire, peak } = evaluate(row, price);
    if (fire) {
      void this.fire(row);
      return;
    }
    if (peak === row.peakPrice) return;
    row.peakPrice = peak;
    const at = this.now();
    if (at - (this.peakWritten.get(row.id) ?? 0) < PEAK_WRITE_MS) return;
    this.peakWritten.set(row.id, at);
    // The pages show the level from this best price, so they hear of each write (one in PEAK_WRITE_MS at most).
    this.save(row.id, { peakPrice: peak });
  }

  /** Writes what changed in a watched order and tells its pages. */
  private save(id: string, patch: ConditionalPatch): void {
    void this.deps.repos
      .update(id, patch)
      .then((saved) => {
        if (saved?.status === 'active') this.deps.notify(saved);
      })
      .catch(() => undefined);
  }

  /** Puts the distance in force now into the row. */
  private applyStep(row: ConditionalRow): void {
    const patch = stepPatch(row, this.now());
    if (!patch || this.firing.has(row.id)) return;
    Object.assign(row, patch);
    // The best price goes with a trailing distance: the pages draw the level from both.
    this.save(row.id, row.kind === 'trailing_stop' ? { ...patch, peakPrice: row.peakPrice } : patch);
  }

  private awaitStep(row: ConditionalRow): void {
    this.dropStep(row.id);
    const at = nextStepMs(row, this.now());
    if (at !== null) this.steps.set(row.id, setTimeout(() => this.onStep(row), Math.min(Math.max(at - this.now(), 0), MAX_TIMER_MS)));
  }

  private onStep(row: ConditionalRow): void {
    const last = this.topics.get(topicOf(row))?.last;
    this.awaitStep(row);
    this.applyStep(row);
    if (last && this.now() - last.at <= FRESH_PRICE_MS) this.check(row, last.price);
  }

  private dropStep(id: string): void {
    clearTimeout(this.steps.get(id));
    this.steps.delete(id);
  }

  private async fire(row: ConditionalRow): Promise<void> {
    this.firing.add(row.id);
    try {
      const claimed = await this.deps.repos.claim(row.id);
      this.remove(row.id);
      if (!claimed) return; // canceled, or fired by another process
      this.deps.notify(claimed);
      let done: ConditionalRow | null;
      try {
        const order = await this.deps.place(claimed);
        done = await this.deps.repos.update(row.id, { status: 'placed', orderId: order.id, message: null });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        done = await this.deps.repos.update(row.id, { status: 'failed', message: message.slice(0, 300) });
        this.deps.log?.(`conditional ${row.id} failed: ${message.slice(0, 200)}`);
      }
      if (done) this.deps.notify(done);
      this.deps.ended?.(done ?? claimed);
      // Only a placed order cancels its siblings: a failed take profit leaves the stop loss on guard.
      if (done?.status === 'placed' && row.ocoGroup) {
        for (const sibling of await this.deps.repos.cancelGroup(row.userId, row.ocoGroup, row.id)) {
          this.remove(sibling.id);
          this.deps.notify(sibling);
          this.deps.ended?.(sibling);
        }
      }
    } finally {
      this.firing.delete(row.id);
      if (!this.watching(row.id)) this.letGo(row.id);
    }
  }
}

const us = (d: Date | null) => (d ? d.getTime() * 1000 : null);

/**
 * Until when the server can place a waiting order: on its owner's sign-in or on
 * the order's own grant, and on the grant alone. Nulls where it needs neither.
 */
function placeableUntilUs(r: ConditionalRow): Pick<ConditionalOrder, 'sign_in_until_ts_us' | 'without_sign_in_until_ts_us'> {
  const owner = ownerFromKey(r.ssoUserId);
  if (r.status !== 'active' || owner.kind !== 'sso' || !needsSsoSignIn(r.accountId) || !keysNeedSignIn()) return { sign_in_until_ts_us: null, without_sign_in_until_ts_us: null };
  const granted = r.grantId ? r.grantUntilUs : null;
  return { sign_in_until_ts_us: Math.max((heldSignIns.untilMs(owner.ssoUserId) ?? 0) * 1000, granted ?? 0), without_sign_in_until_ts_us: granted };
}

/** A row as the contract shows it. */
export function toConditionalOrder(r: ConditionalRow): ConditionalOrder {
  return {
    id: r.id,
    account_id: r.accountId,
    exchange: r.exchange,
    market: r.market as ConditionalOrder['market'],
    symbol: r.symbol,
    side: r.side as ConditionalOrder['side'],
    amount: r.amount,
    kind: r.kind as ConditionalOrder['kind'],
    when: r.when as ConditionalOrder['when'],
    trigger_price: r.triggerPrice,
    trail_percent: r.trailPercent,
    trail_amount: r.trailAmount,
    peak_price: r.peakPrice,
    order_type: r.orderType as ConditionalOrder['order_type'],
    limit_price: r.limitPrice,
    reduce_only: r.reduceOnly,
    oco_group: r.ocoGroup,
    status: r.status as ConditionalOrder['status'],
    order_id: r.orderId,
    message: r.message,
    created_ts_us: us(r.createdAt)!,
    updated_ts_us: us(r.updatedAt)!,
    fired_ts_us: us(r.firedAt),
    ...placeableUntilUs(r),
    steps: r.steps,
    entry_price: r.entryPrice,
  };
}

let engine: ConditionalEngine | null = null;
/** The running engine (index.ts sets it); null in tests that do not start one. */
export const conditionalEngine = (): ConditionalEngine | null => engine;
export function setConditionalEngine(e: ConditionalEngine | null): void {
  engine = e;
}

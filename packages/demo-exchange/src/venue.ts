import { realClock, type DemoClock } from './clock';
import { DemoExchangeError } from './errors';
import { seedHistory } from './history';
import { MarketData } from './market-data';
import { ID_BASE, PaperAccount } from './paper';
import { PriceModel } from './prices';
import { sha256Hex } from './sha256';

export const DEFAULT_SEED = 42;
export const DEFAULT_MAX_ACCOUNTS = 1000;
const MAX_FEEDS = 256;
const EXCHANGE_ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export interface DemoVenueOptions {
  /** Seed of every invented number: the same seed gives the same market. */
  seed?: number;
  clock?: DemoClock;
  /** Paper accounts kept in memory; the least recently used one is dropped. */
  maxAccounts?: number;
  /** Start new accounts with two weeks of invented history. Default true. */
  history?: boolean;
  /**
   * The last id before the first one handed out. Default: ID_BASE on a frozen clock, so a run repeats
   * exactly, ids included; otherwise the wall clock at start in µs, so a restarted venue does not
   * repeat ids unless the clock was set back.
   */
  idBase?: number;
}

/** The invented exchange: market data per exchange id and paper accounts per credential. */
export class DemoVenue {
  readonly seed: number;
  readonly clock: DemoClock;
  readonly prices: PriceModel;
  private readonly maxAccounts: number;
  private readonly history: boolean;
  private readonly feeds = new Map<string, MarketData>();
  private readonly accounts = new Map<string, PaperAccount>();
  /**
   * Last id handed out. One sequence serves every account, so a dropped account that comes back gets
   * new ids. A bigint, so ids past 2^53 stay exact.
   */
  private lastId: bigint;
  private readonly nextId = (): string => {
    this.lastId += 1n;
    return String(this.lastId);
  };

  constructor(options: DemoVenueOptions = {}) {
    const seed = options.seed ?? DEFAULT_SEED;
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
      throw new RangeError(`demo seed must be a whole number from 0 to 4294967295, got ${seed}`);
    }
    const maxAccounts = options.maxAccounts ?? DEFAULT_MAX_ACCOUNTS;
    if (!Number.isInteger(maxAccounts) || maxAccounts < 1) {
      throw new RangeError(`maxAccounts must be a whole number of at least 1, got ${maxAccounts}`);
    }
    const clock = options.clock ?? realClock();
    const idBase = options.idBase ?? (clock.frozen ? ID_BASE : Math.max(ID_BASE, realClock().nowUs()));
    if (!Number.isSafeInteger(idBase) || idBase < 0) {
      throw new RangeError(`idBase must be a whole number of at least 0, got ${idBase}`);
    }
    this.seed = seed;
    this.clock = clock;
    this.prices = new PriceModel(seed);
    this.maxAccounts = maxAccounts;
    this.history = options.history ?? true;
    // Paper accounts live in memory only, so a restart opens them afresh. On a live clock ids count
    // up from the wall clock at start, so ids of an earlier run come back only if the clock was set
    // back or that run handed out more ids than µs passed between the two starts. On a frozen clock
    // every run repeats, ids included.
    this.lastId = BigInt(idBase);
  }

  nowUs(): number {
    return this.clock.nowUs();
  }

  /** Market data of one exchange id. Ids differ by a small fixed price basis. */
  marketData(exchangeId: string): MarketData {
    const id = exchangeKey(exchangeId);
    const known = this.feeds.get(id);
    if (known !== undefined) return known;
    if (this.feeds.size >= MAX_FEEDS) {
      const oldest = this.feeds.keys().next().value;
      if (oldest !== undefined) this.feeds.delete(oldest);
    }
    const feed = new MarketData(id, this.prices, () => this.clock.nowUs());
    this.feeds.set(id, feed);
    return feed;
  }

  /**
   * The paper account of one exchange id and credential. The credential is hashed,
   * never stored; any non-empty string opens an account.
   */
  account(exchangeId: string, credential: string): PaperAccount {
    const id = exchangeKey(exchangeId);
    const key = accountKey(id, credential);
    const known = this.touch(key);
    if (known !== undefined) return known;
    const account = new PaperAccount(this.marketData(id), this.nextId);
    if (this.history) seedHistory(account, this.clock.nowUs());
    this.accounts.set(key, account);
    while (this.accounts.size > this.maxAccounts) {
      const oldest = this.accounts.keys().next().value;
      if (oldest === undefined) break;
      this.accounts.delete(oldest);
    }
    return account;
  }

  /** The paper account of one exchange id and credential if the venue still holds it; never opens one. */
  findAccount(exchangeId: string, credential: string): PaperAccount | undefined {
    return this.touch(accountKey(exchangeKey(exchangeId), credential));
  }

  /** A held account, moved to the most recently used end. */
  private touch(key: string): PaperAccount | undefined {
    const known = this.accounts.get(key);
    if (known !== undefined) {
      this.accounts.delete(key);
      this.accounts.set(key, known);
    }
    return known;
  }
}

function accountKey(exchangeId: string, credential: string): string {
  return `${exchangeId}:${sha256Hex(String(credential))}`;
}

function exchangeKey(exchangeId: string): string {
  const id = String(exchangeId).trim().toLowerCase();
  if (!EXCHANGE_ID.test(id)) {
    throw new DemoExchangeError('BadRequest', 'exchange id must be 1 to 64 letters, digits, dots, dashes or underscores');
  }
  return id;
}

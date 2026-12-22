import { asTsUs, timeframeUs, type Candle, type Timeframe, type TsUs } from '@profitmaker/types/contract';

/** A trade as a candle needs it. */
export interface Print {
  ts_us: number;
  price: number;
  amount: number;
}

/** Trades kept to put on top of a candle read from the exchange. */
const KEEP_US = 30_000_000;
/** An exchange's open candle may lack this much of the latest trades (up to 2 s measured on Bybit and Gate). */
const LAG_US = 3_000_000;
/** Allowance for this server's clock when deciding from when no trade was missed. */
const CLOCK_US = 1_000_000;

/** Open time of the candle after the one that opened at `openUs`; months follow the calendar. */
export function nextOpen(openUs: number, timeframe: Timeframe): number {
  if (timeframe !== '1M') return openUs + timeframeUs(timeframe);
  const open = new Date(openUs / 1000);
  return Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + 1, 1) * 1000;
}

/**
 * Candles of one timeframe out of live trades, corrected by the exchange's
 * own. History says where candles begin (weeks and days differ between
 * exchanges) and what a closed one ended up as; trades move the open one
 * between two reads.
 */
export class CandleBuilder {
  private open: { ts: number; end: number; candle: Candle | null } | null = null;
  private recent: Print[] = [];
  private coveredFrom = Number.POSITIVE_INFINITY;

  constructor(private readonly timeframe: Timeframe) {}

  /** When the open candle closes; null before the first history. */
  get closesAt(): number | null {
    return this.open?.end ?? null;
  }

  /** Trades may be missing from before this moment: a candle opened earlier needs the exchange's numbers. */
  missedUntil(us: number): void {
    this.coveredFrom = us + CLOCK_US;
  }

  /** The open candle counts every trade since it opened. */
  private get whole(): boolean {
    return this.open !== null && this.open.ts >= this.coveredFrom;
  }

  /** Trades in the order they came; returns the candles they changed. */
  trades(prints: readonly Print[]): Candle[] {
    this.recent.push(...prints);
    const newest = this.recent.at(-1);
    if (newest) this.recent = this.recent.filter((t) => t.ts_us > newest.ts_us - KEEP_US);
    if (!this.open) return [];
    const changed = new Map<number, Candle>();
    for (const print of prints) {
      // Too late for its candle: the exchange's own numbers have it.
      if (print.ts_us < this.open.ts) continue;
      while (print.ts_us >= this.open.end) this.roll();
      this.open.candle = add(this.open.candle, this.open.ts, print, true);
      changed.set(this.open.ts, this.open.candle);
    }
    return [...changed.values()];
  }

  /**
   * The exchange's latest candles, asked for at `askedUs`; returns them with
   * the trades since on top of the open one.
   */
  history(candles: readonly Candle[], askedUs: number): Candle[] {
    const last = candles.at(-1);
    if (!last) return [];
    let ts: number = last.ts_us;
    let end = nextOpen(ts, this.timeframe);
    while (end <= askedUs) [ts, end] = [end, nextOpen(end, this.timeframe)];
    const closed = candles.filter((c) => nextOpen(c.ts_us, this.timeframe) <= askedUs);
    // The candle closed while the answer was on its way: the next read has it final.
    if (this.open && this.open.ts > ts) return closed;
    while (this.open && this.open.end <= ts) this.roll();

    const official = ts === last.ts_us ? last : null;
    const built = this.open?.candle ?? null;
    if (built && this.whole) {
      // Every trade is counted; only the exchange knows the price it opened at.
      const candle = official
        ? { ...built, open: official.open, high: Math.max(built.high, official.high), low: Math.min(built.low, official.low) }
        : built;
      this.open = { ts, end, candle };
      return [...closed, candle];
    }
    let candle = official;
    for (const print of this.recent) {
      if (print.ts_us < ts || print.ts_us >= end) continue;
      // The latest trades may be in the candle already: harmless for prices, but volume must not count them twice.
      if (official && print.ts_us < askedUs - LAG_US) continue;
      candle = add(candle, ts, print, !official || print.ts_us > askedUs);
    }
    this.open = { ts, end, candle };
    return candle ? [...closed, candle] : closed;
  }

  private roll(): void {
    const ts = this.open!.end;
    this.open = { ts, end: nextOpen(ts, this.timeframe), candle: null };
  }
}

function add(candle: Candle | null, ts: number, { price, amount }: Print, countVolume: boolean): Candle {
  if (!candle) return { ts_us: asTsUs(ts) as TsUs, open: price, high: price, low: price, close: price, volume: amount };
  return {
    ts_us: candle.ts_us,
    open: candle.open,
    high: Math.max(candle.high, price),
    low: Math.min(candle.low, price),
    close: price,
    volume: countVolume ? candle.volume + amount : candle.volume,
  };
}

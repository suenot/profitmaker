import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Percent, RefreshCw } from 'lucide-react';
import type { FuturesStats } from '@profitmaker/types';
import { useGroupStore } from '../../store/groupStore';
import { useDataProviderPick } from '../../store/dataProviderSelectors';
import { formatPrice } from '../../utils/formatters';
import {
  FUTURES_STATS_REFRESH_MS,
  annualizedFundingPercent,
  basisPercent,
  cleanError,
  formatAge,
  formatCompact,
  formatCountdown,
  formatFundingRate,
  formatSignedPercent,
  openInterestUnits,
  sectionNote,
} from './futuresStats';

/**
 * Futures Stats (#50): what a derivatives market looks like right now for the
 * group's pair. Mark and index price with the basis between them, the funding
 * rate and when it settles, open interest and 24h activity. A spot pair shows
 * its perpetual. Public data from the terminal server, refreshed every 15 s.
 */

const signClass = (v: number | undefined) =>
  v === undefined || v === 0 ? '' : v > 0 ? 'text-green-500' : 'text-red-500';

const price = (v: number | undefined) => (v === undefined ? '—' : formatPrice(v));

const localTime = (us: number) =>
  new Date(us / 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const localDate = (us: number) =>
  new Date(us / 1000).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

const Tile: React.FC<{ label: string; value: React.ReactNode; sub?: React.ReactNode; valueClass?: string; className?: string }> = ({
  label,
  value,
  sub,
  valueClass = '',
  className = '',
}) => (
  <div className={`rounded border border-terminal-border/60 p-2 ${className}`}>
    <div className="text-xs text-terminal-muted">{label}</div>
    <div className={`text-lg font-semibold tabular-nums ${valueClass}`}>{value}</div>
    {sub && <div className="text-xs text-terminal-muted tabular-nums">{sub}</div>}
  </div>
);

const FuturesStatsWidget: React.FC<{ widgetId: string; selectedGroupId?: string }> = ({ selectedGroupId }) => {
  const { getGroupById, selectedGroupId: globalSelectedGroupId, getTransparentGroup } = useGroupStore();
  const currentGroupId = selectedGroupId || globalSelectedGroupId;
  const group = currentGroupId ? getGroupById(currentGroupId) : getTransparentGroup();
  const exchange = group?.exchange;
  const pair = group?.tradingPair;
  const { fetchFuturesStats } = useDataProviderPick('fetchFuturesStats');

  const [stats, setStats] = useState<FuturesStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nowUs, setNowUs] = useState(() => Date.now() * 1000);
  // Answers for a pair the group has left are dropped.
  const request = useRef(0);

  const load = useCallback(async () => {
    if (!exchange || !pair) return;
    const id = ++request.current;
    setLoading(true);
    try {
      const data = await fetchFuturesStats(exchange, pair);
      if (id !== request.current) return;
      setStats(data);
      setError(null);
    } catch (e) {
      if (id !== request.current) return;
      setError(cleanError(e instanceof Error ? e.message : String(e)));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [exchange, pair, fetchFuturesStats]);

  useEffect(() => {
    const pending = request;
    setStats(null);
    setError(null);
    void load();
    const timer = setInterval(() => void load(), FUTURES_STATS_REFRESH_MS);
    return () => {
      clearInterval(timer);
      pending.current++;
    };
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => setNowUs(Date.now() * 1000), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!exchange || !pair) {
    return <div className="p-3 text-sm text-terminal-muted">Choose an exchange and a pair in the group.</div>;
  }

  const isSwap = stats?.kind !== 'future';
  const basis = stats ? basisPercent(stats.markPrice, stats.indexPrice) : undefined;
  const yearly = stats ? annualizedFundingPercent(stats.fundingRate, stats.fundingIntervalHours) : undefined;
  const oiUnits = stats ? openInterestUnits(stats) : undefined;
  const tickerNote = stats ? sectionNote(stats, 'ticker', exchange) : undefined;
  const fundingNote = stats ? sectionNote(stats, 'fundingRate', exchange) : undefined;
  const oiNote = stats ? sectionNote(stats, 'openInterest', exchange) : undefined;

  return (
    <div className="flex h-full flex-col gap-2 overflow-auto p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          <Percent className="h-4 w-4 shrink-0" />
          <span className="truncate">{stats?.symbol ?? pair}</span>
          <span className="shrink-0 text-xs text-terminal-muted">
            {stats ? (isSwap ? 'Perpetual' : 'Dated future') : ''} · {exchange}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label={loading ? 'Loading' : 'Refresh now'}
          title="Refresh now"
          className="rounded p-1 text-terminal-muted hover:text-current disabled:cursor-default"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded border border-red-500/40 p-2 text-red-500">
          {error}
        </div>
      )}

      {!error && !stats && (
        <div className="grid animate-pulse grid-cols-2 gap-2" aria-label="Loading futures stats">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-16 rounded bg-terminal-muted/20" />
          ))}
        </div>
      )}

      {stats && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Tile
              label={stats.markPrice !== undefined ? 'Mark price' : 'Last price'}
              value={tickerNote && stats.markPrice === undefined ? '—' : price(stats.markPrice ?? stats.lastPrice)}
              sub={
                stats.indexPrice !== undefined
                  ? <>Index {price(stats.indexPrice)} · basis <span className={signClass(basis)}>{formatSignedPercent(basis, 3)}</span></>
                  : tickerNote
              }
            />

            {isSwap ? (
              <Tile
                label="Funding rate"
                value={formatFundingRate(stats.fundingRate)}
                valueClass={signClass(stats.fundingRate)}
                sub={
                  fundingNote ??
                  (stats.fundingIntervalHours !== undefined
                    ? `every ${stats.fundingIntervalHours}h${yearly !== undefined ? ` · ${formatSignedPercent(yearly)} a year` : ''}`
                    : 'interval not published')
                }
              />
            ) : (
              <Tile
                label="Expiry"
                value={stats.expiryUs !== undefined ? localDate(stats.expiryUs) : '—'}
                sub={stats.expiryUs !== undefined ? `in ${formatCountdown(stats.expiryUs, nowUs)} · no funding` : 'no funding'}
              />
            )}

            {isSwap && (
              <Tile
                label="Next funding"
                value={formatCountdown(stats.nextFundingUs, nowUs)}
                sub={
                  stats.predictedFundingRate !== undefined
                    ? <>next rate <span className={signClass(stats.predictedFundingRate)}>{formatFundingRate(stats.predictedFundingRate)}</span></>
                    : stats.nextFundingUs !== undefined
                      ? `at ${localTime(stats.nextFundingUs)}`
                      : fundingNote
                }
              />
            )}

            <Tile
              label="Open interest"
              value={stats.openInterestValue !== undefined ? `${formatCompact(stats.openInterestValue)} ${stats.quote ?? ''}` : oiUnits ? `${formatCompact(oiUnits.amount)} ${oiUnits.unit}` : '—'}
              sub={oiNote ?? (stats.openInterestValue !== undefined && oiUnits ? `${formatCompact(oiUnits.amount)} ${oiUnits.unit}` : undefined)}
            />

            <Tile
              className={isSwap ? 'col-span-2' : ''}
              label="24h volume"
              value={stats.volume24hQuote !== undefined ? `${formatCompact(stats.volume24hQuote)} ${stats.quote ?? ''}` : '—'}
              sub={
                stats.change24hPercent !== undefined
                  ? <>24h change <span className={signClass(stats.change24hPercent)}>{formatSignedPercent(stats.change24hPercent)}</span></>
                  : tickerNote
              }
            />
          </div>

          <div className="mt-auto flex items-center justify-between gap-2 text-xs text-terminal-muted">
            <span>{isSwap ? 'Positive funding: longs pay shorts.' : ''}</span>
            <span>{formatAge(stats.asOfUs, nowUs)}</span>
          </div>
        </>
      )}
    </div>
  );
};

export default FuturesStatsWidget;

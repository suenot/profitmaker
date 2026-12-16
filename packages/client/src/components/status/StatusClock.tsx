import React, { useEffect, useState } from 'react';
import { timeInTz, type TZValue } from './TimezoneToggle';

/**
 * Current time, refreshed every `intervalMs`. Only the component that calls it
 * re-renders on each tick, so keep it in small leaf components: when the page
 * root held the 1 s clock, the whole terminal tree re-rendered every second (#106).
 */
function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** The status-bar clock in the chosen timezone. */
export const StatusClock: React.FC<{ tz: TZValue }> = ({ tz }) => {
  const now = useNow();
  return <span className="font-mono tabular-nums">{timeInTz(now, tz)}</span>;
};

/** "Ns ago" for an epoch-ms moment, counting up on its own. */
export const SecondsAgo: React.FC<{ since: number }> = ({ since }) => {
  const now = useNow();
  return <>{Math.max(0, Math.round((now.getTime() - since) / 1000))}s ago</>;
};

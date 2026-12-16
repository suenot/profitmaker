import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { Globe, Trash2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { clearRequestLog, getRequestLog, subscribeRequestLog, type RequestLogEntry } from '../../services/requestLog';
import { formatDurationUs, useTimeUnit, type TimeUnit } from '../../lib/timeUnit';

const clock = (startedUs: number) => {
  const d = new Date(Math.floor(startedUs / 1_000));
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

const statusText = (e: RequestLogEntry) => (e.error ? 'ERR' : e.status === undefined ? '…' : String(e.status));

const statusClass = (e: RequestLogEntry) =>
  e.error || (e.status !== undefined && !e.ok)
    ? 'text-terminal-negative'
    : e.status === undefined
      ? 'text-terminal-muted'
      : 'text-terminal-positive';

const UNITS: Array<[TimeUnit, string]> = [
  ['us', 'µs'],
  ['ms', 'ms'],
];

/** Every REST request of this page, newest first (#36). */
export const RestRequestLog: React.FC = () => {
  const entries = useSyncExternalStore(subscribeRequestLog, getRequestLog, getRequestLog);
  const [unit, setUnit] = useTimeUnit();
  const [query, setQuery] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? entries.filter((e) => `${e.method} ${e.url} ${statusText(e)}`.toLowerCase().includes(q)) : entries;
    return list.slice().reverse();
  }, [entries, query]);
  const failed = entries.filter((e) => e.error || (e.status !== undefined && !e.ok)).length;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <Globe className="h-4 w-4" />
          REST requests ({entries.length}
          {failed > 0 && <span className="text-terminal-negative">, {failed} failed</span>})
          <div className="ml-auto flex items-center gap-2">
            <div className="flex rounded-md border border-terminal-border overflow-hidden" role="group" aria-label="Duration unit">
              {UNITS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={unit === value}
                  onClick={() => setUnit(value)}
                  className={`px-2 py-0.5 text-xs ${unit === value ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:text-terminal-text'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={clearRequestLog} title="Clear the request log">
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by method, URL or status" className="h-7 text-xs" />
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">{entries.length === 0 ? 'No REST requests yet' : 'No requests match the filter'}</p>
        ) : (
          <div className="max-h-80 overflow-auto rounded border border-terminal-border">
            <table className="w-full text-xs font-mono" aria-label="REST requests">
              <thead className="sticky top-0 bg-terminal-widget text-terminal-muted">
                <tr>
                  <th className="text-left font-normal px-2 py-1">Time</th>
                  <th className="text-left font-normal px-2 py-1">Method</th>
                  <th className="text-left font-normal px-2 py-1">Status</th>
                  <th className="text-right font-normal px-2 py-1">Duration</th>
                  <th className="text-left font-normal px-2 py-1 w-full">URL</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-t border-terminal-border/50" title={e.error ?? undefined}>
                    <td className="px-2 py-0.5 whitespace-nowrap text-terminal-muted">{clock(e.started_us)}</td>
                    <td className="px-2 py-0.5">{e.method}</td>
                    <td className={`px-2 py-0.5 ${statusClass(e)}`}>{statusText(e)}</td>
                    <td className="px-2 py-0.5 text-right whitespace-nowrap tabular-nums">
                      {e.duration_us === undefined ? '…' : formatDurationUs(e.duration_us, unit)}
                    </td>
                    <td className="px-2 py-0.5 max-w-0 truncate" title={e.url}>{e.url}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default RestRequestLog;

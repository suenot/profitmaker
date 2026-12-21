import type { Focus } from '../sync/bus';
import { formatDay, formatHourMinute, nowUs } from '../lib/time';

/** Up to this span the ends show their hours too. */
const SHORT_US = 3 * 86_400 * 1_000_000;

/** A day without the year when it is this year's: Dec 18, or Dec 18, 2025. */
function dayOf(tsUs: number, tz: string, now: number): string {
  const day = formatDay(tsUs, tz);
  const year = formatDay(now, tz).slice(-6);
  return day.endsWith(year) ? day.slice(0, -year.length) : day;
}

/** The span of the visible candles: "Dec 10 to Dec 18", with hours when it is short. */
export function spanText(fromUs: number, toUs: number, tz: string, now: number = nowUs()): string {
  const [a, b] = [dayOf(fromUs, tz, now), dayOf(toUs, tz, now)];
  if (toUs - fromUs > SHORT_US) return `${a} to ${b}`;
  return `${a} ${formatHourMinute(fromUs, tz)} to ${a === b ? '' : `${b} `}${formatHourMinute(toUs, tz)}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What an agent gets when it asks for the screen (ui.getFocus), in one line:
 * the widget in front, its market, and the candles a chart shows.
 */
export function seesLine(focus: Focus, tz: string, now: number = nowUs()): string {
  if (!focus.widget) return focus.dashboard ? `${focus.dashboard.title}, no open widgets` : 'nothing yet';
  const { widget, group, chart } = focus;
  const parts = [widget.title || widget.type];
  if (group?.symbol) {
    const where = [group.exchange && capital(group.exchange), group.market].filter(Boolean).join(' ');
    parts.push(where ? `${group.symbol} on ${where}` : group.symbol);
  }
  if (chart) {
    parts.push(chart.timeframe);
    if (chart.range) parts.push(spanText(chart.range.from_ts_us, chart.range.to_ts_us, tz, now));
  }
  return parts.join(', ');
}

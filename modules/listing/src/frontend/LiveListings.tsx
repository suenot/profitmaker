import { For, Show, createSignal, onCleanup } from 'solid-js';
import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import type { ModuleListing, RouteStatus } from '../shared/types';
import { useLiveConfig } from './config';
import { formatTime, passFilters, playBeep, rowTime, sortByTime, startsTitle } from './lib';
import { errorMessage, subscribeListingStream } from './streamClient';

const MAX_ROWS = 100;
/** One banner text for every balance-exhausted surface (upstream 402, relayed 'billing' state). */
export const BILLING_BANNER = 'MM balance exhausted — top up at auth.marketmaker.cc';
const STATUS_LABEL: Record<RouteStatus, string> = {
  connecting: 'connecting…',
  up: 'live',
  reconnecting: 'reconnecting…',
  polling: 'polling',
  // Displayed only if a 'billing' state ever reaches the badge; the widget shows BILLING_BANNER instead.
  billing: 'no balance',
  inactive: 'no key',
};

/** Backfill rows join the live ones, deduped by id, ordered by the time they show and capped. */
const mergeBackfill = (prev: ModuleListing[], incoming: ModuleListing[]): ModuleListing[] =>
  sortByTime(prev.length ? [...prev, ...incoming.filter((b) => !prev.some((p) => p.id === b.id))] : incoming).slice(0, MAX_ROWS);

/**
 * Live Listings: a backfill of recent listings on open, then pushes over the
 * per-user /stream SSE. A new listing that passes the filters can toast,
 * beep and bring a collapsed window back. One subscription for the widget's
 * life: the handlers read the current settings, so a settings change does
 * not reconnect.
 */
export function LiveListings(props: { ctx: WidgetContext }) {
  const ctx = props.ctx;
  const cfg = useLiveConfig(ctx);
  const [listings, setListings] = createSignal<ModuleListing[]>([], { ownedWrite: true });
  const [status, setStatus] = createSignal<RouteStatus>('connecting', { ownedWrite: true });
  const [banner, setBanner] = createSignal<string | null>(null, { ownedWrite: true });
  let alive = true;
  onCleanup(() => (alive = false));

  // Backfill and the current status on open.
  void (async () => {
    try {
      const res = await ctx.fetch('/listings/recent?limit=50');
      if (!alive) return;
      if (res.status === 402) setBanner(BILLING_BANNER);
      else if (!res.ok) setBanner(await errorMessage(res));
      else {
        setBanner(null);
        const data = (await res.json()) as { listings: ModuleListing[] };
        setListings((prev) => mergeBackfill(prev, data.listings));
      }
    } catch {
      if (alive) setBanner('connection error');
    }
    // The status is read even when the backfill failed: the badge must not stay on "connecting…".
    try {
      const st = await ctx.fetch('/status');
      if (alive && st.ok) setStatus(((await st.json()) as { status: RouteStatus }).status);
    } catch {
      // The status is best effort.
    }
  })();

  const sub = subscribeListingStream({
    url: '/stream',
    fetchImpl: (path, init) => ctx.fetch(path, init),
    onListing(listing) {
      const c = cfg();
      if (!passFilters(listing, c)) return;
      setListings((prev) => sortByTime([listing, ...prev]).slice(0, MAX_ROWS));
      setBanner(null);
      setStatus('up');
      if (c.toast) ctx.notify('info', `Listing: ${listing.symbol} on ${listing.exchange}`);
      if (c.sound) playBeep();
      if (c.autoRestore) ctx.reveal();
    },
    // Ring replay (reconnect, reload, another tab): merged like the backfill, never alerted again.
    onBackfill(listing) {
      setListings((prev) => mergeBackfill(prev, [listing]));
    },
    onStatus(state) {
      if (state === 'billing') {
        setBanner(BILLING_BANNER);
        return;
      }
      if (state === 'up') setBanner(null);
      setStatus(state === 'expired' ? 'reconnecting' : state);
    },
    onError(err) {
      if (err.status === 401) setBanner('sign in required');
      else if (err.status === 402) setBanner(BILLING_BANNER);
      else if (err.status === 403) setBanner('listingapis subscription required at auth.marketmaker.cc');
      else if (err.status > 0 && err.message) setBanner(err.message);
      else setBanner('connection error');
      // 401 and 403 never reconnect: the banner says why, the badge stays.
      if (err.status !== 401 && err.status !== 403) setStatus('reconnecting');
    },
  });
  onCleanup(() => sub.close());

  // Pushes are filtered on arrival; backfill rows go through the filter here.
  const rows = () => listings().filter((l) => passFilters(l, cfg()));

  return (
    <div class="pm-lw-live">
      <div class="pm-lw-live__bar">
        <span class={`pm-lw-badge pm-lw-badge--${status() === 'up' ? 'up' : 'warn'}`}>{STATUS_LABEL[status()] ?? status()}</span>
      </div>
      <Show when={banner()}>{(b) => <div class="pm-lw-banner">{b()}</div>}</Show>
      <Show when={rows().length === 0 && !banner()}>
        <div class="pm-lw-empty">{listings().length > 0 ? 'No recent listing passes the filters.' : 'Waiting for the next listing…'}</div>
      </Show>
      <div class="pm-lw-live__rows">
        <For each={rows()}>
          {(l) => (
            <div class={`pm-lw-row pm-lw-row--${l.type}`}>
              <span class="pm-lw-row__time" title={startsTitle(l)}>
                {formatTime(rowTime(l))}
              </span>
              <span class="pm-lw-row__ex">{l.exchange}</span>
              <span class="pm-lw-row__sym" title={l.fullName ?? undefined}>
                {l.symbol}
              </span>
              <span class="pm-lw-row__type">{l.type === 'new-pair' ? 'pair' : 'listing'}</span>
              <Show when={l.url}>
                {(url) => (
                  <a class="pm-lw-row__link" href={url()} target="_blank" rel="noreferrer">
                    ↗
                  </a>
                )}
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

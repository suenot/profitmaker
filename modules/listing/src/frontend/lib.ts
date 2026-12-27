import type { LiveConfig, ModuleListing } from '../shared/types';

export function defaultLiveConfig(): Required<LiveConfig> {
  return { exchanges: [], types: [], sound: true, toast: true, autoRestore: true };
}

export function passFilters(listing: ModuleListing, config: LiveConfig): boolean {
  if (config.exchanges?.length && !config.exchanges.includes(listing.exchange)) return false;
  if (config.types?.length && !config.types.includes(listing.type)) return false;
  return true;
}

/** The time a row shows and is ordered by: when it was detected, else when it was listed. */
export function rowTime(listing: ModuleListing): string | null {
  return listing.detectedAt ?? listing.listedAt;
}

const timeMs = (iso: string | null): number => {
  const ms = iso ? new Date(iso).getTime() : NaN;
  return Number.isNaN(ms) ? -Infinity : ms;
};

/** Newest first by the shown time; rows without a usable time go last, equal times keep their order. */
export function sortByTime(rows: readonly ModuleListing[]): ModuleListing[] {
  return [...rows].sort((a, b) => timeMs(rowTime(b)) - timeMs(rowTime(a)));
}

/** HH:MM:SS for a time of today, with the date in front for any other day. */
export function formatTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === now.toDateString() ? clock(d) : dateTime(d);
}

const clock = (d: Date): string => d.toLocaleTimeString([], { hour12: false });
const dateTime = (d: Date): string => `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${clock(d)}`;

/** Title for a row whose listing is later than its detection (an announcement); empty otherwise. */
export function startsTitle(listing: ModuleListing): string | undefined {
  if (!listing.listedAt || !listing.detectedAt) return undefined;
  if (timeMs(listing.listedAt) <= timeMs(listing.detectedAt)) return undefined;
  // Always with the date: a listing later today must not read as a time of another day.
  return `Listing starts ${dateTime(new Date(listing.listedAt))}`;
}

let audioCtx: AudioContext | null = null;
/** Short two-tone alert. Lazily creates AudioContext; may be blocked by autoplay policy — that is fine. */
export function playBeep(): void {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const t0 = audioCtx.currentTime;
    for (const [freq, at] of [[880, 0], [1320, 0.12]] as const) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.2, t0 + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + at + 0.15);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + at); osc.stop(t0 + at + 0.16);
    }
  } catch { /* audio unavailable — alerts degrade to toast only */ }
}


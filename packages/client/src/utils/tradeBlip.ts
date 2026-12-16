type AudioContextCtor = typeof AudioContext;

let shared: AudioContext | null = null;

/**
 * One AudioContext for every trades tape. Browsers cap how many contexts can
 * be live at once, and making (and closing) one per large print on a busy
 * tape runs into that cap (#116). The context is created on the first blip,
 * reused after that, and made again only if the browser closed it.
 */
function sharedContext(): AudioContext | null {
  if (shared && shared.state !== 'closed') return shared;
  const w = window as typeof window & { webkitAudioContext?: AudioContextCtor };
  const Ctor = w.AudioContext || w.webkitAudioContext;
  if (!Ctor) return null;
  shared = new Ctor();
  return shared;
}

/** A short tone for a large print: buys ring higher than sells. */
export function playTradeBlip(side: 'buy' | 'sell'): void {
  const ctx = sharedContext();
  if (!ctx) return;
  // A context made before any user gesture starts suspended (autoplay policy).
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = side === 'buy' ? 880 : 440;
  gain.gain.setValueAtTime(0.08, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.12);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
}

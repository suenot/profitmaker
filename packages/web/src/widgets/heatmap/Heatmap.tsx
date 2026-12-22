import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { Layers, LoaderCircle } from 'lucide';
import { nowUs } from '../../lib/time';
import { Icon } from '../../ui/Icon';
import { readColors, themeVersion } from '../chart/palette';
import type { WidgetEnv } from '../env';
import { shownMarket, useMarketHandle } from '../market';
import { NoMarket } from '../parts';
import { COLOR_SCALES, SAMPLE_OPTIONS, readHeatmapConfig, sampleLabel, type ColorScale, type HeatmapConfig, type SampleMs } from './config';
import { drawHeatmap, rgbTriple, type HeatmapColors } from './draw';
import { DEPTH_PER_SIDE, foldTrades, heatmapDecimals, pushSlice, sliceOf, type HeatmapSlice, type HeatmapTrade } from './history';

const COLOR_TOKENS = { muted: 'var(--muted)', border: 'var(--border)', up: 'var(--price-up)', down: 'var(--price-down)' } as const;

function readHeatmapColors(el: Element): HeatmapColors {
  const c = readColors(el, COLOR_TOKENS);
  return { muted: c.muted, border: c.border, up: rgbTriple(c.up), down: rgbTriple(c.down) };
}

const toggleClass = (on: boolean) => (on ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:bg-terminal-accent/30');
const selectClass = 'rounded border border-terminal-border bg-terminal-accent/30 px-1.5 py-0.5 text-terminal-text';

/**
 * Heatmap, the historical DOM: the live book sampled
 * on an interval and drawn as a time series, trades on top. The exchange
 * serves a current book only, so the widget keeps its own history: a ring of
 * slices of the top levels, bounded by the interval and the slice count. A
 * change of instrument starts a new history. Settings live in the widget
 * config; colors follow the price colors setting.
 */
export default function Heatmap(props: WidgetEnv) {
  const cfg = createMemo(() => readHeatmapConfig(props.widget().config));
  const book = useMarketHandle(props.data, props.instrument, 'orderbook');
  const tape = useMarketHandle(props.data, props.instrument, 'trades');
  const [slices, setSlices] = createSignal<readonly HeatmapSlice[]>([]);
  // The heatmap's own tape: plain variables updated in place of reading the
  // signal back (a write commits on a microtask), mirrored to `own` for drawing.
  const [own, setOwn] = createSignal<readonly HeatmapTrade[]>([]);
  let ownTape: readonly HeatmapTrade[] = [];
  let seen = new Set<string>();

  // Another instrument starts a new history: two instruments' prices in one
  // heatmap mean nothing. Declared first, so it runs before the tape folds.
  createEffect(
    () => book()?.key,
    () => {
      setSlices([]);
      ownTape = [];
      seen = new Set();
      setOwn(ownTape);
    },
  );

  // Every update of the tape goes into the heatmap's own tape at once: the
  // shared one keeps 1000 prints, which a busy market can pass between two
  // slow samples.
  createEffect(
    () => tape()?.trades(),
    (trades) => {
      if (!trades) return;
      const folded = foldTrades(ownTape, seen, trades);
      if (!folded) return;
      seen = folded.seen;
      ownTape = folded.tape;
      setOwn(ownTape);
    },
  );
  // The book is sampled on a fixed cadence, not on every update: the x axis means time.
  createEffect(
    () => ({ b: book(), ms: cfg().sampleMs }),
    ({ b, ms }) => {
      if (!b) return;
      const timer = setInterval(() => {
        const slice = sliceOf(b.bookRaw(), nowUs());
        if (slice) setSlices((prev) => pushSlice(prev, slice));
      }, ms);
      return () => clearInterval(timer);
    },
  );

  // Only the prints inside the drawn span.
  const trades = createMemo((): readonly HeatmapTrade[] => {
    const s = slices();
    if (!cfg().showTrades || !s.length) return [];
    const from = s[0]!.time_us;
    return own().filter((t) => t.time_us >= from);
  });
  const decimals = createMemo(() => heatmapDecimals(slices()[slices().length - 1]?.mid ?? 0));
  // Measured, not assumed: a stalled book pushes no column.
  const spanSeconds = () => {
    const s = slices();
    return s.length > 1 ? Math.round((s[s.length - 1]!.time_us - s[0]!.time_us) / 1_000_000) : 0;
  };
  const set = (patch: Partial<HeatmapConfig>) => props.setConfig(patch);

  const drawnMarket = () => shownMarket(props, book()?.error() ?? tape()?.error());
  return (
    <div class="flex h-full flex-col" data-pm-heatmap="" data-pm-tape={own().length}>
      <Show when={drawnMarket()} fallback={<NoMarket instrument={props.instrument()} signIn="Sign in to view the heatmap" />}>
        {(i) => (
          <>
            <div class="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span class="font-medium text-terminal-text">{i().symbol}</span>
              <span class="text-terminal-muted">
                {i().exchange} · {i().market}
              </span>
              <div class="flex-1" />
              <span class="text-terminal-muted">every</span>
              <select aria-label="Sampling interval" class={selectClass} onChange={(e) => set({ sampleMs: Number(e.currentTarget.value) as SampleMs })}>
                <For each={SAMPLE_OPTIONS}>
                  {(ms) => (
                    <option value={String(ms)} selected={ms === cfg().sampleMs}>
                      {sampleLabel(ms)}
                    </option>
                  )}
                </For>
              </select>
              <select aria-label="Color scale" class={selectClass} onChange={(e) => set({ colorScale: e.currentTarget.value as ColorScale })}>
                <For each={COLOR_SCALES}>
                  {(s) => (
                    <option value={s} selected={s === cfg().colorScale}>
                      {s}
                    </option>
                  )}
                </For>
              </select>
              <button type="button" class={['rounded border border-terminal-border px-1.5 py-0.5', toggleClass(cfg().showTrades)]} onClick={() => set({ showTrades: !cfg().showTrades })}>
                trades
              </button>
              <button
                type="button"
                title="Live depth histogram over the newest columns"
                class={['rounded border border-terminal-border px-1.5 py-0.5', toggleClass(cfg().showDepth)]}
                onClick={() => set({ showDepth: !cfg().showDepth })}
              >
                depth
              </button>
            </div>

            <Show when={book()?.error() ?? tape()?.error()}>
              {(err) => (
                <div class="mb-2 truncate text-xs text-red-400" title={err().message}>
                  {err().message}
                </div>
              )}
            </Show>

            <div class="min-h-0 flex-grow overflow-hidden rounded" data-pm-volatile="live">
              <Show
                when={slices().length >= 2}
                fallback={
                  <div class="flex h-full flex-col items-center justify-center gap-2 text-terminal-muted">
                    <Icon icon={LoaderCircle} class="h-5 w-5 animate-spin" />
                    <span class="text-xs">Collecting order-book history…</span>
                  </div>
                }
              >
                <HeatmapCanvas slices={slices()} trades={trades()} cfg={cfg()} decimals={decimals()} />
              </Show>
            </div>

            <div class="mt-1 flex items-center gap-2 text-[10px] text-terminal-muted" data-pm-volatile="live">
              <Icon icon={Layers} size={11} />
              <span>
                {slices().length} slices · {spanSeconds()}s of depth history · top {DEPTH_PER_SIDE} levels per side
              </span>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

function HeatmapCanvas(props: { slices: readonly HeatmapSlice[]; trades: readonly HeatmapTrade[]; cfg: HeatmapConfig; decimals: number }) {
  const [size, setSize] = createSignal({ width: 640, height: 380 });
  let host: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let colors: { theme: number; value: HeatmapColors } | undefined;
  onSettled(() => {
    if (!host || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize({ width: r.width, height: r.height });
    });
    ro.observe(host);
    return () => ro.disconnect();
  });
  createEffect(
    () => ({ slices: props.slices, trades: props.trades, cfg: props.cfg, decimals: props.decimals, size: size(), theme: themeVersion() }),
    (d) => {
      const ctx = canvas?.getContext('2d');
      if (!canvas || !host || !ctx || d.size.width === 0 || d.size.height === 0) return;
      if (colors?.theme !== d.theme) colors = { theme: d.theme, value: readHeatmapColors(host) };
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(d.size.width * dpr);
      canvas.height = Math.round(d.size.height * dpr);
      canvas.style.width = `${d.size.width}px`;
      canvas.style.height = `${d.size.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawHeatmap(ctx, {
        width: d.size.width,
        height: d.size.height,
        slices: d.slices,
        trades: d.trades,
        colorScale: d.cfg.colorScale,
        showTrades: d.cfg.showTrades,
        showDepth: d.cfg.showDepth,
        priceDecimals: d.decimals,
        colors: colors.value,
      });
    },
  );
  return (
    <div ref={(e) => (host = e)} class="relative h-full w-full bg-[#08090c] text-terminal-text">
      <canvas ref={(e) => (canvas = e)} class="block" />
    </div>
  );
}

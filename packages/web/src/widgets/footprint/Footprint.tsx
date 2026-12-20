import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { Grid3x3, LoaderCircle } from 'lucide';
import type { Trade } from '@profitmaker/types/contract';
import { formatHourMinute } from '../../lib/time';
import { Icon } from '../../ui/Icon';
import { readColors, rgbOf, themeVersion } from '../chart/palette';
import type { WidgetEnv } from '../env';
import { useMarketHandle } from '../market';
import { InlineNumber, NoInstrument } from '../parts';
import { autoPriceStep, buildFootprintCandles, formatVolume, stepDecimals, type FootprintCandle } from './aggregate';
import { FOOTPRINT_TIMEFRAMES, STEP_MULTIPLIERS, readFootprintConfig, timeframeUs, type FootprintConfig, type FootprintTimeframe } from './config';
import { drawFootprint, type FootprintColors } from './draw';

const NO_TRADES: readonly Trade[] = [];

/** Theme tokens of the footprint: the React chart took the same ones (foreground, muted, border, accent). */
const COLOR_TOKENS = {
  text: 'var(--text)',
  muted: 'var(--muted)',
  border: 'var(--border)',
  accent: 'var(--raised)',
  up: 'var(--price-up)',
  down: 'var(--price-down)',
} as const;

function readFootprintColors(el: Element): FootprintColors {
  const c = readColors(el, COLOR_TOKENS);
  return { ...c, up: rgbOf(c.up), down: rgbOf(c.down) };
}

const toggleClass = (on: boolean) => (on ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:bg-terminal-accent/30');

/**
 * Footprint, the cluster chart (React: FootprintWidget). Candles are built in
 * the widget from the live trade tape, because no exchange serves this shape:
 * trades bucketed by time into candles and by price into levels, the
 * aggressor side picking the column. It covers what the tape buffer holds.
 * The toolbar settings live in the widget config.
 */
export default function Footprint(props: WidgetEnv) {
  const cfg = createMemo(() => readFootprintConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'trades');
  const trades = () => handle()?.trades() ?? NO_TRADES;
  // The step follows the traded range, so the ladder has about 36 rows whatever the price.
  const autoStep = createMemo(() => autoPriceStep(trades()));
  const step = () => autoStep() * cfg().stepMultiplier;
  const candles = createMemo(() => buildFootprintCandles(trades(), timeframeUs(cfg().timeframe), step(), cfg().maxCandles));
  const decimals = () => stepDecimals(step());
  const set = (patch: Partial<FootprintConfig>) => props.setConfig(patch);

  return (
    <div class="flex h-full flex-col" data-pm-footprint="">
      <Show when={props.instrument()} fallback={<NoInstrument />}>
        {(i) => (
          <>
            <div class="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span class="font-medium text-terminal-text">{i().symbol}</span>
              <span class="text-terminal-muted">
                {i().exchange} · {i().market}
              </span>
              <select
                aria-label="Candle length"
                class="rounded border border-terminal-border bg-terminal-accent/30 px-1.5 py-0.5 text-terminal-text"
                onChange={(e) => set({ timeframe: e.currentTarget.value as FootprintTimeframe })}
              >
                <For each={FOOTPRINT_TIMEFRAMES}>
                  {(tf) => (
                    <option value={tf.value} selected={tf.value === cfg().timeframe}>
                      {tf.value}
                    </option>
                  )}
                </For>
              </select>
              <div class="flex overflow-hidden rounded border border-terminal-border">
                <For each={STEP_MULTIPLIERS}>
                  {(m) => (
                    <button type="button" title={`Price step ×${m}`} class={['px-1.5 py-0.5', toggleClass(cfg().stepMultiplier === m)]} onClick={() => set({ stepMultiplier: m })}>
                      ×{m}
                    </button>
                  )}
                </For>
              </div>
              <div class="flex overflow-hidden rounded border border-terminal-border">
                <For each={['numbers', 'profile'] as const}>
                  {(m) => (
                    <button type="button" class={['px-1.5 py-0.5', toggleClass(cfg().mode === m)]} onClick={() => set({ mode: m })}>
                      {m}
                    </button>
                  )}
                </For>
              </div>
              <div class="flex-1" />
              <InlineNumber label="imb" value={cfg().imbalanceRatio} read={(raw) => Math.max(1, Number(raw) || 1)} onCommit={(v) => set({ imbalanceRatio: v })} />
              <InlineNumber label="bars" value={cfg().maxCandles} read={(raw) => Math.min(60, Math.max(1, Number(raw) || 1))} onCommit={(v) => set({ maxCandles: v })} />
              <button type="button" class={['rounded border border-terminal-border px-1.5 py-0.5', toggleClass(cfg().showPOC)]} onClick={() => set({ showPOC: !cfg().showPOC })}>
                POC
              </button>
              <button type="button" class={['rounded border border-terminal-border px-1.5 py-0.5', toggleClass(cfg().showDelta)]} onClick={() => set({ showDelta: !cfg().showDelta })}>
                Δ
              </button>
            </div>

            <Show when={handle()?.error()}>
              {(err) => (
                <div class="mb-2 truncate text-xs text-red-400" title={err().message}>
                  {err().message}
                </div>
              )}
            </Show>

            <div class="min-h-0 flex-grow">
              <Show
                when={candles().length > 0}
                fallback={
                  <div class="flex h-full flex-col items-center justify-center gap-2 text-terminal-muted">
                    <Icon icon={LoaderCircle} class="h-5 w-5 animate-spin" />
                    <span class="text-xs">Waiting for trades…</span>
                  </div>
                }
              >
                <FootprintCanvas candles={candles()} cfg={cfg()} step={step()} decimals={decimals()} tz={props.prefs.state.tz} />
              </Show>
            </div>

            <div class="mt-1 flex items-center gap-2 text-[10px] text-terminal-muted">
              <Icon icon={Grid3x3} size={11} />
              <span>
                {candles().length} bars · step {step() ? step().toFixed(decimals()) : '—'} · built from the live tape ({trades().length} trades buffered)
              </span>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

/** The canvas: sized by its box, redrawn when the candles, the settings, the size or the theme change. */
function FootprintCanvas(props: { candles: readonly FootprintCandle[]; cfg: FootprintConfig; step: number; decimals: number; tz: string }) {
  const [size, setSize] = createSignal({ width: 600, height: 360 });
  let host: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let colors: { theme: number; value: FootprintColors } | undefined;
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
    () => ({ candles: props.candles, cfg: props.cfg, step: props.step, decimals: props.decimals, tz: props.tz, size: size(), theme: themeVersion() }),
    (d) => {
      const ctx = canvas?.getContext('2d');
      if (!canvas || !host || !ctx || d.size.width === 0 || d.size.height === 0) return;
      if (colors?.theme !== d.theme) colors = { theme: d.theme, value: readFootprintColors(host) };
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(d.size.width * dpr);
      canvas.height = Math.round(d.size.height * dpr);
      canvas.style.width = `${d.size.width}px`;
      canvas.style.height = `${d.size.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFootprint(ctx, {
        width: d.size.width,
        height: d.size.height,
        candles: d.candles,
        mode: d.cfg.mode,
        imbalanceRatio: d.cfg.imbalanceRatio,
        showPOC: d.cfg.showPOC,
        showDelta: d.cfg.showDelta,
        step: d.step,
        priceDecimals: d.decimals,
        colors: colors.value,
        volume: formatVolume,
        time: (us) => formatHourMinute(us, d.tz),
      });
    },
  );
  return (
    <div ref={(e) => (host = e)} class="relative h-full w-full bg-terminal-widget text-terminal-text" data-pm-differs="footprint-canvas">
      <canvas ref={(e) => (canvas = e)} class="block" />
    </div>
  );
}

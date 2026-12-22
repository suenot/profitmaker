import { For, Loading, Show, createMemo, createSignal, lazy, onCleanup } from 'solid-js';
import { Clock, RefreshCw } from 'lucide';
import type { Timeframe } from '@profitmaker/types/contract';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { useMarketHandle } from '../market';
import { NoInstrument } from '../parts';
import { CHART_TIMEFRAMES, readChartConfig, type ChartEngine } from './config';
import type { ChartEngineProps, Projection, ReadView } from './engine';
import { themeVersion } from './palette';
import { seriesTitle } from './series';

const ENGINES: Record<ChartEngine, (p: ChartEngineProps) => unknown> = {
  nightvision: lazy(() => import('./NightVisionChart')),
  lightweight: lazy(() => import('./LightweightChart')),
};

// Only a chart that shows news or signals loads their code.
const NewsMarks = lazy(() => import('./NewsMarks').then((m) => ({ default: m.NewsMarks })));
const SignalMarks = lazy(() => import('./SignalMarks').then((m) => ({ default: m.SignalMarks })));

const NO_CANDLES: readonly never[] = [];

/** One mount of a chart engine: a change of any of these draws a new chart. */
interface Mount {
  key: string;
  engine: ChartEngine;
  title: string;
  tz: string;
  theme: number;
}

/**
 * The candlestick chart. The engine is
 * NightVision or TradingView Lightweight Charts, chosen in the settings;
 * either loads on first use. Timeframe, engine and indicators live in the
 * widget config. Scrolling to the oldest candle loads older ones.
 */
export default function Chart(props: WidgetEnv) {
  const cfg = createMemo(() => readChartConfig(props.widget().config));
  const handle = useMarketHandle(props.data, props.instrument, 'candles', () => cfg().timeframe);
  const candles = () => handle()?.candles() ?? NO_CANDLES;
  const indicators = () => cfg().indicators;
  const mount = createMemo((): Mount | undefined => {
    const h = handle();
    const i = props.instrument();
    if (!h || !i) return undefined;
    const m = { engine: cfg().engine, title: seriesTitle(i), tz: props.prefs.state.tz, theme: themeVersion() };
    return { key: JSON.stringify([h.key, m.engine, m.tz, m.theme]), ...m };
  }, { equals: (a: Mount | undefined, b: Mount | undefined) => a?.key === b?.key });
  // What covers the chart while it has no candles. The stream's open candle can
  // come before the history: alone it draws nothing, so the chart still loads.
  const cover = createMemo((): { kind: 'loading' } | { kind: 'error'; message: string } | null => {
    const h = handle();
    if (!h) return null;
    const count = h.candles().length;
    if (count > 1 || (count === 1 && !h.historyPending())) return null;
    const err = h.error();
    return h.status() === 'error' && err ? { kind: 'error', message: err.message } : { kind: 'loading' };
  });
  // What this chart shows, for an agent that asks what is on screen (ui.getFocus).
  let view: ReadView | null = null;
  onCleanup(props.bus.registerChart(() => props.widget().id, () => view?.() ?? null));
  // Where the engine drew the candles, for the marks over them.
  let projection: (() => Projection | null) | null = null;
  const [viewVersion, setViewVersion] = createSignal(0);
  const viewChanged = () => void setViewVersion((v) => v + 1);
  const loadEarlier = () => void handle()?.loadEarlier().catch((err: unknown) => console.warn('[chart] older candles failed', err));

  return (
    // No bottom border: the window's own is right under it.
    <div class="flex h-full flex-col rounded-lg border border-b-0 border-terminal-border bg-terminal-bg" data-pm-chart="">
      <Show when={props.instrument()} fallback={<NoInstrument />}>
        <div class="relative flex-1">
          <div class="absolute right-4 bottom-4 z-10 flex items-center gap-1 rounded-lg border border-terminal-border bg-terminal-bg/90 p-1 shadow-lg backdrop-blur-sm" data-pm-part="timeframe">
            <Icon icon={Clock} size={12} class="pointer-events-none ml-1 h-3 w-3 text-terminal-muted" />
            <select
              aria-label="Timeframe"
              class="min-w-[2.5rem] cursor-pointer appearance-none border-none bg-transparent py-1 pr-1 pl-1 text-sm text-terminal-text outline-none"
              onChange={(e) => props.setConfig({ timeframe: e.currentTarget.value as Timeframe })}
            >
              <For each={CHART_TIMEFRAMES}>
                {(tf) => (
                  <option value={tf} selected={tf === cfg().timeframe} class="bg-terminal-bg text-terminal-text">
                    {tf}
                  </option>
                )}
              </For>
            </select>
          </div>
          <Show when={mount()} keyed>
            {(m) => {
              const Engine = ENGINES[m.engine] as (p: ChartEngineProps) => ReturnType<typeof NoInstrument>;
              return (
                <Loading>
                  <Engine
                    candles={candles}
                    indicators={indicators}
                    title={m.title}
                    tz={m.tz}
                    onNeedEarlier={loadEarlier}
                    exposeView={(read) => (view = read)}
                    exposeProjection={(read) => (projection = read)}
                    onViewChange={viewChanged}
                  />
                </Loading>
              );
            }}
          </Show>
          <Show when={cfg().news}>
            <Loading>
              <NewsMarks env={props} candles={candles()} viewVersion={viewVersion()} view={() => view?.() ?? null} project={() => projection?.() ?? null} />
            </Loading>
          </Show>
          <Show when={cfg().signals}>
            <Loading>
              <SignalMarks env={props} candles={candles()} viewVersion={viewVersion()} project={() => projection?.() ?? null} row={cfg().news ? 1 : 0} />
            </Loading>
          </Show>
          <Show when={cover()}>
            {(c) => (
              <div class="absolute inset-0 flex items-center justify-center bg-terminal-bg/80" data-pm-part="chart-cover">
                <Show
                  when={c().kind === 'error' ? (c() as { message: string }) : null}
                  fallback={
                    <div class="flex items-center gap-2 text-terminal-muted">
                      <Icon icon={RefreshCw} class="h-4 w-4 animate-spin" />
                      Loading chart data...
                    </div>
                  }
                >
                  {(e) => (
                    <div class="text-center text-red-400" role="alert">
                      <div class="font-medium">Chart Error</div>
                      <div class="text-sm">{e().message}</div>
                    </div>
                  )}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}

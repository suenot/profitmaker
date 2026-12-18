import { For, Loading, Match, Switch, lazy, snapshot, useContext } from 'solid-js';
import { Activity, RotateCcw, ShieldCheck } from 'lucide';
import { toast } from 'solid-sonner';
import type { Area } from '@profitmaker/wm-core';
import type { Trade } from '../contract/trade';
import { demoCandles, demoTrades } from '../demo/data';
import { Icon } from '../lib/Icon';
import { formatUs } from '../lib/time';
import { VirtualList } from '../lib/VirtualList';
import { WindowFrame } from '../wm/WindowFrame';
import { LayoutContext, defaultLayout } from '../wm/layout';

const NightChart = lazy(() => import('../chart/NightChart'));

function TradeRow(props: { trade: Trade }) {
  return (
    <div class="grid h-full grid-cols-[1fr_auto_auto] items-center gap-3 px-2 font-mono text-[11px] tabular-nums">
      <span class="text-zinc-400">{formatUs(props.trade.ts_us)}</span>
      <span class={props.trade.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}>{props.trade.price.toFixed(2)}</span>
      <span class="w-16 text-right text-zinc-300">{props.trade.amount.toFixed(5)}</span>
    </div>
  );
}

export default function Terminal() {
  const [layout, actions] = useContext(LayoutContext);
  const trades = demoTrades(100_000);
  const candles = demoCandles(500);
  let work: HTMLElement | undefined;
  // The work area below the header bounds the windows.
  const area = (): Area => {
    const r = work?.getBoundingClientRect();
    return r ? { width: r.width, height: r.bottom, top: r.top } : { width: window.innerWidth, height: window.innerHeight, top: 48 };
  };

  const validate = async () => {
    const { Layout } = await import('../contract/layout');
    const res = Layout.safeParse(snapshot(layout));
    if (res.success) toast.success(`Layout valid: ${res.data.windows.length} windows`);
    else toast.error('Layout invalid');
  };

  return (
    <>
      <main
        ref={(el) => {
          work = el;
        }}
        class="absolute inset-x-0 bottom-0 top-12"
        data-testid="workarea"
      />
      <For each={layout.windows}>
        {(win) => (
          <WindowFrame win={win} area={area}>
            <Switch>
              <Match when={win.kind === 'trades'}>
                <VirtualList items={trades} rowHeight={22} class="h-full">
                  {(t) => <TradeRow trade={t} />}
                </VirtualList>
              </Match>
              <Match when={win.kind === 'chart'}>
                <Loading fallback={<p class="p-3 text-xs text-zinc-400">Loading chart…</p>}>
                  <NightChart candles={candles} />
                </Loading>
              </Match>
              <Match when={win.kind === 'notes'}>
                <div class="flex h-full flex-col gap-3 p-3 text-xs text-zinc-300">
                  <p class="flex items-center gap-1.5">
                    <Icon icon={Activity} class="text-emerald-400" /> 100 000 demo trades, integer µs timestamps.
                  </p>
                  <div class="flex gap-2">
                    <button type="button" class="btn" onClick={() => void validate()}>
                      <Icon icon={ShieldCheck} /> Validate layout
                    </button>
                    <button type="button" class="btn" onClick={() => actions.reset(defaultLayout())}>
                      <Icon icon={RotateCcw} /> Reset
                    </button>
                  </div>
                </div>
              </Match>
            </Switch>
          </WindowFrame>
        )}
      </For>
    </>
  );
}

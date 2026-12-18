import { onSettled } from 'solid-js';
import { NightVision } from 'night-vision';
import type { Candle } from '../demo/data';

export interface NightChartProps {
  candles: Candle[];
}

/** night-vision 0.4 inside a Solid component: created after mount, destroyed on dispose. */
export default function NightChart(props: NightChartProps) {
  const id = `chart-${crypto.randomUUID()}`;
  let host!: HTMLDivElement;
  onSettled(() => {
    const rect = host.getBoundingClientRect();
    const chart = new NightVision(id, {
      id,
      width: Math.max(100, Math.floor(rect.width)),
      height: Math.max(100, Math.floor(rect.height)),
      autoResize: true,
      colors: { back: '#0b0e11', grid: '#1c2127' },
      data: {
        panes: [
          {
            overlays: [
              {
                name: 'DEMO/USDT',
                type: 'Candles',
                main: true,
                data: props.candles,
                settings: {},
                props: { colorCandleUp: '#16a34a', colorCandleDw: '#dc2626', colorWickUp: '#16a34a', colorWickDw: '#dc2626' },
              },
            ],
          },
        ],
      },
    });
    return () => chart.destroy?.();
  });
  return (
    <div
      ref={(el) => {
        host = el;
      }}
      id={id}
      class="h-full w-full"
      data-testid="chart"
    />
  );
}

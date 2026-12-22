import { For, Show, createMemo, createSignal } from 'solid-js';
import type { AssetRow } from '../../portfolio/holdings';
import { sectorPath, slices } from './donut';

/** Shared by Balance and User Balances. */

/** Amounts as the React widget shows them: more decimals for small amounts. */
export function fmtAmount(n: number): string {
  if (!n) return '0';
  if (n < 0.001) return n.toFixed(8);
  if (n < 1) return n.toFixed(6);
  if (n < 1000) return n.toFixed(4);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export const fmtUsd = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Coins whose logo failed to load in this page: rows are drawn again on each price update, and they do not ask again. */
const noLogo = new Set<string>();

/** The coin's logo from logos.marketmaker.cc; its first letters when there is none. Small: beside the coin's name in a line of text, so without letters. */
export function CoinIcon(props: { currency: string; small?: boolean }) {
  const [failed, setFailed] = createSignal(noLogo.has(props.currency));
  return (
    <Show
      when={!failed()}
      fallback={
        <Show when={!props.small}>
          <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-terminal-accent/40 text-[10px] font-medium">{props.currency.slice(0, 3)}</span>
        </Show>
      }
    >
      <img
        src={`https://logos.marketmaker.cc/coin-logos/sm/${props.currency.toLowerCase()}.webp`}
        alt=""
        width={props.small ? 14 : 24}
        height={props.small ? 14 : 24}
        loading="lazy"
        class={props.small ? 'h-3.5 w-3.5 shrink-0 rounded-full' : 'h-6 w-6 shrink-0 rounded-full'}
        onError={() => {
          noLogo.add(props.currency);
          setFailed(true);
        }}
      />
    </Show>
  );
}

/** The allocation: one slice per priced asset, the table below is its legend. */
export function Donut(props: { rows: readonly AssetRow[] }) {
  const parts = createMemo(() => slices(props.rows, (r) => r.usdValue));
  return (
    <Show when={parts().length > 0}>
      <div class="mb-3 flex h-40 shrink-0 justify-center @lg:mb-0 @lg:self-start" data-pm-portfolio-donut="">
        <svg viewBox="0 0 160 160" width="160" height="160" role="img" aria-label="Allocation by asset">
          <For each={parts()}>
            {(s) => (
              <Show
                when={parts().length > 1}
                fallback={<circle cx="80" cy="80" r="57" fill="none" stroke={s.item.color} stroke-width="30"><title>{`${s.item.currency} · ${fmtUsd(s.item.usdValue)} · ${s.item.pct.toFixed(1)}%`}</title></circle>}
              >
                <path d={sectorPath(80, 80, 42, 72, s.a0, s.a1)} fill={s.item.color}>
                  <title>{`${s.item.currency} · ${fmtUsd(s.item.usdValue)} · ${s.item.pct.toFixed(1)}%`}</title>
                </path>
              </Show>
            )}
          </For>
        </svg>
      </div>
    </Show>
  );
}

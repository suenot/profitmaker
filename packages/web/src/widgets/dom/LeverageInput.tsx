import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { OrderLeverage } from '../leverage';

/** The leverage next to the order quantity, on exchanges where each order names its own. */
export function LeverageInput(props: { leverage: OrderLeverage }): JSX.Element {
  const hint = () => {
    const max = props.leverage.max();
    return `Leverage of each entry${max ? `, up to ${max}x` : ''}. Empty: the exchange's default. Place Order uses the same one for this account and pair.`;
  };
  return (
    <Show when={props.leverage.on()}>
      <label class="flex items-center gap-1 text-terminal-muted" title={props.leverage.problem() ?? hint()}>
        lev
        <input
          value={props.leverage.text()}
          inputmode="numeric"
          autocomplete="off"
          aria-label="Order leverage"
          aria-invalid={props.leverage.problem() ? 'true' : 'false'}
          placeholder="default"
          onInput={(e) => props.leverage.setText(e.currentTarget.value)}
          onChange={() => props.leverage.commit()}
          class={['w-14 rounded border bg-terminal-accent/30 px-1 py-0.5 text-terminal-text outline-none placeholder:text-terminal-muted', props.leverage.problem() ? 'border-red-500' : 'border-terminal-border']}
        />
        x
      </label>
    </Show>
  );
}

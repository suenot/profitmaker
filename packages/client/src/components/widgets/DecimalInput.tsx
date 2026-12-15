import React, { useEffect, useState } from 'react';
import { formatDecimal, isDecimalDraft, parseDecimalDraft, roundToStep } from '../../utils/orderMath';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'step'> & {
  value: number | undefined;
  onValue: (value: number | undefined) => void;
  /** Arrow Up/Down move the value by this step, snapped to its grid. */
  step?: number;
};

/**
 * Numeric input for order fields. It keeps the text the user is typing ("0",
 * "0.", "0.05") and reports the parsed number, so leading zeros and a trailing
 * separator survive. When the value changes from outside (stepper buttons, a
 * retarget reset, a % button) the text follows it.
 */
export function DecimalInput({ value, onValue, step, onKeyDown, ...rest }: Props) {
  const [draft, setDraft] = useState(() => formatDecimal(value));

  useEffect(() => {
    // Our own typing produces a value equal to the parsed draft: keep the draft.
    if ((parseDecimalDraft(draft) ?? 0) !== (value ?? 0)) setDraft(formatDecimal(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={draft}
      onChange={(e) => {
        const next = e.target.value.trim();
        if (!isDecimalDraft(next)) return;
        setDraft(next);
        onValue(parseDecimalDraft(next));
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented || !step || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const moved = (value ?? 0) + (e.key === 'ArrowUp' ? step : -step);
        const snapped = roundToStep(moved, step, 'nearest');
        setDraft(formatDecimal(snapped));
        onValue(snapped || undefined);
      }}
    />
  );
}

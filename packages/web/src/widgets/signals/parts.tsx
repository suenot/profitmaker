import { CircleCheck, CircleDashed, CircleDot, CircleSlash, CircleX, Circle, type IconNode } from 'lucide';
import type { SignalState } from '@profitmaker/types/contract';
import { Icon } from '../../ui/Icon';

const ICONS: Readonly<Record<SignalState, IconNode>> = {
  confirmed: CircleCheck,
  at_level: CircleDot,
  approaching: CircleDashed,
  invalidated: CircleX,
  inactive: Circle,
};

/**
 * Where a rule stands, as a circle that fills up. Not green or red: those mean
 * buy and sell here, and a confirmed signal can be either.
 */
export function StateIcon(props: { state: SignalState | null }) {
  return <Icon icon={props.state === null ? CircleSlash : ICONS[props.state]} size={13} class={props.state === 'confirmed' ? 'shrink-0 text-brand' : 'shrink-0'} />;
}

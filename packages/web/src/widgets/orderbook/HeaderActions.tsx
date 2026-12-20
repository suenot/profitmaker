import { BookOpen, ChartArea, type IconNode } from 'lucide';
import { Icon } from '../../ui/Icon';
import type { WidgetEnv } from '../env';
import { readOrderBookConfig, type OrderBookView } from './book';

/** Book / Depth switch in the order book's title bar. */
export function OrderBookHeaderActions(props: WidgetEnv) {
  const view = () => readOrderBookConfig(props.widget().config).view;
  const button = (target: OrderBookView, label: string, icon: IconNode) => (
    <button
      type="button"
      onClick={() => props.setConfig({ view: target })}
      class={['rounded-sm p-1 transition-colors', view() === target ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:bg-terminal-widget/50 hover:text-terminal-text']}
      title={label}
      aria-label={label}
      aria-pressed={view() === target ? 'true' : 'false'}
      data-pm-part={`view-${target}`}
    >
      <Icon icon={icon} size={14} />
    </button>
  );
  return (
    <div class="flex items-center gap-0.5">
      {button('book', 'Order book', BookOpen)}
      {button('depth', 'Depth chart', ChartArea)}
    </div>
  );
}

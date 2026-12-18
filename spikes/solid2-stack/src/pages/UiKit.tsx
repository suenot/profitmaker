import { createSignal } from 'solid-js';
import { Dialog } from '@kobalte/core/dialog';
import { DropdownMenu } from '@kobalte/core/dropdown-menu';
import { Select } from '@kobalte/core/select';
import { Tooltip } from '@kobalte/core/tooltip';
import { ChevronDown, Info, X } from 'lucide';
import { toast } from 'solid-sonner';
import { Icon } from '../lib/Icon';

const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];

export default function UiKit() {
  const [timeframe, setTimeframe] = createSignal('1h');
  return (
    <section class="mx-auto flex max-w-xl flex-col items-start gap-6 px-4 pt-20">
      <h1 class="text-lg font-semibold">UI kit on Solid 2</h1>

      <Dialog>
        <Dialog.Trigger class="btn">Open dialog</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay class="fixed inset-0 z-[30000] bg-black/60" />
          <div class="fixed inset-0 z-[30001] flex items-center justify-center">
            <Dialog.Content class="w-80 rounded-md border border-terminal-border bg-terminal-surface p-4">
              <div class="flex items-center justify-between">
                <Dialog.Title class="font-semibold">Rename widget</Dialog.Title>
                <Dialog.CloseButton class="rounded p-1 hover:bg-zinc-800" aria-label="Close">
                  <Icon icon={X} />
                </Dialog.CloseButton>
              </div>
              <Dialog.Description class="mt-2 text-sm text-zinc-400">A Kobalte dialog.</Dialog.Description>
            </Dialog.Content>
          </div>
        </Dialog.Portal>
      </Dialog>

      <DropdownMenu>
        <DropdownMenu.Trigger class="btn">
          Widget menu <Icon icon={ChevronDown} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="z-[30000] min-w-44 rounded-md border border-terminal-border bg-terminal-surface p-1">
            <DropdownMenu.Item class="menu-item" onSelect={() => toast.success('Layout saved')}>
              Save layout
            </DropdownMenu.Item>
            <DropdownMenu.Item class="menu-item" onSelect={() => toast('Widget duplicated')}>
              Duplicate
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>

      <div class="flex items-center gap-3">
        <Select<string>
          options={TIMEFRAMES}
          value={timeframe()}
          onChange={(v) => {
            if (v) setTimeframe(v);
          }}
          itemComponent={(p) => (
            <Select.Item item={p.item} class="menu-item">
              <Select.ItemLabel>{p.item.rawValue}</Select.ItemLabel>
            </Select.Item>
          )}
        >
          <Select.Trigger class="btn" aria-label="Timeframe">
            <Select.Value<string>>{(state) => state.selectedOption()}</Select.Value>
            <Select.Icon>
              <Icon icon={ChevronDown} />
            </Select.Icon>
          </Select.Trigger>
          <Select.Portal>
            <Select.Content class="z-[30000] rounded-md border border-terminal-border bg-terminal-surface p-1">
              <Select.Listbox />
            </Select.Content>
          </Select.Portal>
        </Select>
        <span class="text-sm text-zinc-400" data-testid="timeframe">
          Selected: {timeframe()}
        </span>
      </div>

      <Tooltip>
        <Tooltip.Trigger class="btn" aria-label="Help">
          <Icon icon={Info} />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content class="z-[30000] rounded bg-zinc-800 px-2 py-1 text-xs">Tooltip on Solid 2</Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip>
    </section>
  );
}

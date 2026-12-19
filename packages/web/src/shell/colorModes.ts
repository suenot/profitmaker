import { Monitor, Moon, Sun, type IconNode } from 'lucide';
import type { ColorMode } from '../appearance/appearance';

export const COLOR_MODES: { id: ColorMode; label: string; icon: IconNode }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'Auto', icon: Monitor },
];

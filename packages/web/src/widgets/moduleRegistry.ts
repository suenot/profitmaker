import { createSignal } from 'solid-js';
import type { WidgetDefinition } from '@profitmaker/module-sdk/v2';

/** A widget a loaded module registered: its definition and the module it came from. */
export interface ModuleWidgetEntry {
  moduleId: string;
  def: WidgetDefinition;
}

const [entries, setEntries] = createSignal<ReadonlyMap<string, ModuleWidgetEntry>>(new Map());

/** Module widgets by type (reactive). */
export const moduleWidgets = entries;

/** The module widget of a type, if a loaded module registered it. */
export function moduleWidget(type: string): ModuleWidgetEntry | undefined {
  return entries().get(type);
}

/** Replaces the module widgets with the loaded modules' ones. */
export function setModuleWidgets(next: ReadonlyMap<string, ModuleWidgetEntry>): void {
  setEntries(next);
}

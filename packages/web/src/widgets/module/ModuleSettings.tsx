import type { WidgetEnv } from '../env';
import ModuleWidgetBody from './ModuleWidget';

/** A module widget's settings panel (`WidgetDefinition.settings`), mounted like its body. */
export default function ModuleWidgetSettings(props: WidgetEnv) {
  return <ModuleWidgetBody {...props} part="settings" />;
}

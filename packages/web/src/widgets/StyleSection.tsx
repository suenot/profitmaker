import { BOOK_STYLES, ROW_HEIGHTS, TAPE_STYLES, type WidgetLookOverride } from './look';
import { SelectField, SettingsSection } from './parts';

const PRESET = 'preset';

/**
 * The Style block of a book or tape: rows style and row height. "Preset"
 * follows the terminal theme; any other value sticks to this widget.
 */
export function StyleSection(props: { kind: 'book' | 'tape'; look: WidgetLookOverride | undefined; onChange: (look: WidgetLookOverride | undefined) => void }) {
  const styles = () => (props.kind === 'book' ? BOOK_STYLES : TAPE_STYLES);
  const set = (patch: WidgetLookOverride) => {
    const next: WidgetLookOverride = { ...props.look, ...patch };
    for (const k of Object.keys(next) as (keyof WidgetLookOverride)[]) if (next[k] === undefined) delete next[k];
    props.onChange(Object.keys(next).length ? next : undefined);
  };
  return (
    <SettingsSection title="Style" hint="Preset follows the theme preset">
      <div class="grid grid-cols-2 gap-3">
        <SelectField<string>
          label="Rows"
          value={props.look?.[props.kind] ?? PRESET}
          options={[{ value: PRESET, label: 'Preset' }, ...styles().map((s) => ({ value: s.id, label: s.label }))]}
          onChange={(v) => set({ [props.kind]: v === PRESET ? undefined : v } as WidgetLookOverride)}
        />
        <SelectField<string>
          label="Row height"
          value={props.look?.rowHeight !== undefined ? String(props.look.rowHeight) : PRESET}
          options={[{ value: PRESET, label: 'Preset' }, ...ROW_HEIGHTS.map((h) => ({ value: String(h), label: `${h}px` }))]}
          onChange={(v) => set({ rowHeight: v === PRESET ? undefined : Number(v) })}
        />
      </div>
    </SettingsSection>
  );
}

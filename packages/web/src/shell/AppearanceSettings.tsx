import { For, Show } from 'solid-js';
import { Check } from 'lucide';
import { ACCENTS, FONTS, PRICE_COLORS, RADII, SCALES, type ThemeMode } from '../appearance/appearance';
import type { CatalogTheme } from '../appearance/catalog';
import { Icon } from '../ui/Icon';
import { Section, Segmented, Switch, onRadioKeys } from '../ui/controls';
import { Sheet } from '../ui/Sheet';
import { TERMINAL_THEMES, type AppearanceState } from './appearanceState';
import { COLOR_MODES } from './colorModes';


/** A theme card drawn from the catalog colors, so it previews that theme in this mode. */
function ThemeCard(props: { theme: CatalogTheme; mode: ThemeMode; active: boolean; onPick: () => void }) {
  const c = () => {
    const [bg, surface, accent, text] = props.theme[props.mode];
    const t = props.theme.terminal[props.mode];
    return { bg, surface, accent, text, muted: t.muted ?? text, border: t.border ?? surface, up: t.positive ?? '#16a34a', down: t.negative ?? '#dc2626' };
  };
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.active ? 'true' : 'false'}
      tabindex={props.active ? 0 : -1}
      data-theme-card={props.theme.id}
      class={`overflow-hidden rounded-ui border text-left transition-colors ${props.active ? 'border-brand-text ring-1 ring-brand-text' : 'border-terminal-border hover:border-terminal-muted'}`}
      onClick={() => props.onPick()}
    >
      <span class="block p-2" style={{ background: c().bg }} aria-hidden="true">
        <span class="flex h-10 gap-1 rounded-sm border p-1.5" style={{ background: c().surface, 'border-color': c().border }}>
          <span class="flex flex-1 flex-col justify-between">
            <span class="h-1 w-8 rounded-full" style={{ background: c().text }} />
            <span class="h-1 w-5 rounded-full" style={{ background: c().muted }} />
            <span class="h-1.5 w-3 rounded-full" style={{ background: c().accent }} />
          </span>
          <span class="flex items-end gap-0.5">
            <span class="h-3 w-1 rounded-[1px]" style={{ background: c().up }} />
            <span class="h-5 w-1 rounded-[1px]" style={{ background: c().up }} />
            <span class="h-2 w-1 rounded-[1px]" style={{ background: c().down }} />
            <span class="h-4 w-1 rounded-[1px]" style={{ background: c().up }} />
          </span>
        </span>
      </span>
      <span class="flex items-center justify-between border-t border-terminal-border px-2 py-1.5 text-xs text-terminal-text">
        {props.theme.name}
        <Show when={props.active}>
          <Icon icon={Check} size={12} class="text-brand-text" />
        </Show>
      </span>
    </button>
  );
}

function ThemePicker(props: { mode: ThemeMode; value: string; onChange: (id: string) => void }) {
  return (
    <div role="radiogroup" aria-label={`${props.mode} theme`} class="grid grid-cols-2 gap-2" onKeyDown={onRadioKeys}>
      <For each={TERMINAL_THEMES}>{(t) => <ThemeCard theme={t} mode={props.mode} active={t.id === props.value} onPick={() => props.onChange(t.id)} />}</For>
    </div>
  );
}

/**
 * Appearance settings: which catalog theme each mode uses, accent, price
 * colors, corners, font, size, texture. Non-modal: the terminal behind it
 * previews every change.
 */
export function AppearanceSettings(props: { open: boolean; onOpenChange: (v: boolean) => void; state: AppearanceState }) {
  const a = () => props.state.appearance();
  const update = props.state.update;
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      modal={false}
      title="Appearance"
      description="Changes apply right away and are saved on this device."
      testid="appearance-settings"
      footer={
        <button type="button" class="text-xs text-terminal-muted underline-offset-4 hover:text-terminal-text hover:underline" onClick={() => props.state.reset()}>
          Reset to defaults
        </button>
      }
    >
      <div class="space-y-6 px-5 py-5">
        <Section title="Mode">
          <Segmented label="Mode" value={a().mode} options={COLOR_MODES} onChange={(mode) => update({ mode })} />
        </Section>
        <Section title="Dark theme" hint={props.state.active().mode === 'dark' ? 'In use now' : 'Used in dark mode'}>
          <ThemePicker mode="dark" value={a().darkTheme} onChange={(darkTheme) => update({ darkTheme })} />
        </Section>
        <Section title="Light theme" hint={props.state.active().mode === 'light' ? 'In use now' : 'Used in light mode'}>
          <ThemePicker mode="light" value={a().lightTheme} onChange={(lightTheme) => update({ lightTheme })} />
        </Section>
        <Section title="Accent" hint="Buttons, active tab, focus and selection">
          <div role="radiogroup" aria-label="Accent" class="flex flex-wrap items-center gap-2" onKeyDown={onRadioKeys}>
            <For each={ACCENTS}>
              {(acc) => {
                const ring = () => (a().accent === acc.id ? 'ring-2 ring-brand-text ring-offset-2 ring-offset-terminal-widget' : '');
                return acc.id === 'custom' ? (
                  <label
                    title="Custom colour"
                    class={`relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border border-terminal-border ${ring()}`}
                    style={{ background: 'conic-gradient(#f43f5e, #f59e0b, #b9f34c, #22d3ee, #6366f1, #d946ef, #f43f5e)' }}
                  >
                    <input
                      type="color"
                      aria-label="Custom accent colour"
                      value={a().customAccent}
                      class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      onInput={(e) => update({ accent: 'custom', customAccent: e.currentTarget.value })}
                      onClick={() => update({ accent: 'custom' })}
                    />
                    <Show when={a().accent === 'custom'}>
                      <span class="absolute inset-[7px] rounded-full border-2 border-white" style={{ background: a().customAccent }} />
                    </Show>
                  </label>
                ) : (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={a().accent === acc.id ? 'true' : 'false'}
                    aria-label={acc.label}
                    title={acc.id === 'palette' ? 'Theme accent' : acc.label}
                    class={`flex h-7 w-7 items-center justify-center rounded-full border border-terminal-border text-[10px] text-terminal-muted ${ring()}`}
                    style={acc.swatch ? { background: acc.swatch } : {}}
                    onClick={() => update({ accent: acc.id })}
                  >
                    {acc.id === 'palette' ? 'A' : ''}
                  </button>
                );
              }}
            </For>
          </div>
        </Section>
        <Section title="Price colours" hint={PRICE_COLORS.find((p) => p.id === a().priceColors)?.hint}>
          <div role="radiogroup" aria-label="Price colours" class="grid grid-cols-3 gap-2" onKeyDown={onRadioKeys}>
            <For each={PRICE_COLORS}>
              {(p) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={a().priceColors === p.id ? 'true' : 'false'}
                  tabindex={a().priceColors === p.id ? 0 : -1}
                  class={`flex flex-col items-center gap-1.5 rounded-ui border px-2 py-2 text-xs transition-colors ${a().priceColors === p.id ? 'border-brand-text text-terminal-text' : 'border-terminal-border text-terminal-muted hover:text-terminal-text'}`}
                  onClick={() => update({ priceColors: p.id })}
                >
                  <span class="flex items-end gap-0.5" aria-hidden="true">
                    <span class="h-3 w-1.5 rounded-[1px]" style={{ background: p.id === 'colorblind' ? 'hsl(211 90% 56%)' : p.id === 'inverted' ? 'var(--negative)' : 'var(--positive)' }} />
                    <span class="h-5 w-1.5 rounded-[1px]" style={{ background: p.id === 'colorblind' ? 'hsl(211 90% 56%)' : p.id === 'inverted' ? 'var(--negative)' : 'var(--positive)' }} />
                    <span class="h-4 w-1.5 rounded-[1px]" style={{ background: p.id === 'colorblind' ? 'hsl(30 95% 55%)' : p.id === 'inverted' ? 'var(--positive)' : 'var(--negative)' }} />
                  </span>
                  {p.label}
                </button>
              )}
            </For>
          </div>
        </Section>
        <Section title="Corners">
          <Segmented label="Corners" value={a().radius} options={RADII} onChange={(radius) => update({ radius })} />
        </Section>
        <Section title="Font">
          <Segmented label="Font" value={a().font} options={FONTS} onChange={(font) => update({ font })} />
        </Section>
        <Section title="Interface size">
          <Segmented label="Interface size" value={a().scale} options={SCALES} onChange={(scale) => update({ scale })} />
        </Section>
        <div class="flex items-center justify-between gap-4">
          <div>
            <h3 class="text-xs font-medium uppercase tracking-wide text-terminal-muted">Texture</h3>
            <p class="mt-0.5 text-xs text-terminal-muted/80">Fine film grain over the terminal</p>
          </div>
          <Switch checked={a().grain} onChange={(grain) => update({ grain })} label="Texture" />
        </div>
      </div>
    </Sheet>
  );
}

export default AppearanceSettings;

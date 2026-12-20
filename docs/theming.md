# Theming

The terminal keeps its original look by default: the Graphite dark palette,
the system font, 8px widget corners and no texture. Everything below is opt-in.

## What the user controls

The **Appearance** button in the top bar switches between Light, Dark and Auto.
Auto follows the operating system and changes live when the OS switches.

**Customize…** in the same menu opens the Appearance panel. It is non-modal, so
every change previews on the terminal behind it.

| Setting | Options | Attribute on `<html>` |
|---|---|---|
| Dark theme | Graphite, Onyx, Gold, Dusk, Ladder night (every terminal theme of the catalog, dark) | `data-theme` |
| Light theme | Light, Daylight, Gold light, Dusk light, Ladder (the same themes, light) | `data-theme` |
| Accent | Theme, lime, blue, violet, orange, pink, custom colour | `data-accent`, or inline vars for custom |
| Price colours | Green up, Red up, Blue / orange (colour-blind safe) | `data-price` |
| Corners | Theme, Square, Small, Medium, Round | `data-radius` |
| Font | Default, Geist, Mono | `data-font` |
| Interface size | Compact (14px), Default (16px), Large (18px) | `data-scale` |
| Texture | Film grain on or off | `data-grain="on"` |

Attributes are left off for the default value, such as `accent: 'palette'`.

Graphite and Light are the original look. The other palettes are presets: each
brings its own colours, window chrome (header height and colour, borders,
shadows, fonts) and a layout for the order book and the trades tape. Ids of
removed palettes (`midnight`, `oled`, `amber`, `paper`) fall back to Graphite
or Light.

All palettes come from the themes catalog at
[themes.marketmaker.cc](https://themes.marketmaker.cc), the single source of
truth for themes, shared with the SolidJS client and the agent site. The
terminal keeps no colour values of its own.

Settings are saved per device in `localStorage` under `appearance.v2` as JSON.
The older keys `themeId` and `theme` are migrated on load; they and the old
`appearance` key are removed on the next save.

## How it works

Colours are CSS custom properties holding HSL channels (`217.5 14.29% 10.98%`),
so Tailwind can add opacity: `bg-terminal-accent/50`.

| Piece | File | Role |
|---|---|---|
| Catalog | themes.marketmaker.cc (`/index/themes.json`, `/css/<id>.css`) | Every theme of kind `terminal`: colours in light and dark, fonts, radii, window chrome, book and tape layout. |
| Build plugin | `packages/client/vite/themesPlugin.ts` | Reads the catalog once per build (through `packages/web/vite/themesPlugin.ts`, which keeps the last good copy for builds without the internet). It writes one `[data-theme="<id>"]` block per palette into `index.css` at the `@pm-react-themes` marker, with the hex values turned into HSL channels. It also writes the preset list (`virtual:pm-react-themes`) and the palette ids of the pre-paint script. |
| Options | `packages/client/src/index.css` | One rule per option attribute and the aliases below. |
| Registry | `packages/client/src/lib/themes.ts` | Presets (from the catalog), option lists, `Appearance` type, load/save, `applyAppearance()`. |
| React API | `packages/client/src/hooks/useTheme.tsx` | `ThemeProvider` and `useTheme()`. |
| Settings UI | `packages/client/src/components/AppearanceSettings.tsx` | The Appearance panel. |
| Pre-paint script | `packages/client/index.html` | Applies the saved appearance before the first paint, so there is no flash. Keep it in sync with `applyAppearance()`; its `known` palette list is written at build. |

`applyAppearance(appearance)` resolves Auto, sets `data-theme` and the class
`dark` or `light` (for Tailwind `dark:` variants), sets the option attributes
and returns the palette in use.

## Tokens

Each catalog theme gives two palettes, dark and light. A theme the React client
had before the catalog keeps its ids (`dark` and `light` for Graphite, `onyx`
and `daylight`, `gold`, `dusk`, `ladder-night` and `ladder`); any other
theme is `<id>` in dark and `<id>-light` in light. Every palette defines these
variables:

| Variable | Tailwind class | Use |
|---|---|---|
| `--terminal-bg` | `bg-terminal-bg` | Page background |
| `--terminal-widget` | `bg-terminal-widget` | Widget and panel background |
| `--terminal-accent` | `bg-terminal-accent` | Hover, selected and secondary surfaces |
| `--terminal-text` | `text-terminal-text` | Main text |
| `--terminal-muted` | `text-terminal-muted` | Secondary text and icons |
| `--terminal-border` | `border-terminal-border` | Borders and dividers |
| `--palette-positive` | none | Buy, profit, rising price |
| `--palette-negative` | none | Sell, loss, falling price |
| `--chart-grid` | none | Chart grid lines |

From the catalog: `--terminal-bg`, `--terminal-widget` and `--terminal-text` are
the theme's bg, surface and text. `--terminal-accent` is `raised`, and the rest
are `muted`, `border`, `positive`, `negative` and `chartGrid` of the theme's
`terminal` block.

Components use `text-terminal-positive` and `text-terminal-negative`. Those are
derived from the palette pair, so the price colour setting can swap or replace
them.

A palette may also set the variables below. The plugin writes each one the
catalog gives: the brand is the theme's accent, its ink is the
`--accent-ink` the catalog computes for contrast, and the brand text is
`accentText`. The radius comes from `radiusControl`, the window chrome from
`terminal.style` and `windowHeader*`, and the book colours from `bookAsk`,
`bookBid`, `bookVolume` and `book*Text`. One catalog fill serves both the
depth bars and the ladder zones. `--palette-window` (`window`) is the fill of
a dark widget.

| Variable | Default when missing | Use |
|---|---|---|
| `--terminal-brand` | `--terminal-text` | Primary buttons (`--primary`) |
| `--terminal-brand-ink` | `--terminal-bg` | Text on primary buttons |
| `--terminal-brand-text` | `--terminal-muted` | Brand colour as text: focus ring |
| `--palette-radius` | `0.5rem` | Control corner radius (`--radius`) |
| `--palette-widget-radius` | `8px` | Widget corner radius (`--widget-radius`) |
| `--palette-header-h` | `2.5rem` | Widget header height |
| `--palette-header-bg` | accent at 60% | Widget header background |
| `--palette-header-text` / `--palette-header-muted` | text / muted | Header title and icon colours |
| `--palette-widget-border` | `--terminal-border` | Widget border colour |
| `--palette-shadow` | the original shadow | Widget shadow (`none` for flat presets) |
| `--palette-widget-pad` | `0.75rem` | Padding inside widgets that have padding |
| `--palette-font` / `--palette-num-font` | inherit / monospace | Interface font and the font for numbers |
| `--palette-row-font` | `0.75rem` | Font size in order book and tape rows |
| `--palette-book-ask-text` / `-bid-text` | negative / positive | Price text in the book |
| `--palette-book-ask-bar` / `-bid-bar` | negative / positive at 18% | Depth bars |
| `--palette-book-ask-zone` / `-bid-zone` | negative / positive at 12% | Ladder row backgrounds, tinted tape |
| `--palette-book-volume-bar` | muted at 35% | Ladder volume bars |
| `--palette-window` | widget at 95% | Widget fill in dark palettes |

Components read the aliases without the `palette-` prefix (`--widget-header-h`,
`--book-ask-bar` and so on), defined once in the `[data-theme]` block. The
accent and corner settings override the radius and brand values.

The shadcn/ui tokens (`--background`, `--card`, `--primary`, `--ring` and the
rest) are aliases of the terminal tokens, declared once in `index.css`. A new
palette does not set them.

## Using the theme in a component

Use the Tailwind classes. Do not write hex colours or palette classes such as
`bg-gray-800` or `text-green-500`: they ignore the active theme.

```tsx
<div className="bg-terminal-widget border border-terminal-border text-terminal-text">
  <span className="text-terminal-positive">+2.4%</span>
</div>
```

In React:

```tsx
import { useTheme } from '@/hooks/useTheme';

const { theme, themeId, appearance, setMode, updateAppearance } = useTheme();
// theme:   'dark' | 'light'  (Auto already resolved)
// themeId: palette in use, e.g. 'dark'
setMode('system');
updateAppearance({ accent: 'blue', priceColors: 'colorblind' });
```

The chart widget keeps its own canvas colours for light and dark (see
`getChartColors` in `widgets/Chart.tsx`).

## Widget look

A preset also sets `widgets` in `THEMES`, from the catalog's `terminal.style`:

| Field | Values | Meaning |
|---|---|---|
| `book` | `classic`, `bars`, `ladder` | Order book rows: the original rows, depth bars, or a ladder with zone backgrounds and volume bars |
| `tape` | `classic`, `plain`, `tinted` | Trades rows: the original soft tint, coloured text only, or zone backgrounds |
| `rowHeight` | 16, 18, 20, 24 | Row height in px |

`useWidgetLook(override)` returns the look for one widget. Each order book and
trades widget has a Style section in its settings; "Preset" follows the theme,
any other choice is stored in that widget's `look`.

## Adding or changing a palette

Themes are edited in the themes catalog, not here: add or change a theme of
kind `terminal` in its `data/themes.json` (repo suenot/crypto-themes), run its
`bun test` and deploy it. The next build of the terminal picks it up, in both
clients, with no code change here. The Appearance panel shows a new theme in
dark and light with a preview card.

Check text contrast on `--terminal-bg` and `--terminal-widget` (WCAG AA: 4.5:1
for `--terminal-text`), and check that positive and negative stay
distinguishable on both surfaces.

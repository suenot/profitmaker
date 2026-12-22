# Theming

The terminal opens in the Graphite dark theme with the default font, 8px window corners
and no texture. Everything below is the user's choice.

## What the user controls

The **Appearance** button in the top bar switches between Light, Dark and Auto.
Auto follows the operating system and changes live when the OS switches.

**Customize…** in the same menu opens the Appearance panel. It is non-modal, so
every change previews on the terminal behind it.

| Setting | Options | Attribute on `<html>` |
|---|---|---|
| Mode | Light, Dark, Auto | `data-mode` (`light` or `dark`) and a class of the same name |
| Dark theme | Every terminal theme of the catalog, its dark side | `data-theme` |
| Light theme | The same themes, their light side | `data-theme` |
| Accent | Theme, Lime, Blue, Violet, Orange, Pink, Custom | `data-accent` |
| Price colours | Green up, Red up, Blue / orange (readable with red-green colour blindness) | `data-price` |
| Corners | Theme, Square, Small, Medium, Round | `data-radius` |
| Font | Theme, Geist, Mono | `data-font` |
| Interface size | Compact (14px), Default (16px), Large (18px) | `data-scale` |
| Texture | Film grain on or off | `data-grain="on"` |

An attribute is left off for the default value. The choice is part of the `prefs`
document in the browser's IndexedDB ([state](state-management.md)), one per device.

Themes come from the catalog at [themes.marketmaker.cc](https://themes.marketmaker.cc),
which the ecosystem's sites share. Each one brings colours in light and dark, window
chrome (header height, borders, shadow, fonts) and a look for the order book and the
trades tape. The terminal keeps no theme colours of its own.

## How it works

| Piece | File | Role |
|---|---|---|
| Catalog | themes.marketmaker.cc (`/index/themes.json`, `/css/<id>.css`) | Every theme of kind `terminal` |
| Build plugin | `packages/web/vite/themesPlugin.ts` | Reads the catalog once per build and bundles the themes and their stylesheets, so the page asks no other origin for them. Keeps the last good copy for builds without the internet; `PM_THEMES_URL` points at another catalog |
| Stylesheet | `packages/web/src/styles.css` | Maps the catalog's variables to Tailwind tokens, and one rule per choice of the user |
| Appearance | `packages/web/src/appearance/appearance.ts` | The options, the defaults, `normalizeAppearance()` and `applyAppearance()`, which sets the attributes |
| State | `packages/web/src/shell/appearanceState.ts` | Reads the choice from `prefs`, applies it and follows the OS in Auto |
| Panel | `packages/web/src/shell/AppearanceSettings.tsx` | The Appearance panel |
| Script before the first paint | `packages/web/index.html` | Sets the theme and the mode from `localStorage` (`pm-look`), because IndexedDB answers too late and the page would flash |

## Tokens

Use the Tailwind classes. Do not write hex colours or palette classes such as
`bg-gray-800` or `text-green-500`: they ignore the theme.

| Tailwind class | Variable | Use |
|---|---|---|
| `bg-terminal-bg` | `--bg` | Page background |
| `bg-terminal-widget` | `--surface` | Widget and panel background |
| `bg-terminal-accent` | `--raised` | Hover, selected and secondary surfaces |
| `text-terminal-text` | `--text` | Main text |
| `text-terminal-muted` | `--muted` | Secondary text and icons |
| `border-terminal-border` | `--border` | Borders and dividers |
| `text-terminal-positive` | `--price-up` | Buy, profit, rising price |
| `text-terminal-negative` | `--price-down` | Sell, loss, falling price |
| `bg-brand`, `text-brand-ink`, `text-brand-text` | `--brand`, `--brand-ink`, `--brand-text` | Primary buttons, the text on them, the accent as text |
| `rounded-ui`, `rounded-window` | `--ui-radius`, `--window-radius` | Corners of controls and of windows |
| `font-sans`, `font-mono` | `--ui-font`, `--num-font` | Interface font, font for numbers |

```tsx
<div class="bg-terminal-widget border border-terminal-border text-terminal-text">
  <span class="text-terminal-positive">+2.4%</span>
</div>
```

`--price-*`, `--brand*`, `--*-radius` and `--*-font` start from the theme's own values
(`--positive`, `--accent`, `--r-ctl` and so on) and change with the user's choice. So
read these, not the catalog's variables. A module widget runs in the same page and uses
the same variables ([modules](modules.md#frontend-modules)).

Tailwind's `dark:` variant follows the mode on screen. Canvas code (the chart, the
footprint) reads the same variables through `packages/web/src/widgets/chart/palette.ts`.

## Widget look

A theme also gives the order book and the tape a look (`terminal.style` in the catalog):

| Field | Values | Meaning |
|---|---|---|
| `book` | `classic`, `bars`, `ladder` | Order book rows: plain rows, depth bars, or a ladder with zone backgrounds and volume bars |
| `tape` | `classic`, `plain`, `tinted` | Trades rows: a soft tint, coloured text only, or zone backgrounds |
| `rowHeight` | 16, 18, 20, 24 | Row height in px |

Each order book and trades widget has a Style section in its settings. "Preset"
follows the theme; any other choice is stored in that widget's `look`
(`packages/web/src/widgets/look.ts`).

## Adding or changing a theme

Themes are edited in the catalog, not here: add or change a theme of kind `terminal` in
its `data/themes.json` (repo [suenot/crypto-themes](https://github.com/suenot/crypto-themes)),
run its `bun test` and deploy it. The next build of the terminal picks it up with no
code change here, and the Appearance panel shows it with a preview card.

Check text contrast on `--bg` and `--surface` (WCAG AA: 4.5:1 for `--text`), and check
that `--positive` and `--negative` stay distinguishable on both.

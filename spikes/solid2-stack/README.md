# Solid 2 stack trial (issue #199)

Throwaway spike, outside the workspace build. It checks that the packages picked for `packages/web` work together:
Solid 2.0.5, @solidjs/router 2, @solidjs/vite-plugin 3, Kobalte 2.1, solid-sonner, Tailwind 4,
@tanstack/virtual-core with a Solid 2 binding, lucide icons, night-vision, idb, zod 4 and `@profitmaker/wm-core`.

Findings and decisions: `docs/port-solid/stack.md` on master.

## Run

```sh
bun install
bun run typecheck   # bun check (TypeScript 7)
bun run test        # vitest + jsdom
bun run build       # Vite 8 (Rolldown)
bun run preview     # http://localhost:4317
```

## Browser checks

`e2e/run.py` drives the app in headless Camoufox: virtual list, chart, drag with snapping, IndexedDB persistence,
resize, focus, lazy zod chunk, reset, router, Kobalte widgets and a clean console (18 checks).
It needs a Python environment with the `camoufox` package:

```sh
python -I e2e/run.py http://localhost:4317 /tmp/spike-e2e
```

It writes `report.json` and screenshots to the output folder.

## Bundle analysis

`bun x vite build -c analyze.config.ts` splits every package into its own chunk (`dist-analyze/`).

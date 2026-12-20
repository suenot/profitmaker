# Speed: the SolidJS client against the React client

Plan, Phase 3: the frame time of the SolidJS client must not be worse than the
React client's on the same scenario and the same machine. There are no
baseline numbers from Phase 0 (owner decision, 2026-12-19), so every
measurement runs both clients side by side.

## How it is measured

`bun run e2e -- perf` starts the E2E stack (demo server, Postgres, headless
Camoufox at 1600×1000), builds both clients and runs the `perf-drag` scenario
on each, as its own user: Balance and Chart stay on the dashboard, then three
header drags and three resizes (top-left corner) of the Chart, 120 pointer
moves each. During each group of gestures the page records:

- the intervals between animation frames (`requestAnimationFrame`): mean, p50,
  p95, max and the count over 20 ms;
- DOM writes seen by a `MutationObserver`: style writes on the window, writes
  inside its body, writes elsewhere;
- the wall time of the gestures.

The run fails when the SolidJS client's p95 is more than 2 ms longer, or it has
more than one extra frame over 20 ms, than the React client's. The numbers go
to `e2e/out/perf.json`.

## Phase 3 (3.25.0, 2026-12-20)

The machine's frame clock runs at about 120 Hz (8.3 ms). Two runs, the second:

| Gesture | Client | p50 | p95 | max | over 20 ms | window style writes | body writes | wall time |
|---|---|---|---|---|---|---|---|---|
| drag | React | 8.34 ms | 17.2 ms | 25.78 ms | 12 | 564 | 0 | 5123 ms |
| drag | SolidJS | 8.34 ms | 9.02 ms | 16.74 ms | 0 | 363 | 0 | 3652 ms |
| resize | React | 8.34 ms | 9.24 ms | 24.32 ms | 1 | 1006 | 4970 | 3863 ms |
| resize | SolidJS | 8.34 ms | 9.26 ms | 17.58 ms | 0 | 1000 | 0 | 3813 ms |

- **Drag.** The SolidJS window moves by `transform` only, once per frame, and
  writes the store once at the end. It keeps the 120 Hz cadence (p95 about
  9 ms) where the React client misses frames (p95 about 17 ms, a dozen frames
  over 20 ms), and the gestures finish about 30% sooner.
- **Resize.** Even with the React client. The comparison is not like for like
  yet: the React Chart redraws its content on every move (about 5000 body
  writes), while the SolidJS body is a placeholder until the Chart is ported
  in Phase 4, which repeats this measurement with real content.
- **What it took.** The first build of the frame missed one frame in twenty
  during gestures (p95 16.7 ms). The window's backdrop blur, under its large
  shadow, made every moving frame repaint slowly; switching either off brought
  p95 to 9 ms. The blur sits behind a 95% opaque window and is barely
  visible, so it is now off while a window moves or resizes and back when the
  pointer goes up. A `will-change: transform` layer is used for drags only: a
  layer that changes size every frame would be re-rasterized.

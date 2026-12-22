# Speed of the window gestures

Moving and resizing a window must not redraw the widget or write anywhere else in
the page. This page says how that is measured and keeps the numbers. Until 4.0.0
the rule was a comparison: the SolidJS client had to be no slower than the React
client on the same machine. The React client is gone, so the check now looks at
what the gestures write.

## How it is measured

`bun run e2e -- perf` starts the E2E stack (demo server, Postgres or, with
`--sqlite`, SQLite, headless Camoufox at 1600×1000), builds the client and runs the
`perf-drag` scenario: Balance and Chart stay on the dashboard, an Order
Book opens where Place Order was, then three header drags and three resizes
(top-left corner) of the Chart and three resizes of the Order Book, 120 pointer
moves each. During each group of gestures the page records:

- the intervals between animation frames (`requestAnimationFrame`): mean, p50,
  p95, max and the count over 20 ms;
- DOM writes seen by a `MutationObserver`: style writes on the window, writes
  inside its body, writes elsewhere;
- the wall time of the gestures.

The run fails when a gesture writes outside the window, or when a drag writes
inside its body. The frame times depend on the machine and its display, so they are
printed and not judged. The numbers go to `e2e/out/perf.json`.

## 4.0.0 (2026-12-22, #311)

Demo server on SQLite, the display at about 60 Hz:

| Gesture | frames | p50 | p95 | max | over 20 ms | body writes | other writes |
|---|---|---|---|---|---|---|---|
| drag | 455 | 16.68 ms | 25.06 ms | 41.9 ms | 142 | 0 | 0 |
| resize (Chart) | 454 | 16.66 ms | 25 ms | 33.34 ms | 51 | 5400 | 0 |
| resize (Order Book) | 460 | 16.6 ms | 25 ms | 33.12 ms | 32 | 153 | 0 |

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

## With every widget ported (3.47.1, 2026-12-21, #278)

Measured again before the cutover, now with real content in every window: the
Chart draws its candles, and the Order Book fits its levels to its height. The
machine's display switched between about 60 Hz and 120 Hz during these runs.
The p50 is the frame clock, not the client: compare p95 and the frames over
20 ms. Two runs after the fix below, the second:

| Gesture | Client | p50 | p95 | max | over 20 ms | window style writes | body writes | wall time |
|---|---|---|---|---|---|---|---|---|
| drag | React | 16.66 ms | 25.6 ms | 41.38 ms | 118 | 544 | 0 | 7519 ms |
| drag | SolidJS | 16.66 ms | 25 ms | 32.4 ms | 44 | 361 | 0 | 6859 ms |
| resize (Chart) | React | 16.66 ms | 25 ms | 33.34 ms | 54 | 994 | 4886 | 6738 ms |
| resize (Chart) | SolidJS | 8.86 ms | 17.56 ms | 33.6 ms | 14 | 1000 | 4748 | 5502 ms |
| resize (Order Book) | React | 16.62 ms | 25.08 ms | 42.12 ms | 125 | 926 | 0 | 6974 ms |
| resize (Order Book) | SolidJS | 8.34 ms | 16.84 ms | 25.28 ms | 2 | 921 | 153 | 5200 ms |

- **Chart resize, the fix.** The first runs passed once and failed once (SolidJS
  p95 25 ms against 17.6 ms, 36 frames over 20 ms against 20). The cause was
  NightVision's public `width` and `height` setters. Each one schedules a full
  update on a timer. A corner drag changes both sizes, so every frame ran two
  updates, a frame late. The chart now sets both sizes in one call and updates
  once in the same animation frame. After the fix, both runs pass with about a
  quarter of React's slow frames.
- **Order Book.** The React book does not redraw on a resize: its depth is
  fixed (0 body writes). The SolidJS book adds or removes levels as the height
  crosses a row (153 writes) and still keeps the frame clock.
- **Drag.** As in Phase 3: the window moves by `transform` only, and the store
  is written once at the end.

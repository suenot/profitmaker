# @profitmaker/wm-core

Window rules of the Profitmaker dashboard: snapping, bounds, drag, resize, z-order, collapse and the frame style. Plain functions with no framework and no DOM access, so the React client and the SolidJS client (#196) share one implementation and behave the same.

## Rules

| Rule | Behavior |
|---|---|
| Snap distance | An edge closer than 8 px (strictly less) to an area edge or to another widget's edge jumps to it. |
| Area | The work area the widgets are positioned in (the dashboard's `<main>`), from its top-left corner: `workArea(el)` reads its client size. Drag and resize clamp and snap to it. |
| Snap targets | Every other widget of the dashboard that is not collapsed. |
| Snap order | Area edges first, then every other widget in dashboard order. Per widget: left to left, left to right, right to left, right to right, then top to top, top to bottom, bottom to top, bottom to bottom. Every check tests the unsnapped position and the last match wins. Only the position moves. |
| Drag | Pointer minus the grab offset, clamped to the area, then snapped. |
| Resize | Eight handles. The size stops at 250 x 150; a north or west edge stops where the opposite edge keeps that minimum. Then the position (not the size) is clamped and snapped. |
| New widget | Centered in the viewport, rounded down, at least 20 px from the left and 80 px from the top. |
| z-order | Bring to front and a new widget take the highest z-index of the dashboard plus 1; a missing or zero z-index counts as 1. |
| Collapse | A 200 x 40 bar 10 px above the bottom of the viewport at `x = max(10, (W - n*210)/2 + n*210)`, where `n` is the number of widgets collapsed already. The position before collapsing, z-index included, is saved and comes back on expand. |
| Frame | Maximized: fixed over the whole viewport, z-index 10001. Collapsed: header-high, z-index 10000. Otherwise absolute at its rect and own z-index. |

## Fixed on purpose

- 0.2.0 (#229): the bounds are the work area, not the browser window. Before, a widget dragged down stopped below the window by the height of the tab bar. Collapsed widgets no longer take part in snapping at their slot at the bottom of the window.

## Known quirks, kept as is

These match the client as of v3.13.1. Each change will be a separate, documented release.

- The collapsed slot is measured from the browser window, so a collapsed widget is parked below the work area, under the collapsed zone, which is what the user sees.
- Consecutive collapsed slots are 105 px apart, so the 200 px bars overlap.
- A resize edge that snaps moves the whole widget instead of changing its size.
- The snap runs after the clamp, so it can push a widget past the area edge by less than 8 px.

## API

| Function | Purpose |
|---|---|
| `snapPosition(x, y, width, height, targets, area)` | Snapped top-left corner. |
| `snapTargets(widgets, selfId)` | Rects a widget snaps to: the other widgets that are not collapsed. |
| `workArea(el)` | The `Area` of a work area element (its `clientWidth` and `clientHeight`). |
| `clampPosition(x, y, size, area)` | Top-left corner kept inside the area. |
| `grabOffset(pointer, position)` | Where the pointer grabbed the widget. |
| `dragTo(pointer, offset, size, targets, area)` | Position during a drag. |
| `resizeTo(start, startPointer, pointer, direction, targets, area)` | Rect during a resize. |
| `nextZIndex(zIndexes)` | z-index above all others. |
| `newWidgetPosition(size, viewport)` | Where a new widget appears. |
| `collapsedSlot(count, viewport)` | Rect of a collapsed widget. |
| `toggleCollapse(widget, collapsedCount, viewport)` | Fields to assign when the collapse button is pressed. |
| `frameStyle(rect, zIndex, state)` | Inline style of the widget frame. |

An `Area` is `{width, height, top}`: x runs from 0 to `width`, y from `top` to `height`, in the coordinates widgets are positioned in.

## Tests

```sh
bun test
```

Table tests cover each rule. `test/legacy-oracle.test.ts` checks the package against a verbatim copy of the v3.13.1 React code on 3000 random cases per rule (seeded, so a failure reproduces). A deliberate rule change updates that copy in the same commit.

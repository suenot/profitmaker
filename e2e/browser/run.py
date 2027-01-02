#!/usr/bin/env python3
"""Browser side of the Profitmaker E2E suite.

e2e/run.ts starts the stack (server in demo mode, auth stub, blocking proxy),
then runs this script with its addresses. Every scenario runs in Camoucat (the
Camoufox build of Firefox), headless, in a fresh browser context, signed in as
its own user (cookie pm_e2e_user), so it starts from the default dashboard
whatever ran before it. Output, per scenario:

    <out>/<scenario>/<shot>.png        screenshots
    <out>/<scenario>/geometry.json     widget rects after each step

and <out>/browser.json: console messages, page errors, blocked requests,
failed checks, screenshot stability. compare.py diffs the scenario folders
against e2e/reference.

The agent scenario (`bun run e2e -- agent`) opens a local install instead: the
page token comes in E2E_PAGE_TOKEN, the page keeps the real clock and nothing
is compared with the reference. Checked scenarios show live content: they check
themselves and leave screenshots, without a reference.

Determinism: Date in the page is frozen at the demo clock (timers still run),
Math.random is seeded per scenario, the browser reaches only 127.0.0.1, and a
screenshot is kept only once the page has stopped changing.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import signal
import sys
import time
import traceback
import zlib
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from camoucat import Camoucat, DefaultAddons
from camoucat.fingerprints import load_presets
from camoucat.utils import resolve_verstr

VIEWPORT = {'width': 1600, 'height': 1000}
USER_COOKIE = 'pm_e2e_user'
# Paints over [data-pm-volatile] content (live feeds, the server address) in screenshots.
MASK_COLOR = '#FF00FF'
# The versions in the bottom bar are as wide as their digits ("4.1.1" is narrower
# than "4.1.0"): one width for every release, so the painted box keeps its size.
SHOT_STYLE = '[data-testid="app-version"] { flex: none; width: 184px; overflow: hidden; white-space: nowrap; }'

# The paper account of the auth stub (e2e/lib/authStub.ts) on the demo provider.
PAPER_ROW = '00000000-0000-4000-8000-0000000000a1|binance|spot|BTC/USDT'
PAPER_QUERY = 'paper spot btc/usdt'

# The dashboard the terminal gives a new user.
DEFAULT_RECTS = {
    'portfolio': (20, 80, 800, 350),
    'orderForm': (840, 80, 350, 550),
    'chart': (20, 450, 650, 330),
    'transactionHistory': (690, 450, 400, 330),
}
DEFAULT_TITLES = {
    'portfolio': 'Balance',
    'orderForm': 'Place Order',
    'chart': 'Chart',
    'transactionHistory': 'Transaction History',
}
COLLAPSED_H = 'var(--widget-header-h)'

# Runs in the page's own JavaScript world, before any page script.
MAIN_WORLD_JS = """(() => {
  const FIXED = %(fixed)d;
  const RealDate = Date;
  const FrozenDate = new Proxy(RealDate, {
    construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [FIXED], newTarget); },
    apply() { return new RealDate(FIXED).toString(); },
    get(target, prop, receiver) { return prop === 'now' ? () => FIXED : Reflect.get(target, prop, receiver); },
  });
  Object.defineProperty(RealDate.prototype, 'constructor', { value: FrozenDate, writable: true, configurable: true });
  globalThis.Date = FrozenDate;
  let seed = %(seed)d >>> 0;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  try { localStorage.setItem('cookie-consent', 'accepted'); } catch (e) {}
})();"""

GEOMETRY_JS = """() => {
  const round = (n) => Math.round(n * 100) / 100;
  const len = (v) => (v && v.endsWith('px') ? parseFloat(v) : (v || null));
  const box = (el) => { const r = el.getBoundingClientRect(); return [round(r.x), round(r.y), round(r.width), round(r.height)]; };
  const ws = document.querySelector('[data-pm-workspace]');
  return {
    workspace: ws ? box(ws) : null,
    widgets: [...document.querySelectorAll('[data-pm-widget]')].map((el) => {
      const title = el.querySelector('[data-pm-part=title]');
      const group = el.querySelector('[data-pm-part=group-selector]');
      return {
        type: el.dataset.pmWidgetType || null,
        state: el.dataset.pmState || null,
        title: title ? title.textContent : null,
        x: len(el.style.left), y: len(el.style.top), width: len(el.style.width), height: len(el.style.height),
        z: el.style.zIndex === '' ? null : Number(el.style.zIndex),
        position: el.style.position || null,
        box: box(el),
        group: group ? group.getAttribute('title') : null,
        groupColor: group ? getComputedStyle(group).backgroundColor : null,
      };
    }),
  };
}"""

# Waits until the CSS transitions and finite animations running now end (at
# most 3 s), so a step reads final colors and sizes, not a frame in between.
# Endless ones (spinners) are left alone.
# Every chart on the page has drawn: its engine is loaded and nothing covers it.
CHARTS_DRAWN_JS = """() => [...document.querySelectorAll('[data-pm-chart]')].every((c) =>
  c.querySelector('[data-pm-chart-engine] canvas') && !c.querySelector('[data-pm-part="chart-cover"]'))"""

SETTLE_JS = """async () => {
  const running = document.getAnimations().filter((a) => {
    const end = a.effect ? a.effect.getComputedTiming().endTime : Infinity;
    return a.playState === 'running' && Number.isFinite(end);
  });
  await Promise.race([
    Promise.all(running.map((a) => a.finished.catch(() => null))),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  return running.length;
}"""

# A free point on a widget header: not on a button, input, link or the title.
GRAB_JS = """(el) => {
  const h = el.querySelector('[data-pm-part=header]');
  const r = h.getBoundingClientRect();
  const y = r.top + r.height / 2;
  const free = (x) => {
    const t = document.elementFromPoint(x, y);
    return t && h.contains(t) && !t.closest('button,input,a,[data-pm-part=title]');
  };
  for (let x = Math.round(r.left + r.width / 2); x < r.right - 4; x += 3) if (free(x)) return [x, y];
  for (let x = Math.round(r.left + r.width / 2); x > r.left + 4; x -= 3) if (free(x)) return [x, y];
  return null;
}"""

# A point where the resize handle itself is the topmost element.
HANDLE_JS = """(el, dir) => {
  const hd = el.querySelector('[data-pm-resize="' + dir + '"]');
  if (!hd) return null;
  const r = hd.getBoundingClientRect();
  for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const fy of [0.5, 0.3, 0.7]) {
    const x = r.left + r.width * fx, y = r.top + r.height * fy;
    const t = document.elementFromPoint(x, y);
    if (t && (t === hd || hd.contains(t))) return [x, y];
  }
  return null;
}"""

# An empty spot of the workspace, for parking the mouse or opening the menu.
EMPTY_JS = """([fromRight, fromBottom]) => {
  const busy = '[data-pm-widget],button,a,input,[data-pm-widget-menu],[data-pm-submenu],[data-pm-group-menu],' +
    '[data-pm-instrument-menu],[data-pm-collapsed-zone],[data-pm-settings-drawer]';
  const W = innerWidth, H = innerHeight;
  const xs = [], ys = [];
  for (let x = 40; x < W - 40; x += 40) xs.push(fromRight ? W - x : x);
  for (let y = 120; y < H - 120; y += 40) ys.push(fromBottom ? H - y : y);
  for (const y of ys) for (const x of xs) {
    const el = document.elementFromPoint(x, y);
    if (el && el.closest('[data-pm-workspace]') && !el.closest(busy)) return [x, y];
  }
  return null;
}"""

# A point that is not a control, from the bottom right: used when no part of
# the workspace is free (a maximized widget, an open drawer).
PARK_JS = """() => {
  const controls = 'button,a,input,select,textarea,label,canvas,[role],[tabindex],[contenteditable],' +
    '[data-pm-resize],[data-pm-part=header],[data-pm-collapsed-chip]';
  for (let y = innerHeight - 8; y > 8; y -= 24) for (let x = innerWidth - 8; x > 8; x -= 24) {
    const el = document.elementFromPoint(x, y);
    if (el && !el.closest(controls)) return [x, y];
  }
  return null;
}"""

# Drops the browser's local copy of the dashboards, so a reload can only show
# what the server kept: it lives in the 'workspace' document of the IndexedDB.
DROP_LOCAL_JS = """() => new Promise((resolve, reject) => {
  const open = indexedDB.open('profitmaker');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').delete('workspace');
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => reject(tx.error);
  };
})"""

TOKENISH = re.compile(r'eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|[A-Za-z0-9+/_=-]{40,}')


def redact(text: str) -> str:
    return TOKENISH.sub('<redacted>', text)[:600]


def diff_box(a: bytes | None, b: bytes) -> list[int] | None:
    """The box (left, top, right, bottom) where two PNG frames differ."""
    if a is None:
        return None
    from PIL import Image, ImageChops

    with Image.open(io.BytesIO(a)) as first, Image.open(io.BytesIO(b)) as second:
        if first.size != second.size:
            return [0, 0, *second.size]
        box = ImageChops.difference(first.convert('RGB'), second.convert('RGB')).getbbox()
    return list(box) if box else None


class CheckFailed(Exception):
    pass


class Scenario:
    """One scenario's page, output folder and records."""

    def __init__(self, page, name: str, out: Path):
        self.page = page
        self.name = name
        self.dir = out / name
        self.dir.mkdir(parents=True, exist_ok=True)
        self.steps: dict[str, Any] = {}
        self.shots: dict[str, Any] = {}
        self.failed: list[dict[str, Any]] = []
        self.notes: dict[str, Any] = {}

    # ---- locating -------------------------------------------------------
    def widget(self, wtype: str):
        return self.page.locator(f'[data-pm-widget-type="{wtype}"]')

    def part(self, wtype: str, part: str):
        return self.widget(wtype).locator(f'[data-pm-part="{part}"]')

    def empty_point(self, from_right=True, from_bottom=True) -> tuple[float, float]:
        point = self.page.evaluate(EMPTY_JS, [from_right, from_bottom])
        if not point:
            raise RuntimeError('no empty spot on the workspace')
        return point[0], point[1]

    def park(self) -> None:
        """Rests the mouse where hovering changes nothing: an empty spot of the
        workspace, else (a maximized widget or an open drawer covers it all) the
        first point from the bottom right that is not a control."""
        point = self.page.evaluate(EMPTY_JS, [True, True]) or self.page.evaluate(PARK_JS)
        if not point:
            raise RuntimeError('no spot to rest the mouse on')
        self.page.mouse.move(point[0], point[1])

    # ---- gestures -------------------------------------------------------
    def gesture(self, x: float, y: float, dx: float, dy: float, steps: int = 12) -> None:
        mouse = self.page.mouse
        mouse.move(x, y)
        mouse.down()
        mouse.move(x + dx, y + dy, steps=steps)
        mouse.up()
        self.page.wait_for_timeout(200)

    def drag(self, wtype: str, dx: float, dy: float) -> None:
        point = self.widget(wtype).evaluate(GRAB_JS)
        if not point:
            raise RuntimeError(f'no free point on the header of {wtype}')
        self.gesture(point[0], point[1], dx, dy)

    def resize(self, wtype: str, direction: str, dx: float, dy: float) -> None:
        point = self.widget(wtype).evaluate(HANDLE_JS, direction)
        if not point:
            raise RuntimeError(f'resize handle {direction} of {wtype} is covered or missing')
        self.gesture(point[0], point[1], dx, dy)

    def press(self, wtype: str, part: str) -> None:
        self.part(wtype, part).click()
        self.page.wait_for_timeout(200)

    def close(self, wtype: str) -> None:
        self.press(wtype, 'close')
        self.widget(wtype).wait_for(state='detached')

    def dismiss_overlay(self, popover) -> None:
        """Closes a portal popover by clicking its full-screen overlay next to it."""
        box = popover.bounding_box()
        x = 8 if box and box['x'] > 40 else VIEWPORT['width'] - 8
        self.page.mouse.click(x, VIEWPORT['height'] / 2)
        popover.wait_for(state='detached')

    def select_instrument(self, wtype: str, shot: str | None = None, row_selector: str = f'[data-pm-instrument-row="{PAPER_ROW}"]', query: str = PAPER_QUERY) -> str:
        self.press(wtype, 'instrument')
        popover = self.page.locator('[data-pm-instrument-menu]')
        popover.wait_for()
        self.page.locator('[data-pm-instrument-search]').fill(query)
        row = self.page.locator(row_selector)
        try:
            row.wait_for(timeout=20000)
        except Exception as error:
            rows = self.page.evaluate(
                "() => [...document.querySelectorAll('[data-pm-instrument-row]')].map((e) => e.dataset.pmInstrumentRow).slice(0, 20)"
            )
            raise RuntimeError(f'no instrument row {row_selector}; rows: {rows}') from error
        if shot:
            self.shot(shot, target=popover, park=False)
        row.click()
        self.page.wait_for_timeout(300)
        if popover.count():
            self.dismiss_overlay(popover)
        return PAPER_ROW

    def edit_title(self, wtype: str):
        """Opens the title editor with a double-click and returns its input.

        Firefox counts clicks closer together than its double-click interval as
        one series, so a second dblclick() right after the first one arrives as
        clicks 3 and 4 and fires no dblclick. The mouse rests first.
        """
        self.park()
        self.page.wait_for_timeout(700)
        self.part(wtype, 'title').dblclick()
        inp = self.part(wtype, 'title-input')
        try:
            inp.wait_for(timeout=5000)
        except Exception as error:
            raise RuntimeError(f'the title editor of {wtype} did not open on double-click') from error
        return inp

    # ---- records --------------------------------------------------------
    def step(self, name: str, extra: dict[str, Any] | None = None) -> dict[str, Any]:
        self.page.evaluate(SETTLE_JS)
        data = self.page.evaluate(GEOMETRY_JS)
        data['widgets'].sort(key=lambda w: (w['type'] or '', w['title'] or '', str(w['x']), str(w['y'])))
        if extra:
            data.update(extra)
        self.steps[name] = data
        return data

    def check(self, step: str, what: str, expected: Any, actual: Any) -> None:
        if expected != actual:
            self.failed.append({'step': step, 'what': what, 'expected': expected, 'actual': actual})
            print(f'  CHECK {self.name}/{step}: {what}: expected {expected!r}, got {actual!r}', flush=True)

    def expect_rects(self, step: str, expected: dict[str, tuple], state: str | None = 'normal') -> None:
        widgets = {w['type']: w for w in self.steps[step]['widgets']}
        for wtype, rect in expected.items():
            w = widgets.get(wtype)
            actual = None if w is None else [w['x'], w['y'], w['width'], w['height']]
            self.check(step, f'{wtype} rect', list(rect), actual)
            if state and w is not None:
                self.check(step, f'{wtype} state', state, w['state'])

    def expect_titles(self, step: str, expected: dict[str, str | None]) -> None:
        widgets = {w['type']: w for w in self.steps[step]['widgets']}
        for wtype, title in expected.items():
            w = widgets.get(wtype)
            self.check(step, f'{wtype} title', title, None if w is None else w['title'])

    def expect_types(self, step: str, expected: list[str]) -> None:
        self.check(step, 'widget types', sorted(expected), sorted(w['type'] for w in self.steps[step]['widgets']))

    def shot(self, name: str, target=None, clip=None, park: bool = True, need: int = 3,
             interval_ms: int = 350, timeout_ms: int = 15000) -> None:
        """Saves a screenshot once need consecutive frames are identical.

        Content marked data-pm-volatile is painted over with MASK_COLOR, so it
        neither keeps the frames changing nor fails the comparison.
        """
        if park:
            self.park()
        self.page.wait_for_timeout(250)
        options = {'animations': 'disabled', 'caret': 'hide', 'scale': 'css',
                   'mask': [self.page.locator('[data-pm-volatile]')], 'mask_color': MASK_COLOR, 'style': SHOT_STYLE}
        started = time.monotonic()
        prev, last, same, frames = None, None, 0, 0
        while True:
            if target is not None:
                png = target.screenshot(**options)
            elif clip is not None:
                png = self.page.screenshot(clip=clip, **options)
            else:
                png = self.page.screenshot(**options)
            frames += 1
            same = same + 1 if png == last else 1
            prev, last = last, png
            elapsed = (time.monotonic() - started) * 1000
            if same >= need or elapsed > timeout_ms:
                break
            self.page.wait_for_timeout(interval_ms)
        stable = same >= need
        (self.dir / f'{name}.png').write_bytes(last)
        self.shots[name] = {'stable': stable, 'frames': frames, 'ms': round(elapsed)}
        if not stable:
            box = self.shots[name]['diffBox'] = diff_box(prev, last)
            print(f'  UNSTABLE {self.name}/{name}: still changing after {frames} frames, in {box}', flush=True)
            # A changing frame is no reference: fail the scenario, so neither a
            # run nor --update accepts it.
            self.check(f'shot {name}', 'identical frames in a row', need, same)

    def save(self) -> None:
        geometry = {'scenario': self.name, 'viewport': [VIEWPORT['width'], VIEWPORT['height']], 'steps': self.steps}
        (self.dir / 'geometry.json').write_text(json.dumps(geometry, indent=1, sort_keys=True) + '\n')


# ---------------------------------------------------------------- scenarios
SCENARIOS: dict[str, Callable[[Scenario], None]] = {}


def scenario(fn: Callable[[Scenario], None]) -> Callable[[Scenario], None]:
    SCENARIOS[fn.__name__.replace('_', '-')] = fn
    return fn


@scenario
def default(s: Scenario) -> None:
    """The default dashboard of a new user."""
    s.shot('dashboard')
    s.step('initial')
    s.expect_types('initial', list(DEFAULT_RECTS))
    s.expect_rects('initial', DEFAULT_RECTS)
    s.expect_titles('initial', DEFAULT_TITLES)


@scenario
def drag_snap(s: Scenario) -> None:
    """Header drags: snap to a widget edge, snap to the area edge, clamp to the area."""
    plan = [
        # Left edge 3 px from Balance's left, top 3 px from Balance's bottom: both snap.
        ('chart', 'chart', 3, -17, (20, 430, 650, 330)),
        # Right edge 5 px from the area's right edge: snaps to it.
        ('order-form', 'orderForm', 405, 0, (1250, 80, 350, 550)),
        # Past the top-left corner: clamped to (0, 0).
        ('balance', 'portfolio', -100, -100, (0, 0, 800, 350)),
        # Past the bottom: clamped to the bottom of the work area (951 px high
        # under the 49 px tab bar), so the widget ends at the window's bottom
        # edge (#229; the React client of v3.13.1 stopped 49 px below it).
        ('transaction-history', 'transactionHistory', 0, 400, (690, 621, 400, 330)),
    ]
    for step, wtype, dx, dy, rect in plan:
        s.drag(wtype, dx, dy)
        s.step(step)
        s.expect_rects(step, {wtype: rect})
    s.shot('after-drags')


@scenario
def resize(s: Scenario) -> None:
    """All eight resize handles on the Chart, then the minimum size."""
    for wtype in ('portfolio', 'orderForm', 'transactionHistory'):
        s.close(wtype)
    s.step('start')
    s.expect_rects('start', {'chart': DEFAULT_RECTS['chart']})
    plan = [
        ('se', 50, 30, (20, 450, 700, 360)),
        ('e', 40, 0, (20, 450, 740, 360)),
        ('s', 0, 20, (20, 450, 740, 380)),
        ('n', 0, -50, (20, 400, 740, 430)),
        # x lands on 5 and snaps to the area's left edge: the whole widget moves.
        ('w', -15, 0, (0, 400, 755, 430)),
        ('nw', 40, 40, (40, 440, 715, 390)),
        ('ne', -30, 10, (40, 450, 685, 380)),
        ('sw', -20, 25, (20, 450, 705, 405)),
    ]
    for direction, dx, dy, rect in plan:
        s.resize('chart', direction, dx, dy)
        s.step(direction)
        s.expect_rects(direction, {'chart': rect})
    s.shot('eight-directions')
    s.resize('chart', 'se', -600, -400)
    s.step('minimum')
    s.expect_rects('minimum', {'chart': (20, 450, 250, 150)})
    s.shot('minimum')


@scenario
def collapse(s: Scenario) -> None:
    """Collapse two widgets, restore them from the bottom zone, maximize and restore one."""
    s.press('chart', 'collapse')
    s.step('chart-collapsed')
    s.expect_rects('chart-collapsed', {'chart': (800, 950, 200, COLLAPSED_H)}, state='collapsed')
    s.shot('chart-collapsed')
    s.press('portfolio', 'collapse')
    s.step('two-collapsed')
    s.expect_rects('two-collapsed', {'portfolio': (905, 950, 200, COLLAPSED_H)}, state='collapsed')
    s.shot('zone', target=s.page.locator('[data-pm-collapsed-zone]'))
    for title in ('Chart', 'Balance'):
        s.page.locator('[data-pm-collapsed-chip]', has_text=title).click()
        s.page.wait_for_timeout(200)
    s.step('restored')
    s.expect_rects('restored', DEFAULT_RECTS)
    s.check('restored', 'collapsed zone gone', 0, s.page.locator('[data-pm-collapsed-zone]').count())
    s.shot('restored')
    s.press('orderForm', 'maximize')
    s.step('maximized')
    s.expect_rects('maximized', {'orderForm': (0, 0, '100vw', '100vh')}, state='maximized')
    s.shot('maximized')
    s.press('orderForm', 'maximize')
    s.step('unmaximized')
    s.expect_rects('unmaximized', {'orderForm': DEFAULT_RECTS['orderForm']})


@scenario
def rename(s: Scenario) -> None:
    """Double-click rename: Enter saves, empty resets, Escape cancels, blur saves, a reload keeps it."""
    header = s.part('chart', 'header')

    inp = s.edit_title('chart')
    inp.fill('BTC 1h')
    s.shot('editing', target=header)
    inp.press('Enter')
    s.step('enter')
    s.expect_titles('enter', {'chart': 'BTC 1h'})
    s.shot('renamed', target=header)

    inp = s.edit_title('chart')
    inp.fill('')
    inp.press('Enter')
    s.step('empty')
    s.expect_titles('empty', {'chart': 'Chart'})

    inp = s.edit_title('chart')
    inp.fill('Temp')
    inp.press('Escape')
    s.step('escape')
    s.expect_titles('escape', {'chart': 'Chart'})

    s.edit_title('portfolio').fill('Wallet')
    x, y = s.empty_point()
    s.page.mouse.click(x, y)
    s.page.wait_for_timeout(200)
    s.step('blur')
    s.expect_titles('blur', {'portfolio': 'Wallet', 'chart': 'Chart'})
    s.shot('final')

    # The server wins on load. Without the local copy of the dashboards, what
    # the reload shows can only come from the server, so the rename and the
    # reset must have reached it (#205), not only the local store. (Production
    # builds drop console.log, so the bridge's "hydrated" line is not there.)
    s.page.evaluate(DROP_LOCAL_JS)
    s.page.reload(wait_until='load')
    try:
        s.part('portfolio', 'title').filter(has_text='Wallet').wait_for(timeout=30000)
    except Exception as error:
        raise RuntimeError('the reload did not bring the renamed dashboard back from the server') from error
    s.page.wait_for_timeout(500)
    s.step('reloaded')
    s.expect_titles('reloaded', {'portfolio': 'Wallet', 'chart': 'Chart'})


@scenario
def groups(s: Scenario) -> None:
    """Group colors, then a full instrument for the Red group: titles hide, the order form opens."""
    menu = s.page.locator('[data-pm-group-menu]')
    s.press('chart', 'group-selector')
    menu.wait_for()
    s.shot('menu', target=menu, park=False)
    menu.locator('[data-pm-group="Red"]').click()
    menu.wait_for(state='detached')
    s.press('orderForm', 'group-selector')
    menu.wait_for()
    menu.locator('[data-pm-group="Red"]').click()
    menu.wait_for(state='detached')
    s.step('red')
    widgets = {w['type']: w for w in s.steps['red']['widgets']}
    for wtype in ('chart', 'orderForm'):
        s.check('red', f'{wtype} group', 'Group: Red (click to change)', widgets[wtype]['group'])
    # Balance has no group selector, so it shows no group.
    s.check('red', 'portfolio group', None, widgets['portfolio']['group'])

    s.select_instrument('chart', shot='instrument-search')
    s.step('configured')
    s.expect_titles('configured', {'chart': None, 'orderForm': None, 'portfolio': 'Balance'})
    s.shot('configured')

    s.press('chart', 'group-selector')
    menu.wait_for()
    s.shot('menu-configured', target=menu, park=False)
    s.dismiss_overlay(menu)


@scenario
def settings(s: Scenario) -> None:
    """The settings drawer of every default widget that has one."""
    drawer = s.page.locator('[data-pm-settings-drawer]')
    with_settings = []
    for wtype in sorted(DEFAULT_RECTS):
        if not s.part(wtype, 'settings').count():
            continue
        with_settings.append(wtype)
        s.press(wtype, 'settings')
        drawer.wait_for()
        s.shot(wtype, target=drawer)
        s.page.keyboard.press('Escape')
        drawer.wait_for(state='hidden')
    s.step('done', {'withSettings': with_settings})


# ---------------------------------------------------------------- speed
# Frame intervals and DOM writes during a gesture, measured in the page. The
# perf scenarios run with `bun run e2e -- perf`; nothing is compared with the
# reference.
PERF_START_JS = """(frameSel) => {
  const frame = document.querySelector(frameSel);
  const body = frame && frame.querySelector('[data-pm-part=body]');
  const p = { intervals: [], on: true, frameStyle: 0, frameOther: 0, body: 0, elsewhere: 0 };
  let last = performance.now();
  const loop = (t) => { p.intervals.push(t - last); last = t; if (p.on) requestAnimationFrame(loop); };
  requestAnimationFrame((t) => { last = t; requestAnimationFrame(loop); });
  p.observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.target === frame && r.type === 'attributes' && r.attributeName === 'style') p.frameStyle += 1;
      else if (r.target === frame) p.frameOther += 1;
      else if (body && body.contains(r.target)) p.body += 1;
      else p.elsewhere += 1;
    }
  });
  p.observer.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
  window.__pmPerf = p;
  return true;
}"""
PERF_STOP_JS = """() => {
  const p = window.__pmPerf;
  p.on = false;
  p.observer.disconnect();
  const xs = p.intervals.slice(1).sort((a, b) => a - b);
  const q = (f) => xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor(f * xs.length))] * 100) / 100 : null;
  const mean = xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null;
  return { frames: xs.length, mean, p50: q(0.5), p95: q(0.95), max: q(1), over20: xs.filter((x) => x > 20).length,
           frameStyleWrites: p.frameStyle, frameOtherWrites: p.frameOther, bodyWrites: p.body, otherWrites: p.elsewhere };
}"""


def measure(s: Scenario, name: str, action: Callable[[], None], wtype: str = 'chart') -> dict[str, Any]:
    s.park()
    s.page.wait_for_timeout(500)
    sel = f'[data-pm-widget="{s.widget(wtype).get_attribute("data-pm-widget")}"]'
    s.page.evaluate(PERF_START_JS, sel)
    s.page.wait_for_timeout(100)
    started = time.monotonic()
    action()
    wall = round((time.monotonic() - started) * 1000)
    s.page.wait_for_timeout(100)
    result = s.page.evaluate(PERF_STOP_JS)
    result['wallMs'] = wall
    s.notes.setdefault('perf', {})[name] = result
    return result


MENU_ITEMS_JS = """(root) => [...root.querySelectorAll('[data-pm-menu-item]')].map((e) => e.dataset.pmMenuItem)"""
BOX_JS = """(el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 100) / 100); }"""


def open_menu(s: Scenario, x: float, y: float):
    s.page.mouse.click(x, y, button='right')
    menu = s.page.locator('[data-pm-widget-menu]')
    menu.wait_for()
    return menu


def close_menu(s: Scenario, menu) -> None:
    box = menu.bounding_box()
    x = 8 if box and box['x'] > 40 else VIEWPORT['width'] - 8
    s.page.mouse.click(x, 70)
    menu.wait_for(state='detached')


def open_diagnostics(s: Scenario):
    s.page.locator('[data-pm-menu-submenu="diagnostics"]').hover()
    sub = s.page.locator('[data-pm-submenu="diagnostics"]')
    sub.wait_for()
    return sub


@scenario
def context_menu(s: Scenario) -> None:
    """The add-widget menu, its Diagnostics submenu, and the menu opened near the bottom-right corner."""
    x, y = s.empty_point(from_right=True, from_bottom=False)
    menu = open_menu(s, x, y)
    s.shot('menu', target=menu, park=False)
    items = menu.evaluate(MENU_ITEMS_JS)
    sub = open_diagnostics(s)
    a, b = menu.bounding_box(), sub.bounding_box()
    left, top = min(a['x'], b['x']), min(a['y'], b['y'])
    right, bottom = max(a['x'] + a['width'], b['x'] + b['width']), max(a['y'] + a['height'], b['y'] + b['height'])
    s.shot('diagnostics', clip={'x': left, 'y': top, 'width': right - left, 'height': bottom - top}, park=False)
    s.step('open', {'at': [x, y], 'menu': menu.evaluate(BOX_JS), 'submenu': sub.evaluate(BOX_JS),
                    'items': items, 'diagnostics': sub.evaluate(MENU_ITEMS_JS)})
    close_menu(s, menu)

    cx, cy = VIEWPORT['width'] - 12, VIEWPORT['height'] - 12
    menu = open_menu(s, cx, cy)
    s.step('corner', {'at': [cx, cy], 'menu': menu.evaluate(BOX_JS)})
    s.shot('corner', clip={'x': VIEWPORT['width'] - 640, 'y': VIEWPORT['height'] - 760, 'width': 640, 'height': 760}, park=False)
    close_menu(s, menu)


@scenario
def widgets(s: Scenario) -> None:
    """Every widget type of the add menu on demo data; one that asks for an instrument gets the paper one."""
    for wtype in DEFAULT_RECTS:
        s.close(wtype)
    x, y = 60, 120
    menu = open_menu(s, x, y)
    items = menu.evaluate(MENU_ITEMS_JS)
    diagnostics = open_diagnostics(s).evaluate(MENU_ITEMS_JS)
    close_menu(s, menu)
    s.step('menu', {'items': items, 'diagnostics': diagnostics})
    for wtype in items + diagnostics:
        menu = open_menu(s, x, y)
        if wtype in diagnostics:
            sub = open_diagnostics(s)
            sub.locator(f'[data-pm-menu-item="{wtype}"]').click()
        else:
            menu.locator(f'[data-pm-menu-item="{wtype}"]').click()
        widget = s.widget(wtype)
        widget.wait_for()
        s.page.wait_for_timeout(300)
        if s.part(wtype, 'instrument').count() and 'No Trading Instrument Selected' in widget.inner_text():
            s.select_instrument(wtype)
            s.notes.setdefault('instrumentSelected', []).append(wtype)
        s.shot(wtype.replace('.', '-'), target=widget)
        s.step(wtype)
        s.check(wtype, 'widget count', 1, len(s.steps[wtype]['widgets']))
        s.close(wtype)


# --------------------------------------------------------- checked scenarios
# Their screens show live content, so nothing is compared with the reference: a
# scenario checks what it does and leaves screenshots.
CHECKED_SCENARIOS: dict[str, Callable[[Scenario], None]] = {}


def checked_scenario(fn: Callable[[Scenario], None]) -> Callable[[Scenario], None]:
    CHECKED_SCENARIOS[fn.__name__.replace('_', '-')] = fn
    return fn


def chart_setting(s: Scenario, change: Callable[[Any], None]) -> None:
    """Opens the chart's settings, changes something there and closes them."""
    drawer = s.page.locator('[data-pm-settings-drawer]')
    s.press('chart', 'settings')
    drawer.wait_for()
    change(drawer)
    s.page.keyboard.press('Escape')
    drawer.wait_for(state='hidden')


@checked_scenario
def news(s: Scenario) -> None:
    """The News widget: the pair's coin and the general feeds; then headlines marked on the chart, in both engines."""
    page = s.page
    for wtype in DEFAULT_RECTS:
        if wtype != 'chart':
            s.close(wtype)
    menu = open_menu(s, 800, 120)
    menu.locator('[data-pm-menu-item="news"]').click()
    widget = s.widget('news')
    rows = widget.locator('[data-pm-headline]')
    rows.first.wait_for()
    s.check('coin', 'feeds', ['BTC', 'Crypto', 'Business', 'Regulators', 'Central banks'], widget.get_by_role('radio').all_inner_texts())
    link = rows.first.get_by_role('link')
    s.check('coin', 'link', [True, '_blank', 'noopener noreferrer'],
            [link.get_attribute('href').startswith('https://example.com/demo-news/'), link.get_attribute('target'), link.get_attribute('rel')])
    s.check('coin', 'every headline names the coin', rows.count(), rows.filter(has_text='BTC').count())
    s.shot('coin', target=widget)

    # Scrolling to the end reads older headlines.
    before = rows.count()
    rows.last.scroll_into_view_if_needed()
    page.wait_for_function('(n) => document.querySelectorAll("[data-pm-headline]").length > n', arg=before)

    # Another feed, which is still the chosen one after a reload.
    widget.get_by_role('radio', name='Central banks').click()
    rows.filter(has_text='Central bank').first.wait_for()
    s.shot('macro', target=widget)
    page.wait_for_timeout(1500)
    page.reload(wait_until='load')
    rows.first.wait_for()
    s.check('reload', 'feed', 'true', widget.get_by_role('radio', name='Central banks').get_attribute('aria-checked'))
    s.close('news')

    marks = s.widget('chart').locator('[data-pm-mark] > button')
    card = s.widget('chart').locator('[data-pm-mark-card]')
    s.check('chart', 'marks before they are switched on', 0, marks.count())
    s.press('chart', 'maximize')
    # The chart is drawn at the new size at once, not at the next candle.
    page.wait_for_function("""() => {
      const el = document.querySelector('[data-pm-chart-engine=nightvision]');
      return el.getBoundingClientRect().width - el.querySelector('canvas').getBoundingClientRect().width < 200;
    }""")
    chart_setting(s, lambda drawer: drawer.get_by_role('switch', name='News').click())
    for engine in ('nightvision', 'lightweight'):
        chart_setting(s, lambda drawer: drawer.get_by_label('Engine').select_option(engine))
        marks.first.wait_for()
        page.wait_for_timeout(1500)
        s.shot(engine, need=1)
        s.check(engine, 'marks', True, marks.count() > 3)
        marks.nth(marks.count() // 2).hover()
        card.wait_for()
        s.shot(f'{engine}-card', park=False, need=1)
        s.check(engine, 'cards open at a time', 1, card.count())
        s.park()
        card.wait_for(state='detached')


@checked_scenario
def pick_instrument(s: Scenario) -> None:
    """The instrument of a new user's Place Order, which has no group color, picked with the window maximized."""
    form = s.widget('orderForm')
    s.press('orderForm', 'maximize')
    s.check('start', 'the form waits for an instrument', 1, form.locator('[data-pm-order-form="blocked"]').count())
    s.select_instrument('orderForm', shot='picker')
    form.locator('[data-pm-order-form="ready"]').wait_for()
    # The group menu opens over the maximized window too.
    menu = s.page.locator('[data-pm-group-menu]')
    s.press('orderForm', 'group-selector')
    menu.locator('[data-pm-group="Red"]').click()
    menu.wait_for(state='detached')
    form.locator('[data-pm-order-form="blocked"]').wait_for()


@checked_scenario
def signals(s: Scenario) -> None:
    """The Signals widget on the invented rules: where they stand, the history of one, those without a signal."""
    for wtype in DEFAULT_RECTS:
        s.close(wtype)
    menu = open_menu(s, 800, 120)
    menu.locator('[data-pm-menu-item="signals"]').click()
    widget = s.widget('signals')
    rows = widget.locator('[data-pm-signal]')
    rows.first.wait_for()
    # The demo market has crypto coins only, so the widget says why it lists every rule.
    s.check('list', 'says that no rule follows the pair', 1, widget.get_by_text('These are for US stocks and indexes.').count())
    s.check('list', 'says that no rule beat chance', 1, widget.get_by_text('No rule here beat chance').count())
    s.check('list', 'gives a verdict with every rule', rows.count(), widget.locator('[data-pm-signal-verdict]').count())
    groups = widget.locator('[data-pm-signal-group]').evaluate_all('(all) => all.map((g) => g.dataset.pmSignalGroup)')
    order = ['confirmed', 'at_level', 'approaching', 'invalidated']
    s.check('list', 'groups, the most pressing first', [g for g in order if g in groups], groups)
    s.shot('list', target=widget, need=1)

    history = widget.locator('[data-pm-signal-history]')
    widget.get_by_role('button', name='History of').first.click()
    history.wait_for()
    s.check('history', 'has events', True, history.locator('li').count() > 0)
    s.shot('history', target=widget, need=1)

    widget.locator('[data-pm-signal]', has=s.page.locator('[data-pm-signal-verdict="not_passed"]')).first.get_by_role('button', name='History of').click()
    numbers = widget.locator('[data-pm-signal-test]')
    numbers.wait_for()
    s.check('test', 'gives the numbers behind the verdict', True, 'The same signals on other dates made' in numbers.first.inner_text())
    s.shot('test', target=widget, need=1)

    before = rows.count()
    widget.get_by_role('button', name='without a signal').click()
    s.page.wait_for_function('(n) => document.querySelectorAll("[data-pm-signal]").length > n', arg=before)
    s.check('all', 'every invented rule is listed', 9, rows.count())


@checked_scenario
def assetfeed(s: Scenario) -> None:
    """The AssetFeed key goes to the server: the widget works after a reload, and the browser keeps nothing."""
    key = 'e2e-assetfeed-key'
    page = s.page
    for wtype in DEFAULT_RECTS:
        s.close(wtype)
    open_menu(s, 800, 120).locator('[data-pm-menu-item="assetfeedMentions"]').click()
    widget = s.widget('assetfeedMentions')
    field = widget.get_by_label('AssetFeed API key')
    field.wait_for()
    field.fill(key)
    field.press('Enter')
    mood = widget.locator('[data-pm-mood]')
    mood.wait_for()
    s.check('set', 'mentions of the coin of the group', 1, widget.get_by_text('BTC mentions').count())
    s.shot('mentions', target=widget, need=1)
    # The server saves the widget with a delay.
    page.wait_for_timeout(1500)
    page.reload(wait_until='load')
    mood.wait_for()
    s.check('reload', 'asks for the key again', 0, field.count())
    stored = page.evaluate('() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])')
    s.check('reload', 'the key is in the browser', False, key in stored or key in page.content())
    widget.get_by_role('button', name='Remove key').click()
    field.wait_for()


@checked_scenario
def stop_sign_in(s: Scenario) -> None:
    """A stop kept by the server where keys come only on the user's sign-in: said before it is set, the time after; then one that may fire without the sign-in."""
    page = s.page
    form = s.widget('orderForm')
    s.select_instrument('orderForm')
    note = form.locator('[data-pm-order-sign-in-note]')
    form.locator('[data-pm-order-form="ready"]').wait_for()
    s.check('form', 'notes on a plain order', 0, note.count())
    form.get_by_role('radio', name='Stop').click()
    note.wait_for()
    s.shot('stop', target=form, need=1)
    # Far from the market, so that it stays on watch.
    form.locator('[data-pm-order-field="price"]').fill('200000')
    form.locator('[data-pm-order-field="amount"]').fill('0.01')
    form.locator('[data-pm-order-side="buy"]').click()
    done = form.locator('[data-pm-order-outcome="ok"]')
    done.wait_for()
    s.check('set', 'says until when', True, 'until your sign-in ends on' in done.inner_text())
    form.locator('[data-pm-conditional]').first.wait_for()
    s.shot('set', target=form, need=1)

    terms = form.locator('[data-pm-order-without-sign-in]')
    s.check('terms', 'choices', ['No', '1d', '7d', '30d', '90d'], terms.get_by_role('radio').all_inner_texts())
    terms.get_by_role('radio', name='30d').click()
    s.check('terms', 'says for how long', True, 'For 30 days it fires even if you are signed out' in note.inner_text())
    form.locator('[data-pm-order-field="price"]').fill('210000')
    form.locator('[data-pm-order-field="amount"]').fill('0.02')
    s.shot('term', target=form, need=1)
    form.locator('[data-pm-order-side="buy"]').click()
    page.wait_for_function("() => document.querySelectorAll('[data-pm-conditional]').length === 2")
    s.check('term', 'says it outlives the sign-in', True, 'also after you sign out' in done.inner_text())
    s.shot('term-set', target=form, need=1)
    form.get_by_role('radio', name='Market').click()
    s.check('market', 'choices on a plain order', 0, terms.count())

    # The choice is remembered and holds for a take profit and a stop loss too.
    form.get_by_role('switch', name='Take profit').click()
    form.get_by_role('switch', name='Stop loss').click()
    terms.wait_for()
    s.check('protection', 'remembers the choice', '30d', terms.get_by_role('radio', checked=True).inner_text())
    form.locator('[data-pm-order-level="Take profit"] input').fill('10')
    form.locator('[data-pm-order-level="Stop loss"] input').fill('5')
    form.locator('[data-pm-order-field="amount"]').fill('0.01')
    s.shot('protection', target=form, need=1)
    form.locator('[data-pm-order-side="buy"]').click()
    page.wait_for_function("() => document.querySelectorAll('[data-pm-conditional]').length === 4")
    s.check('protection', 'says it outlives the sign-in', True, 'also after you sign out' in done.inner_text())
    s.shot('protection-set', target=form, need=1)


@checked_scenario
def timed_distance(s: Scenario) -> None:
    """A stop loss whose distance changes with time: set in steps, kept and moved by the server alone, remembered for the next order."""
    page = s.page
    form = s.widget('orderForm')
    s.select_instrument('orderForm')
    form.locator('[data-pm-order-form="ready"]').wait_for()
    form.get_by_role('switch', name='Stop loss').click()
    form.get_by_role('button', name='Stop loss by time').click()
    rows = form.locator('[data-pm-order-steps]')
    s.check('form', 'steps offered first', '3', rows.get_attribute('data-pm-order-steps'))
    form.get_by_role('button', name='Add a step to the stop loss').click()
    s.check('form', 'the new step starts twice as late', '2m', form.get_by_label('Stop loss step 3 until').input_value())
    s.shot('steps', target=form, need=1)
    form.get_by_role('button', name='Remove step 4 of the stop loss').click()
    form.get_by_label('Stop loss step 1 until').fill('10m')
    form.get_by_label('Stop loss step 2 until').fill('1h')
    form.locator('[data-pm-order-field="amount"]').fill('0.01')
    form.locator('[data-pm-order-side="buy"]').click()
    done = form.locator('[data-pm-order-outcome="ok"]')
    done.wait_for()
    s.check('set', 'names the steps', True, 'Stop loss by time (10%, 2% after 10m, 0.5% after 1h) kept by the server' in done.inner_text())
    kept = form.locator('[data-pm-conditional]')
    kept.first.wait_for()
    s.check('set', 'the kept order names them too', True, '(10%, 2% after 10m, 0.5% after 1h)' in kept.first.inner_text())
    s.shot('set', target=form, need=1)

    # The price stands still on the demo clock, just below what a buy pays. A distance that closes to
    # almost nothing after three seconds puts the stop above it: the step alone fires the order.
    form.get_by_role('button', name='Remove step 3 of the stop loss').click()
    form.get_by_label('Stop loss step 1 until').fill('3s')
    form.get_by_label('Stop loss step 2 percent').fill('0.000001')
    form.locator('[data-pm-order-field="amount"]').fill('0.02')
    form.locator('[data-pm-order-side="buy"]').click()
    page.wait_for_function("() => document.querySelectorAll('[data-pm-conditional]').length === 2")
    page.wait_for_function("() => document.querySelectorAll('[data-pm-conditional]').length === 1", timeout=30000)
    s.shot('fired', target=form, need=1)

    # The server saves the widget with a delay.
    page.wait_for_timeout(1500)
    page.reload(wait_until='load')
    form.locator('[data-pm-order-form="ready"]').wait_for()
    form.get_by_role('switch', name='Stop loss').click()
    form.get_by_role('button', name='Stop loss by time').click()
    s.check('reload', 'remembers the steps', '3s', form.get_by_label('Stop loss step 1 until').input_value())


@checked_scenario
def order_leverage(s: Scenario) -> None:
    """The leverage of an order where the exchange takes it with the order: typed once, sent by Place Order, DOM Ladder and Scalper, remembered for the account and the pair."""
    page = s.page
    with page.expect_response(lambda r: r.url.split('?')[0].endswith('/api/v1/auth/session')) as session:
        page.reload(wait_until='load')
    page.evaluate(
        """async (token) => {
          const body = { source: 'auth', exchange: 'kucoin', label: 'Paper KuCoin', api_key: 'e2e-key', secret: 'e2e-secret', password: 'e2e-phrase' };
          const res = await fetch('/api/v2/commands/accounts.create', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
          const text = await res.text();
          if (!res.ok) throw new Error(`accounts.create: ${res.status} ${text}`);
        }""",
        session.value.json()['token'],
    )
    page.reload(wait_until='load')
    row = '[data-pm-instrument-row$="|kucoin|futures|BTC/USDT:USDT"]'
    pick = {'row_selector': row, 'query': 'kucoin futures btc/usdt'}
    form = s.widget('orderForm')

    # Spot has no leverage, so the form does not offer one.
    s.select_instrument('orderForm')
    form.locator('[data-pm-order-form="ready"]').wait_for()
    s.check('spot', 'no field on spot', 0, form.get_by_label('Leverage').count())

    s.select_instrument('orderForm', **pick)
    field = form.get_by_label('Leverage')
    field.wait_for()
    s.check('form', 'empty until the user types one', '', field.input_value())
    form.locator('[data-pm-order-field="amount"]').fill('0.001')
    s.shot('default', target=form, need=1)
    field.fill('2000')
    form.locator('[data-pm-order-side="buy"]').click()
    form.get_by_text('Leverage is a whole number from 1 to 125').wait_for()
    s.shot('wrong', target=form, need=1)
    field.fill('20')
    s.shot('typed', target=form, need=1)
    form.locator('[data-pm-order-side="buy"]').click()
    done = form.locator('[data-pm-order-outcome="ok"]')
    done.wait_for()
    s.check('form', 'names the leverage of the placed order', True, '20x' in done.inner_text())
    s.shot('placed', target=form, need=1)

    page.wait_for_timeout(1500)
    page.reload(wait_until='load')
    field.wait_for()
    s.check('reload', 'remembers the leverage', '20', field.input_value())

    for wtype in DEFAULT_RECTS:
        s.close(wtype)
    for wtype in ('dom', 'scalper'):
        menu = open_menu(s, 60, 90)
        menu.locator(f'[data-pm-menu-item="{wtype}"]').click()
        widget = s.widget(wtype)
        s.select_instrument(wtype, **pick)
        inline = widget.get_by_label('Order leverage')
        inline.wait_for()
        s.check(wtype, 'has the leverage of the form', '20', inline.input_value())
        cancel = widget.get_by_role('button', name='Cancel all').bounding_box()
        frame = widget.bounding_box()
        s.check(wtype, 'the last button is inside the window', True, cancel['x'] + cancel['width'] <= frame['x'] + frame['width'])
        page.wait_for_timeout(1500)
        s.shot(wtype, target=widget, need=1)
        s.close(wtype)


PERF_SCENARIOS: dict[str, Callable[[Scenario], None]] = {}


def perf_scenario(fn: Callable[[Scenario], None]) -> Callable[[Scenario], None]:
    PERF_SCENARIOS[fn.__name__.replace('_', '-')] = fn
    return fn


@perf_scenario
def perf_drag(s: Scenario) -> None:
    """Speed of window gestures: three header drags and three resizes of the Chart, and three resizes of the Order Book, whose levels follow its height; 120 pointer moves each."""
    for wtype in ('orderForm', 'transactionHistory'):
        s.close(wtype)
    steps = 120

    def drags() -> None:
        for dx, dy in ((400, -100), (-400, 100), (200, 50)):
            point = s.widget('chart').evaluate(GRAB_JS)
            s.gesture(point[0], point[1], dx, dy, steps=steps)

    def resizes() -> None:
        # The top-left corner: it lies over the header, which no widget content covers.
        for dx, dy in ((150, 60), (-150, -60), (100, 40)):
            point = s.widget('chart').evaluate(HANDLE_JS, 'nw')
            s.gesture(point[0], point[1], dx, dy, steps=steps)

    # An Order Book where the Place Order was: its levels follow its height, so a resize redraws rows.
    menu = open_menu(s, 900, 120)
    menu.locator('[data-pm-menu-item="orderbook"]').click()
    s.widget('orderbook').wait_for()
    s.page.wait_for_timeout(300)
    if s.part('orderbook', 'instrument').count() and 'No Trading Instrument Selected' in s.widget('orderbook').inner_text():
        s.select_instrument('orderbook')
    s.page.wait_for_timeout(1500)

    def book_resizes() -> None:
        for dx, dy in ((-100, 80), (100, -80), (-60, 40)):
            point = s.widget('orderbook').evaluate(HANDLE_JS, 'nw')
            s.gesture(point[0], point[1], dx, dy, steps=steps)

    measure(s, 'drag', drags)
    measure(s, 'resize', resizes)
    measure(s, 'book', book_resizes, 'orderbook')
    s.step('done')


# ------------------------------------------------------------- agent column
# A local install with a stand-in for the agent host (e2e/lib/agentHost.ts),
# whose scripted agent answers `focus`, `propose buy|sell` and `exit`.
AGENT_SCENARIOS: dict[str, Callable[[Scenario], None]] = {}


def agent_scenario(fn: Callable[[Scenario], None]) -> Callable[[Scenario], None]:
    AGENT_SCENARIOS[fn.__name__.replace('_', '-')] = fn
    return fn


# The terminal's text without white space: a long line wraps at any character.
TERMINAL_JS = """() => [...document.querySelectorAll('[data-pm-agent-terminal] .xterm-rows > div')]
  .map((e) => e.textContent).join('').replace(/\\s+/g, '')"""


@agent_scenario
def agent(s: Scenario) -> None:
    """The agent column: opens with Ctrl+`, tells the agent what is on screen, shows its order proposals, remembers its width."""
    page = s.page
    column = page.locator('[data-pm-agent]')
    proposal = column.locator('[data-pm-proposal]')

    def terminal_says(text: str, times: int = 1) -> None:
        want = re.sub(r'\s+', '', text)
        deadline = time.monotonic() + 20
        while (said := page.evaluate(TERMINAL_JS)).count(want) < times:
            if time.monotonic() > deadline:
                raise CheckFailed(f'the terminal does not show {text!r} {times} time(s); its end: {said[-300:]!r}')
            page.wait_for_timeout(100)

    def tell(line: str) -> None:
        page.locator('[data-pm-agent-terminal] .xterm-helper-textarea').focus()
        page.keyboard.type(line)
        page.keyboard.press('Enter')

    def dock() -> list[Any]:
        """The column's width, and what the page leaves free for it."""
        box = column.bounding_box()
        return [round(box['width']) if box else None,
                page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--pm-dock').trim()")]

    s.check('load', 'the page token left the address bar', False, 'page_token' in page.url)
    page.locator('[data-pm-toggle-agent]').wait_for()
    s.check('load', 'open columns', 0, column.count())

    # The host has a session for it at once, and the keys go to the terminal.
    page.keyboard.press('Control+Backquote')
    column.wait_for()
    terminal_says('Scripted agent ready.')
    s.check('open', 'width', [440, '440px'], dock())
    s.check('open', 'the terminal has the keys', True,
            page.evaluate("() => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false"))

    # What the owner looks at reaches the agent.
    s.select_instrument('chart', row_selector='[data-pm-instrument-row$="|binance|spot|BTC/USDT"]')
    s.part('chart', 'header').click(position={'x': 200, 'y': 8})
    page.wait_for_function(
        "() => /Agent sees: .*BTC\\/USDT on Binance spot, 1h, .+ to /.test(document.querySelector('[data-pm-agent-sees]').textContent)")
    tell('focus')
    terminal_says('widget chart; market binance spot BTC/USDT; chart 1h; range known')
    s.shot('open', need=1)

    # A proposed order waits in the column for the owner.
    tell('propose buy')
    proposal.wait_for()
    s.check('proposal', 'proposals outside the column', 0, page.locator('[data-pm-proposal]').count() - proposal.count())
    s.shot('proposal', need=1)
    proposal.get_by_role('button', name='Confirm and place').click()
    proposal.get_by_text('Placed: order').wait_for()
    terminal_says('proposal placed, order')
    proposal.wait_for(state='detached')
    tell('propose sell')
    proposal.get_by_role('button', name='Reject').click()
    terminal_says('proposal rejected')
    proposal.wait_for(state='detached')

    # With the column closed a proposal is a card over the page, over a maximized window too.
    tell('propose buy')
    proposal.wait_for()
    s.press('chart', 'maximize')
    page.locator('[data-pm-agent-terminal] .xterm-helper-textarea').focus()
    page.keyboard.press('Control+Backquote')
    column.wait_for(state='detached')
    card = page.locator('[data-pm-proposal]')
    card.wait_for()
    s.shot('card-over-window', need=1)
    card.get_by_role('button', name='Reject').click()
    card.wait_for(state='detached')
    s.press('chart', 'maximize')
    page.locator('[data-pm-toggle-agent]').click()
    column.wait_for()
    terminal_says('proposal rejected', 2)

    # Width: drag the edge, then find it again after a reload, with the session as it was left.
    edge = column.get_by_role('separator').bounding_box()
    s.gesture(edge['x'] + edge['width'] / 2, 500, -160, 0)
    s.check('resize', 'width', [600, '600px'], dock())
    page.reload(wait_until='load')
    column.wait_for()
    terminal_says('proposal rejected')
    s.check('reload', 'width', [600, '600px'], dock())
    s.shot('reload', need=1)

    # Closed from inside the terminal, it stays closed.
    page.locator('[data-pm-agent-terminal] .xterm-helper-textarea').focus()
    page.keyboard.press('Control+Backquote')
    column.wait_for(state='detached')
    # The page writes a change to IndexedDB 150 ms after it.
    page.wait_for_timeout(500)
    page.reload(wait_until='load')
    page.locator('[data-pm-toggle-agent]').wait_for()
    page.wait_for_timeout(1000)
    s.check('closed', 'open columns', 0, column.count())
    s.check('closed', 'space kept for it', '', page.evaluate("() => document.documentElement.style.getPropertyValue('--pm-dock')"))

    # The agent ends; the button starts another.
    page.locator('[data-pm-toggle-agent]').click()
    column.wait_for()
    terminal_says('proposal rejected')
    tell('exit')
    column.get_by_text('Claude Code ended.').wait_for()
    s.shot('ended', need=1)
    column.get_by_role('button', name='Start again').click()
    column.get_by_text('Claude Code ended.').wait_for(state='detached')
    # A new session with its own screen, not the old one under it.
    page.wait_for_function(f"() => ({TERMINAL_JS})() === 'Scriptedagentready.>'")


# ------------------------------------------------------------------- runner
def launch_options(proxy_port: int) -> dict[str, Any]:
    major = resolve_verstr().split('.', 1)[0]

    def dims(p: dict[str, Any]):
        screen = p.get('screen') if isinstance(p.get('screen'), dict) else {
            k.split('.', 1)[1]: v for k, v in p.items() if k.startswith('screen.')}
        return screen.get('width'), screen.get('height'), screen.get('devicePixelRatio')

    preset = next(p for p in load_presets(major)['presets']['macos'] if dims(p) == (1920, 1200, 1))
    prefs = {
        'network.prefetch-next': False,
        'network.dns.disablePrefetch': True,
        'network.predictor.enabled': False,
        'network.http.speculative-parallel-limit': 0,
        'network.captive-portal-service.enabled': False,
        'network.connectivity-service.enabled': False,
        'network.trr.mode': 5,
        # Browser services that call home; the proxy would refuse them anyway.
        'app.update.auto': False,
        'app.update.enabled': False,
        'media.gmp-manager.updateEnabled': False,
        'media.gmp-gmpopenh264.enabled': False,
        'media.gmp-widevinecdm.enabled': False,
        'browser.safebrowsing.malware.enabled': False,
        'browser.safebrowsing.phishing.enabled': False,
        'browser.safebrowsing.downloads.enabled': False,
        'browser.safebrowsing.downloads.remote.enabled': False,
        'browser.safebrowsing.blockedURIs.enabled': False,
    }
    return dict(
        headless=True, os='macos', fingerprint_preset=preset, window=(VIEWPORT['width'], VIEWPORT['height']),
        locale='en-US', geoip=False, humanize=False, block_webrtc=True, i_know_what_im_doing=True,
        exclude_addons=[DefaultAddons.UBO], telemetry=False, firefox_user_prefs=prefs, main_world_eval=True,
        proxy={'server': f'http://127.0.0.1:{proxy_port}', 'bypass': '127.0.0.1,localhost'},
    )


def run_one(browser, base: str, name: str, out: Path, fixed_ms: int) -> dict[str, Any]:
    started = time.monotonic()
    record: dict[str, Any] = {'ok': False, 'console': [], 'pageErrors': [], 'blocked': []}
    page = browser.new_page(viewport=VIEWPORT, timezone_id='UTC')
    page.set_default_timeout(20000)
    s = Scenario(page, name, out)
    try:
        page.context.add_cookies([{'name': USER_COOKIE, 'value': name, 'url': base}])
        seed = zlib.crc32(name.encode()) & 0xFFFFFFFF
        local = name in AGENT_SCENARIOS
        if local:
            # The real clock: the server hands out tokens and proposals that expire by it.
            page.add_init_script("mw:try { localStorage.setItem('cookie-consent', 'accepted'); } catch (e) {}")
        else:
            page.add_init_script('mw:' + MAIN_WORLD_JS % {'fixed': fixed_ms, 'seed': seed})

        def route(r) -> None:
            url = r.request.url
            if url.startswith(('http://127.0.0.1', 'ws://127.0.0.1', 'data:', 'blob:')):
                r.continue_()
            else:
                record['blocked'].append(url[:300])
                r.abort()

        page.route('**/*', route)
        page.on('console', lambda m: record['console'].append(f'{m.type}: {redact(m.text)}'))
        page.on('pageerror', lambda e: record['pageErrors'].append(redact(str(e))))

        page.goto(base + (f'/#page_token={os.environ["E2E_PAGE_TOKEN"]}' if local else '/'), wait_until='load')
        page.wait_for_selector('[data-pm-workspace]', timeout=30000)
        page.wait_for_selector('[data-pm-widget]', timeout=30000)
        page.evaluate('() => document.fonts.ready.then(() => true)')
        # The default dashboard has a chart: its engine loads on first use, and its
        # history can come after the stream's open candle.
        page.wait_for_function(CHARTS_DRAWN_JS, timeout=30000)
        page.wait_for_timeout(1500)
        clock = {
            'now': page.evaluate('mw:Date.now()'),
            'iso': page.evaluate('mw:new Date().toISOString()'),
            'timeZone': page.evaluate('mw:Intl.DateTimeFormat().resolvedOptions().timeZone'),
            'offset': page.evaluate('mw:new Date().getTimezoneOffset()'),
        }
        record['clock'] = clock
        if not local:
            s.check('load', 'frozen clock', fixed_ms, clock['now'])
        s.check('load', 'time zone offset', 0, clock['offset'])
        if s.failed:
            raise CheckFailed('the page clock is not frozen at the demo clock')

        {**SCENARIOS, **CHECKED_SCENARIOS, **PERF_SCENARIOS, **AGENT_SCENARIOS}[name](s)
        record['ok'] = not s.failed
    except Exception as error:  # one scenario failing must not stop the others
        record['error'] = redact(f'{type(error).__name__}: {error}')
        record['trace'] = redact(traceback.format_exc()[-3000:])
        try:
            page.screenshot(path=str(s.dir / '_failure.png'))
        except Exception:
            pass
    finally:
        s.save()
        record['checks'] = s.failed
        record['shots'] = s.shots
        if s.notes:
            record['notes'] = s.notes
        record['ms'] = round((time.monotonic() - started) * 1000)
        page.context.close()
    return record


def main() -> int:
    # SIGTERM from the runner ends the run like Ctrl+C: the with block below
    # closes the browser instead of leaving it running.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--base', help='terminal URL, http://127.0.0.1:<port>')
    parser.add_argument('--proxy', type=int, help='port of the blocking proxy for everything off loopback')
    parser.add_argument('--out', type=Path, help='output folder')
    parser.add_argument('--demo-now', help='demo clock, ISO 8601 (PROFITMAKER_DEMO_NOW of the server)')
    parser.add_argument('--only', help='comma-separated scenario names')
    parser.add_argument('--list', action='store_true', help='print the scenario names and exit')
    args = parser.parse_args()

    if args.list:
        for name, fn in {**SCENARIOS, **CHECKED_SCENARIOS, **PERF_SCENARIOS, **AGENT_SCENARIOS}.items():
            print(f'{name:14} {(fn.__doc__ or "").strip()}')
        return 0
    if not (args.base and args.proxy and args.out and args.demo_now):
        parser.error('--base, --proxy, --out and --demo-now are required')

    names = [*SCENARIOS, *CHECKED_SCENARIOS]
    if args.only:
        names = [n.strip() for n in args.only.split(',') if n.strip()]
        known = [*SCENARIOS, *CHECKED_SCENARIOS, *PERF_SCENARIOS, *AGENT_SCENARIOS]
        unknown = [n for n in names if n not in known]
        if unknown:
            parser.error(f'unknown scenario(s): {", ".join(unknown)}; known: {", ".join(known)}')
        if any(n in AGENT_SCENARIOS for n in names) and not os.environ.get('E2E_PAGE_TOKEN'):
            parser.error('the agent scenario needs the page token of a local server in E2E_PAGE_TOKEN (bun run e2e -- agent)')

    fixed_ms = int(datetime.fromisoformat(args.demo_now.replace('Z', '+00:00')).timestamp() * 1000)
    args.out.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {
        'demoNow': args.demo_now, 'viewport': VIEWPORT, 'complete': not args.only,
        'browser': resolve_verstr(), 'scenarios': {},
    }
    with Camoucat(**launch_options(args.proxy)) as browser:
        for name in names:
            print(f'e2e: {name}', flush=True)
            record = run_one(browser, args.base, name, args.out, fixed_ms)
            record['compared'] = name in SCENARIOS
            report['scenarios'][name] = record
            status = 'ok' if record['ok'] else ('ERROR ' + record.get('error', '') if record.get('error') else 'FAILED CHECKS')
            unstable = [k for k, v in record['shots'].items() if not v['stable']]
            print(f'e2e: {name}: {status}; {len(record["shots"])} shot(s), {record["ms"]} ms'
                  + (f'; unstable: {", ".join(unstable)}' if unstable else '')
                  + (f'; {len(record["pageErrors"])} page error(s)' if record['pageErrors'] else '')
                  + (f'; blocked {len(record["blocked"])}' if record['blocked'] else ''), flush=True)
    (args.out / 'browser.json').write_text(json.dumps(report, indent=1) + '\n')
    return 0 if all(r['ok'] for r in report['scenarios'].values()) else 1


if __name__ == '__main__':
    sys.exit(main())

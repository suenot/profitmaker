import json, sys, time
from pathlib import Path
from camoufox.sync_api import Camoufox

base = sys.argv[1].rstrip('/')
out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
report = {"base": base, "checks": {}, "console": [], "pageerrors": [], "requests": []}

def check(name, ok, detail=None):
    report["checks"][name] = {"ok": bool(ok), "detail": detail}

def step(name, fn):
    try:
        fn()
    except Exception as e:
        check(name, False, f"{type(e).__name__}: {str(e)[:300]}")

RECT = "el => { const r = el.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, z: +getComputedStyle(el).zIndex, t: el.style.transform}; }"
def rect(page, sel):
    return page.eval_on_selector(sel, RECT)

def on_console(m):
    if m.type in ("error", "warning"):
        report["console"].append({"type": m.type, "text": m.text[:600]})

with Camoufox(headless=True) as browser:
    page = browser.new_page()
    page.set_viewport_size({"width": 1440, "height": 900})
    page.on("console", on_console)
    page.on("pageerror", lambda e: report["pageerrors"].append(str(e)[:600]))
    page.on("request", lambda r: report["requests"].append(r.url))
    page.goto(base + "/", wait_until="load")
    page.wait_for_selector('[data-window="w-notes"]', timeout=20000)
    report["first_window_perf_ms"] = page.evaluate("() => Math.round(performance.now())")
    report["nav"] = page.evaluate("() => { const n = performance.getEntriesByType('navigation')[0]; return n ? {dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd)} : null; }")

    def virtual():
        n0 = page.eval_on_selector_all('[data-window="w-trades"] [data-index]', 'els => els.length')
        page.eval_on_selector('[data-window="w-trades"] [data-testid="vlist"]', 'el => { el.scrollTop = 50000 * 22; }')
        page.wait_for_timeout(300)
        idx = page.eval_on_selector_all('[data-window="w-trades"] [data-index]', 'els => els.map(e => +e.dataset.index)')
        check("virtual.rows_bounded", 10 < n0 < 100, n0)
        check("virtual.scroll_range", 50000 in idx and len(idx) < 100, [min(idx), max(idx), len(idx)] if idx else None)
    step("virtual", virtual)

    def chart():
        page.wait_for_selector('[data-testid="chart"] canvas', timeout=20000)
        cv = page.eval_on_selector_all('[data-testid="chart"] canvas', 'els => els.map(c => [c.width, c.height])')
        check("chart.canvas", any(w > 0 and h > 0 for w, h in cv), cv[:4])
    step("chart", chart)

    state = {}
    def drag():
        notes = rect(page, '[data-window="w-notes"]')
        trades = rect(page, '[data-window="w-trades"]')
        hx, hy = notes["x"] + 80, notes["y"] + 10
        page.mouse.move(hx, hy)
        page.mouse.down()
        page.mouse.move(trades["x"] + trades["w"] + 5 + 80, 300 + 10, steps=12)
        page.wait_for_timeout(60)
        mid = rect(page, '[data-window="w-notes"]')
        page.mouse.up()
        page.wait_for_timeout(120)
        after = rect(page, '[data-window="w-notes"]')
        state["after"] = after
        check("drag.transform_during_gesture", mid["t"].startswith("translate"), mid["t"])
        check("drag.snap_to_neighbor_edge", abs(after["x"] - (trades["x"] + trades["w"])) <= 1 and abs(after["y"] - 300) <= 1, {"trades_right": trades["x"] + trades["w"], "after": after})
        check("drag.transform_cleared", after["t"] == "", after["t"])
    step("drag", drag)

    def persist():
        page.wait_for_timeout(400)
        page.reload(wait_until="load")
        page.wait_for_selector('[data-window="w-notes"]', timeout=20000)
        r = rect(page, '[data-window="w-notes"]')
        a = state["after"]
        check("persist.after_reload", abs(r["x"] - a["x"]) <= 1 and abs(r["y"] - a["y"]) <= 1, r)
    step("persist", persist)

    def resize():
        ch = rect(page, '[data-window="w-chart"]')
        hd = rect(page, '[data-window="w-chart"] [data-resize="se"]')
        sx, sy = hd["x"] + hd["w"] / 2, hd["y"] + hd["h"] / 2
        page.mouse.move(sx, sy); page.mouse.down()
        page.mouse.move(sx + 40, sy + 30, steps=8)
        page.wait_for_timeout(60)
        page.mouse.up(); page.wait_for_timeout(120)
        ch2 = rect(page, '[data-window="w-chart"]')
        check("resize.se", abs(ch2["w"] - ch["w"] - 40) < 1.5 and abs(ch2["h"] - ch["h"] - 30) < 1.5, [ch, ch2])
    step("resize", resize)

    def focus():
        page.click('[data-window="w-trades"] [data-testid="vlist"]')
        page.wait_for_timeout(50)
        zs = page.eval_on_selector_all('[data-window]', 'els => els.map(e => [e.dataset.window, +getComputedStyle(e).zIndex])')
        top = max(zs, key=lambda z: z[1])
        check("focus.bring_to_front", top[0] == "w-trades", zs)
    step("focus", focus)

    def zod_lazy():
        pick = lambda: [u for u in report["requests"] if "contract/layout" in u or "/layout-" in u or "zod" in u]
        before = pick()
        # bring w-notes to front first: after the drag it sits under w-chart
        page.click('[data-window="w-notes"]', position={"x": 10, "y": 60})
        page.click('[data-window="w-notes"] button:has-text("Validate layout")')
        page.wait_for_selector('[data-sonner-toast]:has-text("Layout valid")', timeout=10000)
        after = pick()
        check("zod.lazy_on_demand", len(before) == 0 and len(after) > 0, {"before": before[:3], "after": after[:3]})
        page.screenshot(path=str(out / "terminal.png"))
    step("zod", zod_lazy)

    def reset():
        page.click('[data-window="w-notes"] button:has-text("Reset")')
        page.wait_for_timeout(100)
        # windows live in viewport coordinates (as in the React client); main only measures the area
        main = {"x": 0, "y": 0}
        got = {w: rect(page, f'[data-window="{w}"]') for w in ("w-trades", "w-chart", "w-notes")}
        want = {"w-trades": (20, 80, 380, 420), "w-chart": (440, 80, 620, 420), "w-notes": (20, 540, 380, 180)}
        ok = all(abs(got[k]["x"] - main["x"] - v[0]) < 0.5 and abs(got[k]["y"] - main["y"] - v[1]) < 0.5 and abs(got[k]["w"] - v[2]) < 0.5 and abs(got[k]["h"] - v[3]) < 0.5 for k, v in want.items())
        check("reset.default_layout", ok, {k: [round(got[k]["x"] - main["x"]), round(got[k]["y"] - main["y"]), round(got[k]["w"]), round(got[k]["h"])] for k in got})
    step("reset", reset)

    def frames():
        page.evaluate("() => { window.__f = []; window.__rec = true; let last = performance.now(); const f = (t) => { window.__f.push(t - last); last = t; if (window.__rec) requestAnimationFrame(f); }; requestAnimationFrame(f); }")
        tr = rect(page, '[data-window="w-trades"] [data-drag-handle]')
        page.mouse.move(tr["x"] + 50, tr["y"] + 10); page.mouse.down()
        for i in range(90):
            page.mouse.move(tr["x"] + 50 + i * 3, tr["y"] + 10 + i * 2)
        page.mouse.up()
        f = sorted(page.evaluate("() => { window.__rec = false; return window.__f.slice(1); }"))
        if f:
            report["drag_frames_ms"] = {"n": len(f), "p50": round(f[len(f) // 2], 1), "p95": round(f[int(len(f) * 0.95) - 1], 1), "max": round(f[-1], 1)}
    step("frames", frames)

    def router():
        page.click('a[href="/ui"]')
        page.wait_for_selector('h1:has-text("UI kit on Solid 2")', timeout=10000)
        cur = page.get_attribute('a[href="/ui"]', 'aria-current')
        check("router.navigate", page.url.endswith("/ui") and cur is not None, [page.url, cur])
    step("router", router)

    def dialog():
        page.click('button:has-text("Open dialog")')
        page.wait_for_selector('[role="dialog"]', timeout=5000)
        page.screenshot(path=str(out / "dialog.png"))
        page.keyboard.press("Escape")
        page.wait_for_selector('[role="dialog"]', state="detached", timeout=5000)
        check("kobalte.dialog_escape", True)
    step("dialog", dialog)

    def menu():
        page.click('button:has-text("Widget menu")')
        page.wait_for_selector('[role="menu"]', timeout=5000)
        page.click('[role="menuitem"]:has-text("Save layout")')
        page.wait_for_selector('[data-sonner-toast]:has-text("Layout saved")', timeout=5000)
        check("kobalte.menu_toast", True)
    step("menu", menu)

    def select():
        page.click('[aria-label="Timeframe"]')
        page.wait_for_selector('[role="listbox"]', timeout=5000)
        page.get_by_role("option", name="5m", exact=True).click()
        page.wait_for_function("() => document.querySelector('[data-testid=timeframe]')?.textContent.includes('5m')", timeout=5000)
        check("kobalte.select", True, page.text_content('[data-testid=timeframe]'))
    step("select", select)

    def tooltip():
        page.hover('[aria-label="Help"]')
        page.wait_for_selector('text=Tooltip on Solid 2', timeout=5000)
        check("kobalte.tooltip", True)
    step("tooltip", tooltip)

    def back():
        page.go_back()
        page.wait_for_selector('[data-window="w-trades"]', timeout=10000)
        check("router.back", page.url.rstrip('/') == base, page.url)
    step("back", back)

known = ("scroll-linked positioning effect", "classified as a bounce tracker")
noise = [c for c in report["console"] if not any(k in c["text"] for k in known)]
check("console.clean", not noise and not report["pageerrors"], noise[:5])
report["requests"] = len(report["requests"])
(out / "report.json").write_text(json.dumps(report, indent=2))
fails = [k for k, v in report["checks"].items() if not v["ok"]]
print(json.dumps({"checks": len(report["checks"]), "fails": fails, "console": len(report["console"]), "pageerrors": len(report["pageerrors"])}))

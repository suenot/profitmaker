#!/usr/bin/env python3
"""Compares an E2E run with the reference screenshots and geometry.

    compare.py --reference e2e/reference --actual e2e/out/react [--update]

For each scenario of the run (the folders that <actual>/browser.json lists,
without those it marks "compared": false):

- every screenshot must exist in both folders with the same size, and differ
  in at most --max-ratio of its pixels; a pixel differs when one of its
  channels differs by more than --channel;
- geometry.json must match, numbers within --geometry-tolerance. z-index is
  compared as stacking order: each widget's z becomes its rank among the z
  values of its step (normal, collapsed and maximized widgets together), so
  raising a widget that is already on top may skip a new z-index, while a
  change of which window covers which still fails.

Content a client has not ported yet is marked [data-pm-pending] in it; the
run records those boxes per screenshot, and both images get them painted
over before the comparison. Content that differs on purpose is marked
[data-pm-differs="<id>"]; its boxes are painted over only when the --allow
file documents the id under "regions", so the rest of the shot still counts.

A differing screenshot gets a diff image in <actual>/_diff/<scenario>/: the
actual shot dimmed to grey, differing pixels in red. The summary goes to
<actual>/compare.json. Exit 0 when everything matches, 1 when anything differs.

--update copies the run into the reference instead (only the scenarios that
ran; a full run also removes reference scenarios that no longer exist), and
prints what changed against the old reference.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image


def load_rgba(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return np.asarray(image.convert('RGBA'), dtype=np.int16)


PENDING_FILL = (255, 0, 255, 255)


def box_mask(shape: tuple[int, ...], box: list[float], outward: bool) -> np.ndarray:
    """The pixels of a box (x, y, width, height): widened to whole pixels, or narrowed when not outward."""
    height, width = shape[:2]
    x, y, w, h = box
    lo, hi = (np.floor, np.ceil) if outward else (np.ceil, np.floor)
    x0, y0 = max(0, int(lo(x))), max(0, int(lo(y)))
    x1, y1 = min(width, int(hi(x + w))), min(height, int(hi(y + h)))
    mask = np.zeros((height, width), dtype=bool)
    if x1 > x0 and y1 > y0:
        mask[y0:y1, x0:x1] = True
    return mask


def pending_mask(shape: tuple[int, ...], pending: dict[str, Any], regions: set[str] | None = None) -> np.ndarray:
    """The pending boxes and the documented differing ones, minus what windows and overlays stacked above each of them cover."""
    mask = np.zeros(shape[:2], dtype=bool)
    boxes = list(pending.get('pending', []))
    boxes += [d for d in pending.get('differs', []) if regions and d.get('id') in regions]
    for p in boxes:
        own = box_mask(shape, p['box'], True)
        for other in pending.get('above', []):
            if other['z'] > p['z']:
                own &= ~box_mask(shape, other['box'], False)
        mask |= own
    return mask


def paint_pending(image: np.ndarray, mask: np.ndarray) -> int:
    """Paints the mask in place; returns the pixels painted."""
    image[mask] = PENDING_FILL
    return int(mask.sum())


def compare_png(ref: Path, act: Path, channel: int, max_ratio: float, diff_path: Path,
                pending: dict[str, Any] | None = None, regions: set[str] | None = None) -> dict[str, Any]:
    a, b = load_rgba(ref), load_rgba(act)
    if a.shape != b.shape:
        return {'ok': False, 'reason': f'size {a.shape[1]}x{a.shape[0]} in reference, {b.shape[1]}x{b.shape[0]} now'}
    masked = 0
    if pending:
        a, b = a.copy(), b.copy()
        mask = pending_mask(a.shape, pending, regions)
        masked = paint_pending(a, mask)
        paint_pending(b, mask)
    differs = np.abs(a - b).max(axis=2) > channel
    count = int(differs.sum())
    ratio = count / differs.size
    result: dict[str, Any] = {'ok': ratio <= max_ratio, 'pixels': count, 'ratio': round(ratio, 6)}
    if masked:
        result['pendingPixels'] = masked
    ids = sorted({d.get('id') for d in (pending or {}).get('differs', [])})
    if ids:
        result['regions'] = {'documented': [i for i in ids if regions and i in regions],
                             'undocumented': [i for i in ids if not regions or i not in regions]}
    if count:
        ys, xs = np.nonzero(differs)
        result['bbox'] = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
    if not result['ok']:
        grey = (b[..., :3].mean(axis=2) * 0.35).astype(np.uint8)
        out = np.stack([grey, grey, grey], axis=2)
        out[differs] = (255, 0, 0)
        diff_path.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(out, 'RGB').save(diff_path)
        result['diff'] = str(diff_path)
    return result


def diff_values(ref: Any, act: Any, tolerance: float, path: str, out: list[str]) -> None:
    if isinstance(ref, bool) or isinstance(act, bool):
        if ref is not act:
            out.append(f'{path}: {ref!r} -> {act!r}')
    elif isinstance(ref, (int, float)) and isinstance(act, (int, float)):
        if abs(ref - act) > tolerance:
            out.append(f'{path}: {ref!r} -> {act!r}')
    elif isinstance(ref, dict) and isinstance(act, dict):
        for key in sorted(set(ref) | set(act)):
            if key not in act:
                out.append(f'{path}.{key}: missing now')
            elif key not in ref:
                out.append(f'{path}.{key}: new')
            else:
                diff_values(ref[key], act[key], tolerance, f'{path}.{key}', out)
    elif isinstance(ref, list) and isinstance(act, list):
        if len(ref) != len(act):
            out.append(f'{path}: {len(ref)} item(s) -> {len(act)}')
        for i, (r, a) in enumerate(zip(ref, act)):
            diff_values(r, a, tolerance, f'{path}[{i}]', out)
    elif ref != act:
        out.append(f'{path}: {ref!r} -> {act!r}')


def stacking_order(geometry: Any) -> Any:
    """Replaces each widget's z with its rank among the z values of its step."""
    for step in (geometry.get('steps') or {}).values():
        widgets = step.get('widgets') or []
        values = sorted({w['z'] for w in widgets if isinstance(w.get('z'), (int, float)) and not isinstance(w.get('z'), bool)})
        rank = {z: i + 1 for i, z in enumerate(values)}
        for w in widgets:
            if w.get('z') in rank:
                w['z'] = rank[w['z']]
    return geometry


def apply_allowed(result: dict[str, Any], entry: dict[str, Any] | None) -> dict[str, Any]:
    """Marks the documented differences of a scenario as allowed; the rest still decide."""
    if not entry or 'shots' not in result:
        return result
    allowed_shots = set(entry.get('shots', []))
    # A value path as diff_values prints it; [*] stands for any index.
    patterns = [re.compile(re.escape(p).replace(r'\[\*\]', r'\[\d+\]')) for p in entry.get('geometry', [])]

    def allowed_line(line: str) -> bool:
        path = line.split(':', 1)[0]
        return any(p.fullmatch(path) for p in patterns)

    notes = []
    for shot, item in result['shots'].items():
        missing = item.get('reason') in ('missing in this run', 'not in the reference')
        if not item['ok'] and shot in allowed_shots and not missing:
            item['ok'], item['allowed'] = True, entry['reason']
            notes.append(shot)
    kept = [line for line in result['geometry'] if not allowed_line(line)]
    if len(kept) != len(result['geometry']):
        notes.append(f"{len(result['geometry']) - len(kept)} geometry value(s)")
        result['allowedGeometry'] = [line for line in result['geometry'] if allowed_line(line)]
        result['geometry'] = kept
    result['ok'] = all(item['ok'] for item in result['shots'].values()) and not result['geometry']
    if notes:
        result['allowed'] = {'what': notes, 'reason': entry['reason']}
    return result


def shots(folder: Path) -> set[str]:
    return {p.name for p in folder.glob('*.png') if not p.name.startswith('_')} if folder.is_dir() else set()


def compare_scenario(name: str, ref_dir: Path, act_dir: Path, diff_dir: Path, opts: argparse.Namespace,
                     meta: dict[str, Any] | None = None) -> dict[str, Any]:
    result: dict[str, Any] = {'ok': True, 'shots': {}, 'geometry': []}
    if not ref_dir.is_dir():
        return {'ok': False, 'reason': 'no reference for this scenario (run with --update)'}
    ref_shots, act_shots = shots(ref_dir), shots(act_dir)
    for shot in sorted(ref_shots | act_shots):
        if shot not in act_shots:
            entry = {'ok': False, 'reason': 'missing in this run'}
        elif shot not in ref_shots:
            entry = {'ok': False, 'reason': 'not in the reference'}
        else:
            pending = ((meta or {}).get(shot.removesuffix('.png')) or {}).get('pending')
            entry = compare_png(ref_dir / shot, act_dir / shot, opts.channel, opts.max_ratio, diff_dir / shot, pending,
                                opts.regions)
        result['shots'][shot] = entry
        result['ok'] &= entry['ok']
    ref_geo, act_geo = ref_dir / 'geometry.json', act_dir / 'geometry.json'
    if ref_geo.exists() and act_geo.exists():
        out: list[str] = []
        diff_values(stacking_order(json.loads(ref_geo.read_text())), stacking_order(json.loads(act_geo.read_text())),
                    opts.geometry_tolerance, 'geometry', out)
        result['geometry'] = out
        result['ok'] &= not out
    elif ref_geo.exists() != act_geo.exists():
        result['geometry'] = ['geometry.json missing on one side']
        result['ok'] = False
    return result


def update(reference: Path, actual: Path, names: list[str], complete: bool) -> None:
    reference.mkdir(parents=True, exist_ok=True)
    for name in names:
        target = reference / name
        if target.exists():
            shutil.rmtree(target)
        target.mkdir(parents=True)
        for item in (actual / name).iterdir():
            if item.name.startswith('_'):
                continue
            if item.suffix == '.png' or item.name == 'geometry.json':
                shutil.copy2(item, target / item.name)
    if complete:
        for stale in sorted(p for p in reference.iterdir() if p.is_dir() and p.name not in names):
            shutil.rmtree(stale)
            print(f'compare: removed stale reference {stale.name}')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--actual', type=Path, required=True)
    parser.add_argument('--update', action='store_true', help='copy the run into the reference')
    parser.add_argument('--channel', type=int, default=16, help='channel difference that makes a pixel differ (0-255)')
    parser.add_argument('--max-ratio', type=float, default=0.001, help='share of differing pixels a shot may have')
    parser.add_argument('--geometry-tolerance', type=float, default=0.0, help='allowed difference of geometry numbers')
    parser.add_argument('--allow', type=Path, help='JSON of deliberate differences that do not fail the run: per scenario, shot names and exact geometry value paths ([*] matches any index)')
    opts = parser.parse_args()

    allowed: dict[str, dict[str, Any]] = {}
    opts.regions = set()
    if opts.allow:
        documented = json.loads(opts.allow.read_text())
        for entry in documented['differences']:
            allowed[entry['scenario']] = entry
        opts.regions = {r['id'] for r in documented.get('regions', [])}
    browser = json.loads((opts.actual / 'browser.json').read_text())
    names = [name for name, record in browser['scenarios'].items() if record.get('compared', True)]
    complete = bool(browser.get('complete'))
    report: dict[str, Any] = {'reference': str(opts.reference), 'scenarios': {}}
    for name in names:
        result = compare_scenario(
            name, opts.reference / name, opts.actual / name, opts.actual / '_diff' / name, opts,
            browser['scenarios'][name].get('shots'))
        report['scenarios'][name] = apply_allowed(result, allowed.get(name))
    if complete and opts.reference.is_dir():
        for extra in sorted(p.name for p in opts.reference.iterdir() if p.is_dir() and p.name not in names):
            report['scenarios'][extra] = {'ok': False, 'reason': 'in the reference but not in this run'}
    (opts.actual / 'compare.json').write_text(json.dumps(report, indent=1) + '\n')

    failed = 0
    for name, result in report['scenarios'].items():
        if result['ok']:
            allowed_note = result.get('allowed')
            print(f'compare: {name}: ok' + (f" (documented differences: {', '.join(allowed_note['what'])})" if allowed_note else ''))
            continue
        failed += 1
        print(f'compare: {name}: ' + (result.get('reason') or 'differs'))
        for shot, entry in result.get('shots', {}).items():
            if not entry['ok']:
                detail = entry.get('reason') or f"{entry['pixels']} px ({entry['ratio']:.4%}) in {entry.get('bbox')}"
                undocumented = entry.get('regions', {}).get('undocumented')
                if undocumented:
                    detail += f"; data-pm-differs not in the --allow regions: {', '.join(undocumented)}"
                print(f'  {shot}: {detail}')
        for line in result.get('geometry', [])[:20]:
            print(f'  {line}')

    if opts.update:
        update(opts.reference, opts.actual, names, complete)
        print(f'compare: reference updated for {len(names)} scenario(s)' + (f'; {failed} of them changed' if failed else ''))
        return 0
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())

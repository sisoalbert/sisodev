#!/usr/bin/env python3
"""Rasterise the built variation SVGs to 1000x1000 PNG (renderer 1).

A small evenodd/nonzero scanline filler for absolute M/L/C/Z paths, 4x supersampled.
Reads each variations/*.svg file as written (rect + paths), not the build data.
Usage: python3 frog-svg/render.py variations/*.svg
"""
import re, sys
import numpy as np
from PIL import Image

SS = 4
N = 1000 * SS

def hex2rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

def flatten(d):
    polys, cur, start = [], [], None
    pos = (0.0, 0.0)
    for cmd, args in re.findall(r"([MLCZ])([^MLCZ]*)", d):
        n = [float(v) for v in re.findall(r"-?\d*\.?\d+(?:e-?\d+)?", args)]
        if cmd == "M":
            if cur: polys.append(cur)
            pos = (n[0], n[1]); cur = [pos]; start = pos
            for i in range(2, len(n), 2):
                pos = (n[i], n[i + 1]); cur.append(pos)
        elif cmd == "L":
            for i in range(0, len(n), 2):
                pos = (n[i], n[i + 1]); cur.append(pos)
        elif cmd == "C":
            for i in range(0, len(n), 6):
                p0 = np.array(pos); p1 = np.array(n[i:i + 2]); p2 = np.array(n[i + 2:i + 4]); p3 = np.array(n[i + 4:i + 6])
                t = np.linspace(0, 1, 24)[1:, None]
                pts = (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
                cur.extend(map(tuple, pts)); pos = tuple(p3)
        elif cmd == "Z":
            if cur: polys.append(cur)
            cur = []; pos = start
    if cur: polys.append(cur)
    return polys

def fill_mask(d, rule="nonzero"):
    rows_y = (np.arange(N) + 0.5) / SS
    cols_x = (np.arange(N) + 0.5) / SS
    xs_by_row = [[] for _ in range(N)]
    for poly in flatten(d):
        p = np.array(poly)
        a, b = p, np.roll(p, -1, axis=0)
        for (x0, y0), (x1, y1) in zip(a, b):
            if y0 == y1: continue
            w = 1 if y1 > y0 else -1
            lo, hi = min(y0, y1), max(y0, y1)
            r0 = int(np.ceil(lo * SS - 0.5)); r1 = int(np.ceil(hi * SS - 0.5))
            for r in range(max(r0, 0), min(r1, N)):
                y = rows_y[r]
                x = x0 + (y - y0) * (x1 - x0) / (y1 - y0)
                xs_by_row[r].append((x, w))
    m = np.zeros((N, N), bool)
    for r, xs in enumerate(xs_by_row):
        if not xs: continue
        xs.sort()
        wind = 0
        for i in range(len(xs) - 1):
            wind += xs[i][1]
            inside = (wind % 2 != 0) if rule == "evenodd" else (wind != 0)
            if inside:
                c0 = int(np.ceil(xs[i][0] * SS - 0.5)); c1 = int(np.ceil(xs[i + 1][0] * SS - 0.5))
                m[r, max(c0, 0):max(min(c1, N), 0)] = True
    return m

def render(svg_path, png_path):
    s = open(svg_path).read()
    bg = re.search(r'<rect[^>]*fill="(#[0-9A-Fa-f]{6})"', s).group(1)
    ink = re.search(r'<g fill="(#[0-9A-Fa-f]{6})"', s).group(1)
    img = np.zeros((N, N, 3), float); img[:] = hex2rgb(bg)
    for m in re.finditer(r'<path([^>]*)d="([^"]+)"', s):
        rule = "evenodd" if 'fill-rule="evenodd"' in m.group(1) else "nonzero"
        mask = fill_mask(m.group(2), rule)
        img[mask] = hex2rgb(ink)
    out = img.reshape(1000, SS, 1000, SS, 3).mean(axis=(1, 3))
    Image.fromarray(np.round(out).astype(np.uint8)).save(png_path)

if __name__ == "__main__":
    for f in sys.argv[1:]:
        render(f, f[:-4] + ".png")
        print("rendered", f)

#!/usr/bin/env python3
"""Frog mark, modular build.

Sources (fixed, extracted from frog-vector.afdesign via the Affinity SDK):
  frog-svg/body.svg   frog silhouette, solid (no eyes)
  frog-svg/waves.svg  the two wave bands
  frog-svg/eyes/eyes-NN-name.svg   knock-out geometry for one eye set

Every variation = body + waves + one eyes file. The eyes path is cut out of the
body as a compound path (fill-rule evenodd), so eyes are true holes that show
whatever sits behind the mark.

Run:  python3 frog-svg/build.py
Writes frog-svg/{body,waves}.svg, frog-svg/eyes/*.svg, variations/*.svg and *.png
"""
import math, os, re, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(ROOT)
OUT = os.path.join(PROJ, "variations")
INK = "#302F27"   # sampled from frog-vector-1000.png
BG = "#B6B8A3"    # (182,184,163)
S, TY = 1.1261261261261262, 182.4324324324324  # Affinity base-to-spread transform

# ---------------------------------------------------------------- source paths
def load_raw():
    d = {}
    for line in open(os.path.join(ROOT, "src", "raw_paths.txt")):
        if line.startswith("#") or not line.strip():
            continue
        k, v = line.split(" ", 1)
        d[k] = v.strip()
    return d

def fmt(v):
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s

def transform_path(p, sx, ty):
    out = []
    for cmd, args in re.findall(r"([MCLZ])([^MCLZ]*)", p):
        nums = [float(n) for n in re.findall(r"-?[\d.]+", args)]
        pts = [fmt(nums[i] * sx) + " " + fmt(nums[i + 1] * sx + ty) for i in range(0, len(nums), 2)]
        out.append(cmd + " ".join(pts) if pts else cmd)
    return "".join(out)

# ---------------------------------------------------------------- eye geometry
K = 0.5522847498
L_EYE = (417.35 * S, 175.7 * S + TY)   # (469.99, 380.30)
R_EYE = (619.22 * S, 175.18 * S + TY)  # (697.32, 379.71)
R0 = 46.77 * S                         # original eye radius 52.67

def P(x, y):
    return f"{fmt(x)} {fmt(y)}"

def arc_beziers(cx, cy, r, a0, a1):
    """Cubic segments for a circular arc from angle a0 to a1 (radians, y-down)."""
    n = max(1, int(math.ceil(abs(a1 - a0) / (math.pi / 2) - 1e-9)))
    da = (a1 - a0) / n
    k = 4 / 3 * math.tan(da / 4)
    s = ""
    for i in range(n):
        t0, t1 = a0 + i * da, a0 + (i + 1) * da
        x0, y0 = cx + r * math.cos(t0), cy + r * math.sin(t0)
        x1, y1 = cx + r * math.cos(t1), cy + r * math.sin(t1)
        c1 = (x0 - k * r * math.sin(t0), y0 + k * r * math.cos(t0))
        c2 = (x1 + k * r * math.sin(t1), y1 - k * r * math.cos(t1))
        s += f"C{P(*c1)} {P(*c2)} {P(x1, y1)}"
    return s

def circle(cx, cy, r, ccw=False):
    a0, a1 = (0, -2 * math.pi) if ccw else (0, 2 * math.pi)
    return f"M{P(cx + r, cy)}" + arc_beziers(cx, cy, r, a0, a1) + "Z"

def poly(pts):
    return "M" + "L".join(P(*p) for p in pts) + "Z"

def happy(cx, cy, ro=46, ri=25):
    """Closed, upturned eye: a thick arch with round ends."""
    cy += 14
    t = (ro - ri) / 2
    s = f"M{P(cx - ro, cy)}" + arc_beziers(cx, cy, ro, math.pi, 2 * math.pi)
    s += arc_beziers(cx + (ro + ri) / 2, cy, t, 0, math.pi)
    s += arc_beziers(cx, cy, ri, 2 * math.pi, math.pi)
    s += arc_beziers(cx - (ro + ri) / 2, cy, t, 0, math.pi)
    return s + "Z"

def ring(cx, cy, pupil=20, dx=0.0, dy=0.0):
    return circle(cx, cy, R0) + circle(cx + dx, cy + dy, pupil, ccw=True)

def sparkle(cx, cy, h=50, w=42, pinch=7):
    pts = [(cx, cy - h), (cx + w, cy), (cx, cy + h), (cx - w, cy)]
    ctr = [(cx + pinch, cy - pinch), (cx + pinch, cy + pinch), (cx - pinch, cy + pinch), (cx - pinch, cy - pinch)]
    s = f"M{P(*pts[0])}"
    for i in range(4):
        a, c, b = pts[i], ctr[i], pts[(i + 1) % 4]
        c1 = (a[0] + 2 / 3 * (c[0] - a[0]), a[1] + 2 / 3 * (c[1] - a[1]))
        c2 = (b[0] + 2 / 3 * (c[0] - b[0]), b[1] + 2 / 3 * (c[1] - b[1]))
        s += f"C{P(*c1)} {P(*c2)} {P(*b)}"
    return s + "Z"

def sleepy(cx, cy, r=48, lid=-6):
    """Heavy lid: lower half-disc with a flat top edge."""
    y = cy + lid
    return f"M{P(cx - r, y)}L{P(cx + r, y)}" + arc_beziers(cx, y, r, 0, math.pi) + "Z"

def tri(cx, cy, pointing, back=30, tip=36, half=38):
    d = 1 if pointing == "right" else -1
    return poly([(cx - d * back, cy - half), (cx + d * tip, cy), (cx - d * back, cy + half)])

def slit(cx, cy, h=36, w=10):
    lens = (f"M{P(cx, cy - h)}C{P(cx - w * 1.33, cy - h * 0.45)} {P(cx - w * 1.33, cy + h * 0.45)} {P(cx, cy + h)}"
            f"C{P(cx + w * 1.33, cy + h * 0.45)} {P(cx + w * 1.33, cy - h * 0.45)} {P(cx, cy - h)}Z")
    return circle(cx, cy, R0) + lens

def heart(cx, cy, s=1.0):
    cy += 6
    pts = [(0, 40), (-10, 30), (-50, 5), (-50, -18), (-50, -38), (-34, -48), (-22, -48), (-10, -48), (-2, -40),
           (0, -30), (2, -40), (10, -48), (22, -48), (34, -48), (50, -38), (50, -18), (50, 5), (10, 30), (0, 40)]
    pts = [(cx + x * s, cy + y * s) for x, y in pts]
    out = f"M{P(*pts[0])}"
    for i in range(1, len(pts), 3):
        out += f"C{P(*pts[i])} {P(*pts[i + 1])} {P(*pts[i + 2])}"
    return out + "Z"

def cross(cx, cy, L=42, t=10):
    base = [(-t, -L), (t, -L), (t, -t), (L, -t), (L, t), (t, t), (t, L), (-t, L), (-t, t), (-L, t), (-L, -t), (-t, -t)]
    c, s = math.cos(math.pi / 4), math.sin(math.pi / 4)
    return poly([(cx + x * c - y * s, cy + x * s + y * c) for x, y in base])

def crescent(cx, cy, r1=48, dx=20, dy=-16, r2=42, mirror=False):
    """Disc r1 minus offset disc r2 -> crescent opening up-right (or up-left)."""
    if mirror:
        dx = -dx
    ox, oy = cx + dx, cy + dy
    d = math.hypot(dx, dy)
    a = (r1 * r1 - r2 * r2 + d * d) / (2 * d)
    h = math.sqrt(r1 * r1 - a * a)
    ux, uy = dx / d, dy / d
    mx, my = cx + a * ux, cy + a * uy
    p1 = (mx - h * uy, my + h * ux)
    p2 = (mx + h * uy, my - h * ux)
    ang = lambda x, y, X, Y: math.atan2(Y - y, X - x)
    # outer arc on big circle from p1 to p2 the long way (away from offset circle)
    a1, a2 = ang(cx, cy, *p1), ang(cx, cy, *p2)
    away = math.atan2(-dy, -dx)
    # choose direction that passes through 'away'
    def through(a_s, a_e, ccw):
        span = (a_e - a_s) % (2 * math.pi) if not ccw else -((a_s - a_e) % (2 * math.pi))
        tt = (away - a_s) % (2 * math.pi) if not ccw else -((a_s - away) % (2 * math.pi))
        return (0 <= tt <= span) if not ccw else (span <= tt <= 0), span
    ok, span = through(a1, a2, False)
    if not ok:
        _, span = through(a1, a2, True)
    s = f"M{P(*p1)}" + arc_beziers(cx, cy, r1, a1, a1 + span)
    # inner arc on offset circle from p2 back to p1, the short way inside the big disc
    b2, b1 = ang(ox, oy, *p2), ang(ox, oy, *p1)
    toward = math.atan2(-dy, -dx)
    span2 = (b1 - b2) % (2 * math.pi)
    tt = (toward - b2) % (2 * math.pi)
    if not (0 <= tt <= span2):
        span2 = span2 - 2 * math.pi
    s += arc_beziers(ox, oy, r2, b2, b2 + span2)
    return s + "Z"

def both(fn, **kw):
    return fn(*L_EYE, **kw) + fn(*R_EYE, **kw)

EYES = [
    ("00", "original", "Original open eyes (A)", circle(*L_EYE, R0) + circle(*R_EYE, R0)),
    ("01", "ring", "Ring pupils", both(ring)),
    ("02", "happy", "Happy arcs", both(happy)),
    ("03", "sparkle", "Sparkles", both(sparkle)),
    ("04", "sleepy", "Sleepy lids", both(sleepy)),
    ("05", "focus", "Focused", tri(*L_EYE, "right") + tri(*R_EYE, "left")),
    ("06", "odd", "Big and small", circle(*L_EYE, 64) + circle(R_EYE[0] + 6, R_EYE[1] + 8, 33)),
    ("07", "slit", "Slit pupils", both(slit)),
    ("08", "glance", "Side glance", both(ring, pupil=23, dx=-22, dy=4)),
    ("09", "wink", "Wink", ring(*L_EYE) + happy(*R_EYE)),
    ("10", "heart", "Hearts", both(heart)),
    ("11", "dazed", "Dazed", both(cross)),
    ("12", "moon", "Crescents", crescent(*L_EYE) + crescent(*R_EYE)),
]

# ---------------------------------------------------------------- SVG writing
HEAD = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000">\n'

def write(path, body):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(body)

def main():
    raw = load_raw()
    body = transform_path(raw["BODY"], S, TY)
    waves = transform_path(raw["WAVE1"], S, TY) + raw["WAVE2"].replace(" ", " ")
    write(os.path.join(ROOT, "body.svg"),
          HEAD + f'  <title>Frog body (fixed)</title>\n  <path id="body" fill="{INK}" d="{body}"/>\n</svg>\n')
    write(os.path.join(ROOT, "waves.svg"),
          HEAD + f'  <title>Waves (fixed)</title>\n  <path id="waves" fill="{INK}" d="{waves}"/>\n</svg>\n')
    made = []
    for num, key, title, d in EYES:
        write(os.path.join(ROOT, "eyes", f"eyes-{num}-{key}.svg"),
              HEAD + f'  <title>Eyes {num}: {title} (knock-out shapes, cut from body)</title>\n'
                     f'  <path id="eyes" fill="{INK}" fill-rule="evenodd" d="{d}"/>\n</svg>\n')
        if num == "00":
            continue
        name = f"frog-eyes-{num}-{key}"
        svg = (HEAD + f'  <title>Frog eyes {num}: {title}</title>\n'
               f'  <!-- built by frog-svg/build.py from body.svg + waves.svg + eyes/eyes-{num}-{key}.svg -->\n'
               f'  <rect id="background" width="1000" height="1000" fill="{BG}"/>\n'
               f'  <g fill="{INK}">\n'
               f'    <path id="body-eyes" fill-rule="evenodd" d="{body}{d}"/>\n'
               f'    <path id="waves" d="{waves}"/>\n  </g>\n</svg>\n')
        write(os.path.join(OUT, name + ".svg"), svg)
        made.append(name)
    print("\n".join(made))

if __name__ == "__main__":
    main()

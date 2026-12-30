#!/usr/bin/env python3
"""NFC business card: gerbers + placement file -> 3D model and flat front art.

  python3 build-business-card.py PRODUCTION_DIR OUT.bin OUT.svg

PRODUCTION_DIR is KiCad/production of github.com/skylar-slideshows/nfc_business_card, with its gerber
zip unpacked next to positions.csv. Needs numpy, shapely, mapbox_earcut and gerbonara.

OUT.bin   the model for assets/board-viewer.js. The card stands upright (x along the long edge,
          z up, front toward -y), so both sides come past the right way up as it turns.
OUT.svg   the front seen flat, for the simulator. Rendered to assets/img/business-card-front.webp.
          The LEDs are left out: assets/business-card.js draws them.

The phone number printed on the back is left out of the model on purpose.
"""
import csv, glob, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, mapbox_earcut as earcut
from gerbonara import GerberFile
from gerbonara.utils import MM
from gerbonara.graphic_primitives import Line, Circle, ArcPoly, Arc, Rectangle
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
import pcb3

SRC, OUT_BIN, OUT_SVG = sys.argv[1:4]
T = 0.4                                   # half the 0.8 mm board
PHONE = box(45, -62.2, 65.9, -58.3)       # phone icon and number, back silkscreen
COL = dict(mask=(24, 25, 28), copper=(38, 40, 45), edge=(52, 47, 38), silk=(240, 238, 228), gold=(214, 171, 80), tin=(196, 197, 192),
           ic=(46, 46, 50), res=(33, 33, 37), cap=(150, 118, 92), dot=(120, 120, 124), ledbase=(226, 220, 200), lens=(246, 226, 214), ledmark=(96, 150, 96))
NAMES = list(COL); C = {n: i for i, n in enumerate(NAMES)}


# ------------------------------------------------------------------ gerbers
def shape(p):
    if isinstance(p, Line):
        if (p.x1, p.y1) == (p.x2, p.y2): return Point(p.x1, p.y1).buffer(p.width / 2, quad_segs=4)
        return LineString([(p.x1, p.y1), (p.x2, p.y2)]).buffer(p.width / 2, quad_segs=3)
    if isinstance(p, Circle): return Point(p.x, p.y).buffer(p.r, quad_segs=5 if p.r < .6 else 10)
    if isinstance(p, Rectangle):
        return affinity.rotate(box(p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2), math.degrees(p.rotation), origin=(p.x, p.y))
    if isinstance(p, Arc):                                     # sample the centre line, then give it its width
        cx, cy = p.cx, p.cy; r = math.hypot(p.x1 - cx, p.y1 - cy); a, b = math.atan2(p.y1 - cy, p.x1 - cx), math.atan2(p.y2 - cy, p.x2 - cx)
        if p.clockwise and b >= a: b -= 2 * math.pi
        if not p.clockwise and b <= a: b += 2 * math.pi
        n = max(2, math.ceil(abs(b - a) / .2))
        return LineString([(cx + r * math.cos(a + (b - a) * i / n), cy + r * math.sin(a + (b - a) * i / n)) for i in range(n + 1)]).buffer(p.width / 2, quad_segs=6)
    if isinstance(p, ArcPoly):
        if any(p.arc_centers or []): p = p.approximate_arcs(max_error=.01)
        return Polygon(p.outline).buffer(0)
    raise TypeError(type(p))

def layer(name):
    out, run, dark = Polygon(), [], True
    for o in GerberFile.open(glob.glob(os.path.join(SRC, "*-%s.g*" % name))[0]).objects:
        for p in o.to_primitives(unit=MM):
            if p.polarity_dark != dark:
                out = out.union(unary_union(run)) if dark else out.difference(unary_union(run)); run, dark = [], p.polarity_dark
            run.append(shape(p))
    return (out.union(unary_union(run)) if dark else out.difference(unary_union(run))).buffer(0)

polys = lambda g: [q for q in getattr(g, "geoms", [g]) if q.geom_type == "Polygon" and not q.is_empty]
ring = max(polys(layer("Edge_Cuts")), key=lambda q: q.area)
outline = Polygon(max(ring.interiors, key=lambda r: Polygon(r).area)).buffer(.05).simplify(.01)   # to the centre of the 0.1 mm line
L = {}
for s in "FB":
    cu, mask, silk = layer(s + "_Cu"), layer(s + "_Mask"), layer(s + "_Silkscreen").intersection(outline)
    if s == "B": silk = unary_union([q for q in polys(silk) if not PHONE.contains(q)])
    L[s] = dict(copper=cu.intersection(outline).difference(mask), gold=cu.intersection(mask), silk=silk.difference(mask))
X0, Y0, X1, Y1 = outline.bounds
print("board %.1f x %.1f mm" % (X1 - X0, Y1 - Y0))

parts = [(r["Designator"], float(r["Mid X"]), float(r["Mid Y"]), float(r["Rotation"])) for r in csv.DictReader(open(os.path.join(SRC, "positions.csv"), encoding="utf-8-sig"))]


# ------------------------------------------------------------------ model
class Mesh:
    def __init__(self): self.p, self.n, self.c, self.t = [], [], [], []
    def face(self, pts, colour):
        a, b, c = (np.array(q, float) for q in pts[:3]); n = np.cross(b - a, c - a); n = n / (np.linalg.norm(n) or 1); k = len(self.p)
        self.p += [tuple(map(float, q)) for q in pts]; self.n += [tuple(n)] * len(pts); self.c += [C[colour]] * len(pts)
        for i in range(1, len(pts) - 1): self.t += [k, k + i, k + i + 1]
    def flat(self, geom, side, h, colour, tol=.012, least=.002):
        s = -1 if side == "F" else 1
        for g in polys(geom):
            for q in polys(g.simplify(tol)):
                if q.area < least: continue
                rings = [np.array(r.coords)[:-1] for r in [q.exterior, *q.interiors]]
                v = np.concatenate(rings); tri = earcut.triangulate_float64(v, np.cumsum([len(r) for r in rings]).astype(np.uint32)); k = len(self.p)
                self.p += [(float(x), s * (T + h), float(y)) for x, y in v]; self.n += [(0, s, 0)] * len(v); self.c += [C[colour]] * len(v)
                self.t += [k + int(i) for i in tri]
    def block(self, cx, cy, dx, dy, h0, h1, colour, rot=0, inset=0.0, at=(0, 0)):
        """A box on the front, without its hidden bottom. at is the offset inside the part before it is turned."""
        a = math.radians(rot); ca, sa = math.cos(a), math.sin(a)
        def P(u, v, h): u += at[0]; v += at[1]; return (cx + u * ca - v * sa, -(T + h), cy + u * sa + v * ca)
        x, y = dx / 2, dy / 2; i = inset
        lo = [P(-x, -y, h0), P(x, -y, h0), P(x, y, h0), P(-x, y, h0)]; hi = [P(-x + i, -y + i, h1), P(x - i, -y + i, h1), P(x - i, y - i, h1), P(-x + i, y - i, h1)]
        for k in range(4): self.face([lo[k], lo[(k + 1) % 4], hi[(k + 1) % 4], hi[k]], colour)
        self.face(hi, colour)

m = Mesh()
for s in "FB": m.flat(outline, s, 0, "mask")
e = list(outline.exterior.coords)
for (x0, y0), (x1, y1) in zip(e, e[1:]): m.face([(x0, -T, y0), (x1, -T, y1), (x1, T, y1), (x0, T, y0)], "edge")
for s in "FB":
    m.flat(L[s]["copper"], s, .025, "copper", .02, .02); m.flat(L[s]["gold"], s, .045, "gold"); m.flat(L[s]["silk"], s, .06, "silk")

def chip(x, y, r, l, w, h, body, end):
    m.block(x, y, l - 2 * end, w, .03, h, body, r)
    for q in (-1, 1): m.block(x, y, end, w, 0, h + .015, "tin", r, at=(q * (l - end) / 2, 0))
leds = []
for ref, x, y, r in parts:
    if ref.startswith("LED"):
        leds.append((x, y))
        m.block(x, y, 1.6, .8, .03, .25, "ledbase", r); m.block(x, y, 1.1, .8, .25, .6, "lens", r, .06)
        m.block(x, y, .22, .8, .2, .27, "ledmark", r, at=(-.68, 0))
    elif ref == "C1": pass                                     # tuning footprint, left empty
    elif ref.startswith("R"): chip(x, y, r, 1.0, .5, .35, "res", .2)
    elif ref == "C4": chip(x, y, r, 1.6, .8, .8, "cap", .3)
    elif ref.startswith("C"): chip(x, y, r, 1.0, .5, .5, "cap", .22)
    elif ref == "D1":
        m.block(x, y, 1.7, 1.25, .1, .95, "ic", r, .08); m.block(x, y, .25, 1.05, .94, .965, "dot", r, at=(-.55, 0))
        for q in (-1, 1): m.block(x, y, .45, .3, 0, .15, "tin", r, at=(q * 1.05, 0))
    elif ref == "U3":
        m.block(x, y, 1.6, 2.9, .1, 1.1, "ic", r, .1)
        for u, v in ((-1, .95), (-1, 0), (-1, -.95), (1, .95), (1, -.95)): m.block(x, y, .6, .4, 0, .2, "tin", r, at=(u * 1.1, v))
        m.block(x, y, .3, .3, 1.09, 1.115, "dot", r, at=(-.45, 1.05))
    elif ref == "U1":
        m.block(x, y, 4, 4, 0, .55, "ic", r); m.block(x, y, .4, .4, .55, .565, "dot", r, at=(-1.55, 1.55))
    elif ref == "U2":
        m.block(x, y, 1.6, 1.6, 0, .5, "ic", r); m.block(x, y, .2, .2, .5, .515, "dot", r, at=(-.55, .55))
assert len(leds) == 72, len(leds)
xs, ys = sorted({x for x, y in leds}), sorted({-y for x, y in leds})
print("LED grid %d x %d, first at %.2f, %.2f mm from the top left corner, pitch %.2f" % (len(xs), len(ys), xs[0] - X0, ys[0] + Y1, xs[1] - xs[0]))
print("pads", [(p[0], round(p[1] - X0, 2), round(Y1 - p[2], 2)) for p in parts if p[0] in ("TP19", "TP20", "TP21", "TP22", "TP23", "TP24", "TP25", "TP26")])
model = pcb3.Model(); model.palette = [COL[n] for n in NAMES]
pcb3.add_mesh(model, m.p, m.n, m.c, m.t); pcb3.compact_palette(model); pcb3.write_model(model, OUT_BIN)
print("%d triangles, %.0f KB" % (len(m.t) // 3, os.path.getsize(OUT_BIN) / 1024))


# ------------------------------------------------------------------ flat front
hexa = lambda c: "#%02x%02x%02x" % COL[c]
def path(geom, colour):
    d = "".join("M" + "L".join("%.3f %.3f" % (x - X0, Y1 - y) for x, y in list(r.coords)[:-1]) + "Z" for q in polys(geom) for r in [q.exterior, *q.interiors])
    return '<path fill="%s" fill-rule="evenodd" d="%s"/>' % (hexa(colour), d)
svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %.2f %.2f">' % (X1 - X0, Y1 - Y0), path(outline, "mask")]
svg += [path(L["F"][k], k) for k in ("copper", "gold", "silk")]
def rect(x, y, r, dx, dy, colour, at=(0, 0), rx=.05):
    svg.append('<rect x="%.3f" y="%.3f" width="%g" height="%g" rx="%g" fill="%s" transform="translate(%.3f %.3f) rotate(%g)"/>' % (at[0] - dx / 2, -at[1] - dy / 2, dx, dy, rx, hexa(colour), x - X0, Y1 - y, -r))
for ref, x, y, r in parts:
    if ref[0] in "RC" and ref != "C1":
        l, w = (1.6, .8) if ref == "C4" else (1.0, .5)
        rect(x, y, r, l, w, "tin"); rect(x, y, r, l * .56, w, "res" if ref[0] == "R" else "cap", rx=0)
    elif ref == "D1":
        for q in (-1, 1): rect(x, y, r, .45, .3, "tin", (q * 1.05, 0))
        rect(x, y, r, 1.7, 1.25, "ic"); rect(x, y, r, .2, 1.25, "dot", (-.55, 0), 0)
    elif ref == "U3":
        for u, v in ((-1, .95), (-1, 0), (-1, -.95), (1, .95), (1, -.95)): rect(x, y, r, .6, .4, "tin", (u * 1.1, v))
        rect(x, y, r, 1.6, 2.9, "ic"); rect(x, y, r, .3, .3, "dot", (-.45, 1.05), .15)
    elif ref == "U1": rect(x, y, r, 4, 4, "ic"); rect(x, y, r, .4, .4, "dot", (-1.55, 1.55), .2)
    elif ref == "U2": rect(x, y, r, 1.6, 1.6, "ic"); rect(x, y, r, .2, .2, "dot", (-.55, .55), .1)
open(OUT_SVG, "w").write("\n".join(svg) + "\n</svg>\n")

# Beanie and goggles, fitted to the base body's head (bind space, game axes).
#
# Beanie: a rib-knit cap fitted over the scalp's own outline with a little
# slouch at the crown and a folded cuff, its rim high over the brow, down over
# the ears and low at the nape. It is a garment (drawn by the fabric shader,
# skinned to the head by garments.py and build-gear-model.ts): a hard helmet
# shell with vent slots read as a toy part stuck on the head.
# Goggles: a wraparound frame (superellipse outline with a nose cut-out) with
# a foam face, a separate toric lens set into it, and a strap round the back of
# the beanie with a slider on each side.

import math

import numpy as np
from mathutils import Vector

import gearlib as g

# Head measured on the slimmed base body: crown 1.81 m, temples +-0.074 m at
# 1.74 m, ears +-0.09 m at 1.66-1.70 m, back of the head z -0.10 m, brow z 0.09 m.
HEAD_CENTRE = Vector((0.0, 1.700, -0.005))
# The beanie's rim: high over the brow (under the goggle frame's top), down over the ears and
# low at the nape, so it covers every part of the head the face mesh leaves out.
EDGE_FRONT = 1.747
EDGE_BACK = 1.63
GOGGLE_CENTRE_Z = -0.02
GOGGLE_Y = 1.705

# Knit: 7 mm off the scalp, a folded cuff standing 8 mm proud, and a little slouch (extra volume
# over the crown, more of it towards the back) so it reads as soft knit, not a shell. The cuff's
# folded top runs on a smooth line (the rim without its dip over the ears), 4.2 cm above the rim at
# the front and 6 cm at the back, so from the front it sits just above the goggles and leaves the
# crown showing.
KNIT_EASE = 0.007
CUFF_FRONT = 0.042
CUFF_BACK = 0.060
CUFF_T = 0.008
SLOUCH = 0.026
NA = 60  # azimuth bins (and mesh columns)
NE = 36  # elevation bins
EL0 = -1.2


def beanie_edge(a):
    """Height of the beanie's rim at azimuth a (0 = front, +-pi = back)."""
    w = (0.5 + 0.5 * math.cos(a)) ** 1.6
    ear = 0.014 * math.exp(-((abs(a) - math.radians(100)) / math.radians(28)) ** 2)
    return EDGE_BACK + (EDGE_FRONT - EDGE_BACK) * w - ear


def cuff_top(a):
    """Height of the cuff's folded top edge at azimuth a (src/character/riderLook.ts draws its fold line here)."""
    w = (0.5 + 0.5 * math.cos(a)) ** 1.6
    return EDGE_BACK + (EDGE_FRONT - EDGE_BACK) * w + CUFF_FRONT + (CUFF_BACK - CUFF_FRONT) * (0.5 - 0.5 * math.cos(a))


class BeanieShape:
    """The head's outline round HEAD_CENTRE (the furthest scalp point per azimuth and elevation,
    smoothed), and the knit cap fitted over it."""

    def __init__(self, body):
        c = HEAD_CENTRE
        P = np.array([(p.x, p.y, p.z) for p in body if p.y > 1.56 and abs(p.x) < 0.14 and p.z > -0.17])
        # Leave out the face below the brow (the nose would bulge the front of the cap).
        P = P[~((P[:, 2] > 0.03) & (P[:, 1] < 1.745))]
        d = P - np.array([c.x, c.y, c.z])
        r = np.linalg.norm(d, axis=1)
        az = np.arctan2(d[:, 0], d[:, 2])
        el = np.arcsin(np.clip(d[:, 1] / r, -1, 1))
        ia = np.mod(np.round((az + math.pi) / (2 * math.pi) * NA).astype(int), NA)
        ie = np.clip(np.round((el - EL0) / (math.pi / 2 - EL0) * (NE - 1)).astype(int), 0, NE - 1)
        R = np.zeros((NE, NA))
        np.maximum.at(R, (ie, ia), r)
        # Fill bins with no scalp points from their neighbours, then smooth, never inside the scalp.
        for _ in range(NE + NA):
            empty = R <= 0
            if not empty.any():
                break
            nb = np.maximum(np.maximum(np.roll(R, 1, 1), np.roll(R, -1, 1)), np.maximum(np.vstack([R[1:], R[-1:]]), np.vstack([R[:1], R[:-1]])))
            R = np.where(empty, nb, R)
        raw = R.copy()
        for _ in range(3):
            R = np.maximum(raw, self._smooth(R, 4))
        R = self._smooth(R, 3)
        # The crown: one radius all round near the pole, where the azimuth bins pinch together.
        top = np.linspace(EL0, math.pi / 2, NE)
        w = np.clip((top - 1.2) / 0.3, 0, 1)[:, None]
        R = R * (1 - w) + R.mean(axis=1, keepdims=True) * w
        self.R = R

    @staticmethod
    def _smooth(R, iters):
        for _ in range(iters):
            R = 0.25 * np.roll(R, 1, 1) + 0.5 * R + 0.25 * np.roll(R, -1, 1)
            S = R.copy()
            S[1:-1] = 0.25 * R[:-2] + 0.5 * R[1:-1] + 0.25 * R[2:]
            R = S
        return R

    def scalp(self, a, el):
        """Scalp radius at azimuth a and elevation el (bilinear in the bins)."""
        fa = (a + math.pi) / (2 * math.pi) * NA
        fe = g.clamp((el - EL0) / (math.pi / 2 - EL0) * (NE - 1), 0, NE - 1.001)
        a0 = int(math.floor(fa)) % NA
        e0 = int(math.floor(fe))
        u = fa - math.floor(fa)
        v = fe - e0
        R = self.R
        a1 = (a0 + 1) % NA
        return (R[e0, a0] * (1 - u) + R[e0, a1] * u) * (1 - v) + (R[e0 + 1, a0] * (1 - u) + R[e0 + 1, a1] * u) * v

    def knit(self, a, el, y):
        """Knit radius at azimuth a, elevation el and height y: the cuff stands proud from the rim,
        its folded top edge rounded back down onto the crown."""
        h = y - beanie_edge(a)
        top = cuff_top(a) - y
        cuff = CUFF_T * g.smoothstep(-0.002, 0.004, h) * g.smoothstep(0.0, 0.007, top)
        slouch = SLOUCH * g.smoothstep(0.7, 1.45, el) * (0.75 + 0.25 * max(0.0, -math.cos(a)))
        return self.scalp(a, el) + KNIT_EASE + cuff + slouch

    def point(self, a, y, extra=0.0):
        """The beanie's surface at azimuth a and height y (below the crown), `extra` metres out."""
        c = HEAD_CENTRE
        el = 0.0
        for _ in range(6):
            rr = self.knit(a, el, y) + extra
            el = math.asin(g.clamp((y - c.y) / rr, -0.999, 0.999))
        rr = self.knit(a, el, y) + extra
        return c + Vector((math.cos(el) * math.sin(a), math.sin(el), math.cos(el) * math.cos(a))) * rr

    def point_el(self, a, el, extra=0.0):
        c = HEAD_CENTRE
        rr0 = self.scalp(a, el)
        rr = self.knit(a, el, c.y + rr0 * math.sin(el)) + extra
        return c + Vector((math.cos(el) * math.sin(a), math.sin(el), math.cos(el) * math.cos(a))) * rr

    def radius_xz(self, a, y, extra=0.0):
        """Surface point at azimuth a and height y, pushed out horizontally by `extra`."""
        p = self.point(a, y)
        d = Vector((p.x, 0, p.z - HEAD_CENTRE.z))
        if d.length > 0:
            d.normalize()
        return p + d * extra


def build_beanie(shape):
    """A cuffed rib-knit beanie (bind space): rows by height up the cuff, then by elevation over the
    crown to a cap. The open rim is rolled inwards by garments.py like every other opening."""
    b = g.Builder()
    rows = []
    cuff_rows = 12
    for j in range(cuff_rows + 1):
        u = (j / cuff_rows) ** 0.85
        row = []
        for i in range(NA):
            a = -math.pi + 2 * math.pi * i / NA
            row.append(shape.point(a, g.lerp(beanie_edge(a), cuff_top(a) + 0.003, u)))
        rows.append(row)
    top_el = []
    for i in range(NA):
        p = rows[-1][i]
        top_el.append(math.asin(g.clamp((p.y - HEAD_CENTRE.y) / (p - HEAD_CENTRE).length, -0.999, 0.999)))
    crown_rows = 16
    for j in range(1, crown_rows):
        t = j / crown_rows
        row = []
        for i in range(NA):
            a = -math.pi + 2 * math.pi * i / NA
            el = g.lerp(top_el[i], math.pi / 2, t ** 0.9)
            row.append(shape.point_el(a, el))
        rows.append(row)
    ids = [b.ring(r) for r in rows]
    for r0, r1 in zip(ids, ids[1:]):
        b.bridge(r0, r1)
    b.cap(ids[-1], shape.point_el(0.0, math.pi / 2))
    obj = b.object('beanie', col='garments')
    g.recalc_normals(obj)
    return obj


# ---------------------------------------------------------------- goggles

# Frame outline: a superellipse in (azimuth, height) on an elliptic cylinder round the head.
FRAME_TH = math.radians(80)
FRAME_HH = 0.049
OPEN_TH = math.radians(71)
OPEN_HH = 0.036
FACE_R = (0.106, 0.130)  # foam face (x, z radii about GOGGLE_CENTRE_Z)
FRONT_R = (0.121, 0.156)  # frame front
LENS_R = (0.118, 0.152)


def cyl(th, y, radii, extra=0.0):
    return Vector(((radii[0] + extra) * math.sin(th), y, GOGGLE_CENTRE_Z + (radii[1] + extra) * math.cos(th)))


def outline(th0, hh, n, notch):
    """(azimuth, height) pairs round a superellipse outline with a nose cut-out at the bottom."""
    pts = []
    for k in range(n):
        t = 2 * math.pi * k / n
        u, v = g.superellipse(t, 3.2)
        th = u * th0
        y = GOGGLE_Y + v * hh
        if v < 0:
            y += notch * math.exp(-(th / math.radians(15)) ** 2) * (-v)
        pts.append((th, y))
    return pts


def build_goggles(shape):
    n = 72
    outer = outline(FRAME_TH, FRAME_HH, n, 0.016)
    inner = outline(OPEN_TH, OPEN_HH, n, 0.012)
    b = g.Builder()
    # Rings: face side of the outer edge, front of the outer edge, front of the opening, back of the opening.
    face_o = b.ring([cyl(th, y, FACE_R) for th, y in outer])
    front_o = b.ring([cyl(th, y, FRONT_R) for th, y in outer])
    front_i = b.ring([cyl(th, y, FRONT_R, -0.002) for th, y in inner])
    back_i = b.ring([cyl(th, y, FACE_R, 0.004) for th, y in inner])
    b.bridge(face_o, front_o)
    b.bridge(front_o, front_i)
    b.bridge(front_i, back_i)
    b.bridge(back_i, face_o)
    frame = b.object('goggles')
    g.recalc_normals(frame)

    def frame_mat(c, nrm):
        d = Vector((c.x, 0, c.z - GOGGLE_CENTRE_Z))
        rx, rz = FACE_R
        r = math.sqrt((d.x / (rx + 0.006)) ** 2 + (d.z / (rz + 0.006)) ** 2)
        if r < 1.0:
            return 'goggle_foam'
        return 'goggle_frame'

    g.assign_by_region(frame, frame_mat)

    # Strap: from each side of the frame round the back of the beanie.
    sb = g.Builder()
    rings = []
    steps = 48
    a0 = math.atan2(cyl(FRAME_TH, GOGGLE_Y, FRONT_R).x, cyl(FRAME_TH, GOGGLE_Y, FRONT_R).z - HEAD_CENTRE.z)
    end_l = cyl(FRAME_TH - math.radians(3), GOGGLE_Y, FACE_R, 0.006)
    for k in range(steps + 1):
        a = g.lerp(a0 - math.radians(4), 2 * math.pi - a0 + math.radians(4), k / steps)
        p = shape.radius_xz(a, GOGGLE_Y, 0.0035)
        out = Vector((p.x, 0, p.z - HEAD_CENTRE.z)).normalized()
        # Blend into the frame's side ends.
        e = min(k, steps - k) / steps
        w = 1 - g.smoothstep(0.0, 0.08, e)
        side = end_l.copy()
        if k > steps / 2:
            side.x = -side.x
        p = p.lerp(side, w)
        hw = 0.019
        rings.append([p + Vector((0, -hw, 0)), p + Vector((0, hw, 0)), p + Vector((0, hw, 0)) + out * 0.003, p + Vector((0, -hw, 0)) + out * 0.003])
    sb.loft(rings, cap_start='flat', cap_end='flat')
    strap = sb.object('goggle-strap')
    g.recalc_normals(strap)

    def strap_mat(c, nrm):
        if abs(c.y - GOGGLE_Y) > 0.014:
            return 'goggle_strap_edge'
        return 'goggle_strap'

    g.assign_by_region(strap, strap_mat)
    # Sliders: a small buckle on each side of the strap.
    parts = [frame, strap]
    for s in (1, -1):
        a = s * math.radians(118)
        p = shape.radius_xz(a, GOGGLE_Y, 0.006)
        out = Vector((p.x, 0, p.z - HEAD_CENTRE.z)).normalized()
        along = Vector((0, 1, 0)).cross(out).normalized()
        kb = g.Builder()
        kb.box(p, (0.012, 0.023, 0.003), (along, Vector((0, 1, 0)), out))
        slider = kb.object('goggle-slider')
        g.set_slots(slider, ['goggle_frame'])
        parts.append(slider)
    goggles = g.join(parts, 'goggles')
    g.shade(goggles, 50)

    # Lens: a toric patch set into the opening, bulging out a little at the centre.
    lb = g.Builder()
    cols = 36
    rows = 12
    grid = []
    for i in range(cols + 1):
        u = -1 + 2 * i / cols
        th = u * (OPEN_TH + math.radians(1.5))
        # Top and bottom of the opening at this azimuth (superellipse, nose cut-out).
        span = (1 - abs(u) ** 3.2) ** (1 / 3.2)
        top = GOGGLE_Y + (OPEN_HH + 0.003) * span
        bot = GOGGLE_Y - (OPEN_HH + 0.003) * span + 0.012 * math.exp(-(th / math.radians(15)) ** 2) * span
        col = []
        for j in range(rows + 1):
            v = j / rows
            y = g.lerp(bot, top, v)
            bulge = 0.006 * (1 - u * u) * (1 - (2 * v - 1) ** 2)
            col.append(cyl(th, y, LENS_R, bulge))
        grid.append(lb.ring(col))
    for c0, c1 in zip(grid, grid[1:]):
        for j in range(rows):
            lb.f.append((c0[j], c1[j], c1[j + 1], c0[j + 1]))
    lens = lb.object('lens')
    g.recalc_normals(lens)
    # Outward: the lens faces away from the head.
    lens_out = lens.data.polygons[len(lens.data.polygons) // 2]
    if lens_out.normal.y > 0:  # Blender -y is game +z (front)
        g.flip_normals(lens)
    g.set_slots(lens, ['goggle_lens'])
    g.shade(lens)
    return goggles, lens

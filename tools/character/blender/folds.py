# Cloth folds as closed-form fields over bind-space position (game axes,
# metres). Folds are strokes: short bent curves on a garment's chart, each
# with a width, a depth and tapered ends, placed (with a fixed seed) where
# cloth gathers: above the jacket's drawcord hem, at the gauntlet and inside
# the elbow, under the arms, stacked over the boots, round the knees and the
# crotch, crumpled in the hood, rolled at the gaiter's neck. Between them the
# cloth stays smooth, as real cloth does.
#
# Each garment has a coarse field, which displaces the mesh before it is
# retopologised (only the broad strokes, which the game mesh can carry), and
# a fine field, rasterised into the height map the game bumps with (every
# stroke, plus pockets, the storm flap, hem bands and their welts).
#
# Charts (u along the surface round the axis, v along it; both in metres):
#   torso   v = y, u = theta * 0.17 (theta 0 = wearer's left, pi/2 = front)
#   hem     v = height above the jacket's hem, u as torso
#   sleeve  v = s = |x| out along the arm, u = theta * 0.072 (0 = top, pi/2 = front, pi = under)
#   leg     v = y, u = theta * 0.10 (0 = outside, pi/2 = front, pi = inside)
#   hood    v = y, u = x
#   collar  v = y, u = theta * 0.09; gaiter v = y, u = theta * 0.075

import math

import numpy as np

from garments_math import band, sstep

TORSO_Z = -0.02
ARM_Y = 1.452
ARM_Z = -0.069
JACKET_HEM = (0.795, 0.09)  # hem height at z = 0 and its rise per metre forward (the cut plane)
PANTS_HEM = (0.095, 0.32, -0.08)  # hem height at z = z0, rise per metre forward, z0
HOOD_TOP = 1.53
HOOD_W = [(1.30, 0.018), (1.33, 0.07), (1.37, 0.12), (1.42, 0.155), (1.48, 0.166), (1.53, 0.148)]

R_TORSO = 0.17
R_SLEEVE = 0.072
R_LEG = 0.10
R_COLLAR = 0.09
R_GAITER = 0.075
TAU = 2 * math.pi

# Strokes at least this wide go into the mesh too.
COARSE_WIDTH = 0.012


def hood_width(y):
    ys = np.array([k[0] for k in HOOD_W])
    ws = np.array([k[1] for k in HOOD_W])
    return np.interp(y, ys, ws, left=0.0, right=0.0)


def jacket_hem(p):
    return JACKET_HEM[0] + JACKET_HEM[1] * p[:, 2]


def pants_hem(p):
    return PANTS_HEM[0] + PANTS_HEM[1] * (p[:, 2] - PANTS_HEM[2])


def theta_round(p, cx, cz, flip_x=1.0):
    return np.mod(np.arctan2(p[:, 2] - cz, (p[:, 0] - cx) * flip_x), TAU)


# ---------------------------------------------------------------- strokes

class Stroke:
    """A fold along a quadratic curve a -> b bent by `bend` (metres, to the left of a->b)."""

    def __init__(self, a, b, width, depth, kind='fold', bend=0.0, period=None):
        self.a = np.asarray(a, float)
        self.b = np.asarray(b, float)
        self.w = width
        self.d = depth
        self.kind = kind
        self.period = period
        m = (self.a + self.b) / 2
        t = self.b - self.a
        n = np.array([-t[1], t[0]]) / max(1e-9, np.linalg.norm(t))
        c = m + n * bend
        ts = np.linspace(0, 1, 6)[:, None]
        self.pts = (1 - ts) ** 2 * self.a + 2 * (1 - ts) * ts * c + ts ** 2 * self.b
        self.lo = self.pts.min(0) - width * 2.2
        self.hi = self.pts.max(0) + width * 2.2
        self.mid = self.pts.mean(0)

    def eval(self, u, v, out, scale=1.0, widen=1.0, only=None):
        if self.period is not None:
            u = self.mid[0] + np.mod(u - self.mid[0] + self.period / 2, self.period) - self.period / 2
        m = (u > self.lo[0]) & (u < self.hi[0]) & (v > self.lo[1]) & (v < self.hi[1])
        if only is not None:
            m &= only
        if not m.any():
            return
        uu = u[m]
        vv = v[m]
        best = np.full(len(uu), 1e9)
        tbest = np.zeros(len(uu))
        seg_len = np.linalg.norm(np.diff(self.pts, axis=0), axis=1)
        total = seg_len.sum()
        acc = 0.0
        for k in range(len(self.pts) - 1):
            p0 = self.pts[k]
            p1 = self.pts[k + 1]
            e = p1 - p0
            L2 = max(1e-12, e @ e)
            t = np.clip(((uu - p0[0]) * e[0] + (vv - p0[1]) * e[1]) / L2, 0, 1)
            d = np.hypot(uu - p0[0] - t * e[0], vv - p0[1] - t * e[1])
            closer = d < best
            best = np.where(closer, d, best)
            tbest = np.where(closer, (acc + t * seg_len[k]) / total, tbest)
            acc += seg_len[k]
        x = best / (self.w * widen)
        # Tapered ends: the fold swells in from nothing and dies away.
        env = np.sin(np.pi * np.clip(tbest, 0, 1)) ** 0.8
        if self.kind == 'crease':
            prof = -np.clip(1 - x, 0, 1) ** 2
        elif self.kind == 'ridge':
            prof = np.clip(1 - x * x, 0, 1) ** 2
        else:
            # A compression fold: a rounded crest with a shallow valley either side.
            prof = np.clip(1 - x * x, 0, 1) ** 2 - 0.35 * np.exp(-((x - 1.15) / 0.35) ** 2)
        out[m] += scale * self.d * prof * env


def sum_strokes(strokes, u, v, fine, only=None):
    h = np.zeros(len(u))
    for s in strokes:
        if fine:
            s.eval(u, v, h, 0.55 if s.w >= COARSE_WIDTH else 1.0, 1.0, only)
        elif s.w >= COARSE_WIDTH:
            s.eval(u, v, h, 1.0, 1.25, only)
    return h


def ring_strokes(rng, v_list, period, arcs, width, depth, tilt, length):
    """Broken, tilted rings of folds (stacking): for each v, `arcs` arcs round the chart."""
    out = []
    for v in v_list:
        n = rng.integers(arcs[0], arcs[1] + 1)
        start = rng.uniform(0, period)
        for k in range(n):
            L = rng.uniform(*length) * period
            u0 = start + k * period / n + rng.uniform(-0.04, 0.04)
            dv = rng.uniform(-tilt, tilt)
            out.append(Stroke((u0, v - dv / 2), (u0 + L, v + dv / 2), rng.uniform(*width), rng.uniform(*depth), 'fold', rng.uniform(-0.01, 0.01), period))
    return out


def scatter(rng, n, u_range, v_range, angle, length, width, depth, period=None, kind='fold', bend=0.012):
    """n strokes centred at random in a box, at random angles round `angle` (radians from +u)."""
    out = []
    for _ in range(n):
        cu = rng.uniform(*u_range)
        cv = rng.uniform(*v_range)
        a = rng.uniform(*angle)
        L = rng.uniform(*length)
        du = math.cos(a) * L / 2
        dv = math.sin(a) * L / 2
        out.append(Stroke((cu - du, cv - dv), (cu + du, cv + dv), rng.uniform(*width), rng.uniform(*depth), kind, rng.uniform(-bend, bend), period))
    return out


# ---------------------------------------------------------------- shapes

def crease(d, width):
    return -np.clip(1 - np.abs(d) / width, 0, 1) ** 2


def plateau(d, edge):
    """1 inside (d < 0), rounding off over `edge`, 0 outside: d is a signed distance."""
    return 1 - sstep(-edge, edge, d)


def box_sd(px, py, cx, cy, hx, hy, angle):
    c = math.cos(angle)
    s = math.sin(angle)
    x = (px - cx) * c + (py - cy) * s
    y = -(px - cx) * s + (py - cy) * c
    dx = np.abs(x) - hx
    dy = np.abs(y) - hy
    return np.hypot(np.maximum(dx, 0), np.maximum(dy, 0)) + np.minimum(np.maximum(dx, dy), 0)


def seg_dist(px, py, ax, ay, bx, by):
    """Distance to a segment, the side (+ left of a->b) and the parameter along it."""
    vx = bx - ax
    vy = by - ay
    t = np.clip(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1)
    d = np.hypot(px - (ax + t * vx), py - (ay + t * vy))
    return d, np.sign(vx * (py - ay) - vy * (px - ax)), t


# ---------------------------------------------------------------- jacket

def jacket_regions(p):
    """Soft weights (torso, sleeve, collar, hood) per point."""
    x = np.abs(p[:, 0])
    y = p[:, 1]
    sleeve = sstep(0.215, 0.27, x) * sstep(1.29, 1.34, y)
    hood = (1 - sstep(-0.01, 0.012, x - hood_width(y))) * sstep(-0.07, -0.11, p[:, 2]) * band(y, 1.28, 1.30, HOOD_TOP - 0.005, HOOD_TOP + 0.015)
    hood *= 1 - sleeve
    collar = sstep(1.51, 1.545, y) * (1 - sstep(0.13, 0.16, x)) * (1 - hood) * (1 - sleeve)
    torso = np.clip(1 - sleeve - hood - collar, 0, 1)
    return torso, sleeve, collar, hood


def _jacket_strokes():
    rng = np.random.default_rng(7)
    P = TAU * R_TORSO
    front = math.pi / 2 * R_TORSO
    back = 1.5 * math.pi * R_TORSO
    hem = []
    # Gathers above the drawcord: short, irregularly spaced, leaning a little.
    for k in range(28):
        u = (k + rng.uniform(-0.3, 0.3)) * P / 28
        L = rng.uniform(0.035, 0.085)
        lean = rng.uniform(-0.015, 0.015)
        hem.append(Stroke((u, 0.033), (u + lean, 0.033 + L), rng.uniform(0.008, 0.014), rng.uniform(0.0025, 0.0045), 'fold', rng.uniform(-0.006, 0.006), P))
    # Blousing over them: long, roughly level folds.
    hem += scatter(rng, 10, (0, P), (0.075, 0.135), (-0.25, 0.25), (0.08, 0.2), (0.012, 0.018), (0.002, 0.0035), P, bend=0.02)
    torso = []
    # Drape: long folds falling from the chest and shoulder blades.
    for centre in (front, back):
        for _ in range(6):
            u = centre + rng.uniform(-0.2, 0.2)
            if abs(u - front) < 0.03:
                u += 0.05
            top = rng.uniform(1.18, 1.34)
            bot = rng.uniform(0.93, 1.03)
            torso.append(Stroke((u, top), (u + rng.uniform(-0.03, 0.03), bot), rng.uniform(0.018, 0.03), rng.uniform(0.0022, 0.0038), 'fold', rng.uniform(-0.02, 0.02), P))
    # Under each arm, folds fanning down towards the front and back.
    for side in (0.0, math.pi * R_TORSO):
        for k in range(5):
            to = side + rng.choice([-1, 1]) * rng.uniform(0.05, 0.17)
            torso.append(Stroke((side + rng.uniform(-0.02, 0.02), 1.365), (to, rng.uniform(1.17, 1.27)), rng.uniform(0.009, 0.013), rng.uniform(0.002, 0.003), 'fold', rng.uniform(-0.015, 0.015), P))
    # The back below the hood.
    torso += scatter(rng, 4, (back - 0.12, back + 0.12), (1.12, 1.26), (-0.3, 0.3), (0.1, 0.2), (0.014, 0.02), (0.0016, 0.0026), P, bend=0.02)
    sleeve = []
    PS = TAU * R_SLEEVE
    # Bunched towards the cuff, where the long sleeve piles up over the glove: broken rings.
    sleeve += ring_strokes(rng, list(np.arange(0.528, 0.608, 0.012) + rng.uniform(-0.003, 0.003, 7)), PS, (1, 2), (0.007, 0.011), (0.0038, 0.006), 0.022, (0.35, 0.8))
    sleeve += ring_strokes(rng, [0.54, 0.578], PS, (1, 1), (0.016, 0.02), (0.005, 0.0075), 0.022, (0.6, 0.9))
    # Inside the elbow: chevrons opening towards the shoulder.
    inner = math.pi / 2 * R_SLEEVE
    for k in range(3):
        vc = 0.448 + 0.02 * k + rng.uniform(-0.004, 0.004)
        for sgn in (-1, 1):
            sleeve.append(Stroke((inner, vc), (inner + sgn * rng.uniform(0.04, 0.06), vc - rng.uniform(0.012, 0.024)), rng.uniform(0.006, 0.009), rng.uniform(0.0022, 0.0032), 'fold', 0.0, PS))
    # Twisting folds round the upper arm and forearm, mostly underneath.
    under = math.pi * R_SLEEVE
    for k in range(4):
        u = under + rng.uniform(-0.06, 0.06)
        v0 = rng.uniform(0.23, 0.3)
        sleeve.append(Stroke((u, v0), (u + rng.uniform(0.04, 0.08), v0 + rng.uniform(0.1, 0.16)), rng.uniform(0.012, 0.016), rng.uniform(0.0022, 0.0034), 'fold', rng.uniform(-0.01, 0.01), PS))
    sleeve += scatter(rng, 4, (0, PS), (0.37, 0.46), (0.5, 1.1), (0.05, 0.1), (0.008, 0.012), (0.0018, 0.0028), PS)
    hood = scatter(rng, 16, (-0.12, 0.12), (1.33, 1.52), (-math.pi, math.pi), (0.04, 0.09), (0.008, 0.014), (0.002, 0.0032), None, bend=0.015)
    collar = [Stroke((u, 1.49 + rng.uniform(0, 0.02)), (u + rng.uniform(-0.01, 0.01), 1.55 + rng.uniform(0, 0.03)), rng.uniform(0.007, 0.01), rng.uniform(0.0012, 0.002), 'fold', 0.0, TAU * R_COLLAR)
              for u in (np.arange(10) + rng.uniform(-0.3, 0.3, 10)) * TAU * R_COLLAR / 10]
    return {'hem': hem, 'torso': torso, 'sleeve': sleeve, 'hood': hood, 'collar': collar}


JACKET_STROKES = _jacket_strokes()


def _mesh_jacket_strokes():
    """Deep folds for the game mesh only (8 to 15 mm, 1.2 cm or more wide), so they change the
    silhouette: the sleeve piling up over the gauntlet, rings and chevrons at the elbow, twisting
    folds under the upper arm, folds fanning from the armpits across the chest and back, drape
    falling from the chest and shoulder blades, and a hem that hangs in soft cones. On the body
    they are ridges only (no valley either side), so nothing pulls the jacket in onto the pants
    when the hips flex."""
    rng = np.random.default_rng(11)
    P = TAU * R_TORSO
    PS = TAU * R_SLEEVE
    front = math.pi / 2 * R_TORSO
    back = 1.5 * math.pi * R_TORSO
    sleeve = []
    # Cuff: the long sleeve stacks in broken, tilted rings over the glove.
    sleeve += ring_strokes(rng, [0.528, 0.552, 0.574, 0.596], PS, (1, 2), (0.012, 0.016), (0.009, 0.013), 0.03, (0.45, 0.8))
    # Elbow: broken rings round it and chevrons in its crook.
    sleeve += ring_strokes(rng, [0.425, 0.455], PS, (1, 2), (0.013, 0.017), (0.007, 0.01), 0.03, (0.3, 0.5))
    crook = math.pi / 2 * R_SLEEVE
    for k in range(2):
        vc = 0.47 + 0.028 * k
        for sgn in (-1, 1):
            sleeve.append(Stroke((crook, vc), (crook + sgn * rng.uniform(0.06, 0.08), vc - rng.uniform(0.02, 0.03)), 0.013, rng.uniform(0.007, 0.009), 'fold', 0.0, PS))
    # Under the upper arm: long twisting folds from the armpit out along the sleeve.
    under = math.pi * R_SLEEVE
    for k in range(3):
        u = under + rng.uniform(-0.07, 0.07)
        v0 = rng.uniform(0.2, 0.25)
        sleeve.append(Stroke((u, v0), (u + rng.uniform(0.05, 0.1), v0 + rng.uniform(0.12, 0.17)), rng.uniform(0.014, 0.018), rng.uniform(0.008, 0.011), 'fold', rng.uniform(-0.015, 0.015), PS))
    torso = []
    # From each armpit, folds fanning down across the chest and the back.
    for side in (0.0, math.pi * R_TORSO):
        for sgn in (-1, 1):
            for k in range(2):
                torso.append(Stroke((side + sgn * 0.02, 1.35 - 0.025 * k), (side + sgn * rng.uniform(0.11, 0.2), rng.uniform(1.14, 1.24)), rng.uniform(0.014, 0.018), rng.uniform(0.008, 0.011), 'ridge', sgn * rng.uniform(0.01, 0.025), P))
    # Drape: long folds from the chest and the shoulder blades to the hem (clear of the zip).
    for centre, n in ((front, 4), (back, 5)):
        for k in range(n):
            u = centre + (k - (n - 1) / 2) * 0.085 + rng.uniform(-0.015, 0.015)
            if abs(u - front) < 0.04:
                u += 0.045
            torso.append(Stroke((u, rng.uniform(1.12, 1.2)), (u + rng.uniform(-0.03, 0.03), 0.86), rng.uniform(0.016, 0.022), rng.uniform(0.008, 0.012), 'ridge', rng.uniform(-0.015, 0.015), P))
    hem = []
    # The hem hangs in soft cones between the drawcord gathers, so its edge waves.
    for k in range(14):
        u = (k + rng.uniform(-0.25, 0.25)) * P / 14
        hem.append(Stroke((u, 0.025), (u + rng.uniform(-0.01, 0.01), rng.uniform(0.12, 0.18)), rng.uniform(0.014, 0.019), rng.uniform(0.009, 0.014), 'ridge', 0.0, P))
    return {'sleeve': sleeve, 'torso': torso, 'hem': hem}


MESH_JACKET = _mesh_jacket_strokes()


def mesh_sum(strokes, u, v, only, gain=1.0):
    h = np.zeros(len(u))
    for s in strokes:
        s.eval(u, v, h, gain, 1.15, only)
    return h


def jacket(p, fine):
    torso, sleeve, collar, hood = jacket_regions(p)
    S = JACKET_STROKES
    th = theta_round(p, 0.0, TORSO_Z)
    u = th * R_TORSO
    y = p[:, 1]
    a = y - jacket_hem(p)
    ths = np.mod(np.arctan2(p[:, 2] - ARM_Z, p[:, 1] - ARM_Y), TAU)
    s = np.abs(p[:, 0])
    tw = torso > 0.01
    sw = sleeve > 0.01
    h = torso * (sum_strokes(S['hem'], u, a, fine, tw) + sum_strokes(S['torso'], u, y, fine, tw))
    h += sleeve * sum_strokes(S['sleeve'], ths * R_SLEEVE, s, fine, sw)
    h += hood * sum_strokes(S['hood'], p[:, 0], y, fine, hood > 0.01)
    thc = theta_round(p, 0.0, -0.03)
    h += collar * sum_strokes(S['collar'], thc * R_COLLAR, y, fine, collar > 0.01)
    if not fine:
        M = MESH_JACKET
        h += torso * (mesh_sum(M['torso'], u, y, tw, 1.6) + mesh_sum(M['hem'], u, a, tw, 1.6))
        h += sleeve * mesh_sum(M['sleeve'], ths * R_SLEEVE, s, sw, 1.6)
        return h
    # Hem band with its welt, the zip's storm flap, pockets, the hood's seam and rim.
    hem_band = band(a, -0.02, 0.003, 0.028, 0.033) + 0.7 * crease(a - 0.0305, 0.0028)
    front = sstep(0.0, 0.03, p[:, 2])
    storm = plateau(np.abs(p[:, 0]) - 0.019, 0.0025) * front * sstep(-0.004, 0.004, a) + 0.7 * crease(np.abs(p[:, 0]) - 0.0205, 0.0022) * front
    pk = np.zeros(len(p))
    for sx in (1, -1):
        on = front * (p[:, 0] * sx > 0)
        d, side, t = seg_dist(p[:, 0] * sx, y, 0.072, 1.035, 0.152, 0.875)
        pk += on * (0.8 * crease(d, 0.003) + 0.55 * plateau(d - 0.009, 0.002) * (side < 0) * band(t, -0.05, 0.02, 0.98, 1.05))
        pk += on * 0.35 * plateau(box_sd(p[:, 0] * sx, y, 0.115, 0.95, 0.05, 0.085, -0.45), 0.006)
    d, side, t = seg_dist(p[:, 0], y, 0.07, 1.365, 0.095, 1.215)
    pk += front * (p[:, 0] > 0) * (0.8 * crease(d, 0.0028) + 0.4 * plateau(d - 0.006, 0.0018) * (side > 0) * band(t, -0.03, 0.02, 0.98, 1.03))
    hood_lines = 0.7 * crease(p[:, 0], 0.0025) + crease(y - (HOOD_TOP - 0.028 - 0.3 * p[:, 0] ** 2), 0.0045)
    collar_zip = crease(p[:, 0], 0.0025) * sstep(0.02, 0.05, p[:, 2])
    h += torso * (0.0016 * hem_band + 0.0019 * storm + 0.0018 * pk) + hood * 0.0016 * hood_lines + collar * 0.0012 * collar_zip
    return h


# ---------------------------------------------------------------- pants

def _leg_strokes(seed):
    rng = np.random.default_rng(seed)
    P = TAU * R_LEG
    front = math.pi / 2 * R_LEG
    inner = math.pi * R_LEG
    back = 1.5 * math.pi * R_LEG
    st = []
    # Stacked over the boot: broken, tilted rings, bigger low down, joined by short diagonals.
    vs = 0.135 + np.cumsum(rng.uniform(0.024, 0.036, 7)) - 0.024
    st += ring_strokes(rng, list(vs[vs < 0.34]), P, (2, 3), (0.013, 0.02), (0.0045, 0.0075), 0.035, (0.25, 0.45))
    st += scatter(rng, 6, (0, P), (0.15, 0.3), (0.6, 1.2), (0.03, 0.05), (0.008, 0.012), (0.0025, 0.0035), P)
    # Above and behind the knee.
    st += scatter(rng, 5, (front - 0.06, front + 0.06), (0.46, 0.6), (-0.35, 0.35), (0.05, 0.11), (0.01, 0.015), (0.0025, 0.004), P)
    for k in range(3):
        vc = 0.505 + 0.022 * k
        for sgn in (-1, 1):
            st.append(Stroke((back, vc), (back + sgn * rng.uniform(0.045, 0.07), vc + rng.uniform(0.01, 0.022)), rng.uniform(0.008, 0.011), rng.uniform(0.002, 0.003), 'fold', 0.0, P))
    # Dragging from the crotch down the inside of the thigh.
    for k in range(3):
        u0 = inner + rng.uniform(-0.03, 0.03)
        st.append(Stroke((u0, 0.755), (u0 - rng.uniform(0.04, 0.1), rng.uniform(0.6, 0.66)), rng.uniform(0.012, 0.016), rng.uniform(0.0022, 0.0032), 'fold', rng.uniform(-0.01, 0.01), P))
    # Long folds down the thigh.
    st += scatter(rng, 4, (0, P), (0.66, 0.76), (1.35, 1.8), (0.1, 0.16), (0.014, 0.022), (0.002, 0.003), P)
    return st


LEG_STROKES = {1: _leg_strokes(21), -1: _leg_strokes(22)}


def _mesh_leg_strokes(seed):
    """Deep folds for the game mesh: the stack over the boot, and folds across the front of the
    knee and behind it."""
    rng = np.random.default_rng(seed)
    P = TAU * R_LEG
    front = math.pi / 2 * R_LEG
    back = 1.5 * math.pi * R_LEG
    st = ring_strokes(rng, [0.15, 0.185, 0.22, 0.26, 0.30], P, (2, 3), (0.013, 0.018), (0.009, 0.014), 0.04, (0.25, 0.45))
    for k in range(3):
        vc = 0.47 + 0.035 * k + rng.uniform(-0.006, 0.006)
        st.append(Stroke((front - rng.uniform(0.05, 0.08), vc - 0.01), (front + rng.uniform(0.05, 0.08), vc + 0.01), rng.uniform(0.012, 0.016), rng.uniform(0.007, 0.01), 'fold', rng.uniform(-0.01, 0.01), P))
    for k in range(2):
        vc = 0.5 + 0.03 * k
        for sgn in (-1, 1):
            st.append(Stroke((back, vc), (back + sgn * rng.uniform(0.06, 0.08), vc + rng.uniform(0.015, 0.025)), 0.013, rng.uniform(0.007, 0.009), 'fold', 0.0, P))
    # No deep folds on the upper thigh: with the hip flexed it rises into the jacket's hem.
    return st


MESH_LEG = {1: _mesh_leg_strokes(41), -1: _mesh_leg_strokes(42)}


def pants(p, fine, centres):
    sx = np.where(p[:, 0] >= 0, 1.0, -1.0)
    cx, cz = centres(p[:, 1])
    th = np.mod(np.arctan2(p[:, 2] - cz, (p[:, 0] - sx * cx) * sx), TAU)
    u = th * R_LEG
    y = p[:, 1]
    legs = 1 - sstep(0.72, 0.8, y)
    h = np.zeros(len(p))
    for side in (1, -1):
        h += legs * sum_strokes(LEG_STROKES[side], u, y, fine, (sx == side) & (legs > 0.01))
    # Cargo pocket on the outside of each thigh, its flap on top.
    pu = (th - 0.22) * R_LEG * 1.2
    pu = np.where(th > math.pi, pu - TAU * R_LEG * 1.2, pu)
    cargo = box_sd(pu, y, 0.0, 0.625, 0.055, 0.075, 0.0)
    flap = box_sd(pu, y, 0.0, 0.69, 0.058, 0.017, 0.0)
    if not fine:
        for side in (1, -1):
            h += legs * mesh_sum(MESH_LEG[side], u, y, (sx == side) & (legs > 0.01), 1.3)
        # The pocket and its flap stand off the leg in the mesh, so they read at a distance.
        return h + legs * (0.006 * plateau(cargo, 0.008) + 0.003 * plateau(flap, 0.004))
    a = y - pants_hem(p)
    hem_band = band(a, -0.02, 0.003, 0.026, 0.031) + 0.7 * crease(a - 0.0285, 0.0028)
    pk = 0.6 * plateau(cargo, 0.003) + 0.5 * plateau(flap, 0.002) + 0.6 * crease(flap, 0.0025) * (np.abs(pu) < 0.065)
    return h + legs * (0.0015 * hem_band + 0.0018 * pk)


# ---------------------------------------------------------------- gaiter

def _gaiter_strokes():
    rng = np.random.default_rng(31)
    P = TAU * R_GAITER
    st = ring_strokes(rng, [1.478, 1.495, 1.512, 1.53], P, (2, 3), (0.006, 0.009), (0.0022, 0.0032), 0.012, (0.25, 0.4))
    front = math.pi / 2 * R_GAITER
    st += scatter(rng, 5, (front - 0.05, front + 0.05), (1.56, 1.61), (-0.4, 0.4), (0.03, 0.06), (0.005, 0.008), (0.0012, 0.002), P)
    return st


GAITER_STROKES = _gaiter_strokes()


def gaiter(p, fine):
    th = theta_round(p, 0.0, TORSO_Z)
    return sum_strokes(GAITER_STROKES, th * R_GAITER, p[:, 1], fine)


def beanie(p, fine):
    """The beanie's knit is drawn by the fabric shader (rib and the cuff's fold line): no folds here."""
    return np.zeros(len(p))

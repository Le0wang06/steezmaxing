# Designed cloth details as closed-form fields over bind-space position (game
# axes, metres). The drape itself (the folds at the cuffs, elbows, knees and
# hems) comes from the cloth simulation in the riding stance (cloth_sim.py);
# this file adds what a pattern-maker puts there: the jacket's hem band, storm
# flap, chest pockets, collar zip and the hood's seams; the pants' cargo pocket
# and flap and the hem band; the gaiter's rolled neck; and the few crumples a
# solver at this resolution does not make (in the hood and the collar), as
# strokes: short bent curves on a garment's chart, each with a width, a depth
# and tapered ends.
#
# Each garment has a coarse field, which displaces the mesh before it is
# retopologised (only the strokes wide enough for the game mesh to carry), and
# a fine field, rasterised into the height map the game bumps with.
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
JACKET_HEM = (0.795, 0.09)  # hem height at z = 0 and its rise per metre forward (the cut plane)
PANTS_HEM = (0.095, 0.32, -0.08)  # hem height at z = z0, rise per metre forward, z0
HOOD_TOP = 1.53
HOOD_W = [(1.30, 0.018), (1.33, 0.07), (1.37, 0.12), (1.42, 0.155), (1.48, 0.166), (1.53, 0.148)]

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
    """Fine crumples where the cloth simulation does not reach: the hood lying on the back and the
    collar (both pinned in the drape)."""
    rng = np.random.default_rng(7)
    hood = scatter(rng, 16, (-0.12, 0.12), (1.33, 1.52), (-math.pi, math.pi), (0.04, 0.09), (0.008, 0.014), (0.002, 0.0032), None, bend=0.015)
    collar = [Stroke((u, 1.49 + rng.uniform(0, 0.02)), (u + rng.uniform(-0.01, 0.01), 1.55 + rng.uniform(0, 0.03)), rng.uniform(0.007, 0.01), rng.uniform(0.0012, 0.002), 'fold', 0.0, TAU * R_COLLAR)
              for u in (np.arange(10) + rng.uniform(-0.3, 0.3, 10)) * TAU * R_COLLAR / 10]
    return {'hood': hood, 'collar': collar}


JACKET_STROKES = _jacket_strokes()


def jacket(p, fine):
    """The jacket's designed details (hem band, storm flap, pockets, hood seam) and the hood and
    collar crumples; its folds come from the cloth simulation (cloth_sim.py)."""
    torso, sleeve, collar, hood = jacket_regions(p)
    S = JACKET_STROKES
    y = p[:, 1]
    a = y - jacket_hem(p)
    h = hood * sum_strokes(S['hood'], p[:, 0], y, fine, hood > 0.01)
    thc = theta_round(p, 0.0, -0.03)
    h += collar * sum_strokes(S['collar'], thc * R_COLLAR, y, fine, collar > 0.01)
    if not fine:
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

def pants(p, fine, centres):
    """The pants' designed details (cargo pocket and flap, hem band); their folds come from the cloth
    simulation (cloth_sim.py)."""
    sx = np.where(p[:, 0] >= 0, 1.0, -1.0)
    cx, cz = centres(p[:, 1])
    th = np.mod(np.arctan2(p[:, 2] - cz, (p[:, 0] - sx * cx) * sx), TAU)
    y = p[:, 1]
    legs = 1 - sstep(0.72, 0.8, y)
    h = np.zeros(len(p))
    # Cargo pocket on the outside of each thigh, its flap on top.
    pu = (th - 0.22) * R_LEG * 1.2
    pu = np.where(th > math.pi, pu - TAU * R_LEG * 1.2, pu)
    cargo = box_sd(pu, y, 0.0, 0.625, 0.055, 0.075, 0.0)
    flap = box_sd(pu, y, 0.0, 0.69, 0.058, 0.017, 0.0)
    if not fine:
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

# The rider's clothes: a baggy snowboard jacket (hood down, high collar, zip
# storm flap, hand and chest pockets, drawcord hem), baggy pants that stack
# over the boots, and a knit neck gaiter. Bind space, game axes, like the gear.
#
# How a garment is made:
#   1. Measure the slimmed body round an axis (torso, each arm, each leg, the
#      neck): for each ring, the convex hull of the body's cross-section, so
#      cloth bridges hollows (spine, nose to cheek) as fabric does.
#   2. Drape it: a ring may only come in slowly going down from what it hangs
#      on (chest, shoulder blades, seat, thigh, nose) and a little faster going
#      up, so cloth falls straight instead of following the waist. Add ease,
#      and keep clear of what is under it (pants under the jacket, boots under
#      the pants, the gaiter inside the collar).
#   3. Loft each part as a closed volume, voxel-union them (armpits, crotch,
#      collar and hood blend), smooth, and cut the openings with planes.
#   4. Displace by the coarse folds of folds.py, retopologise to a game mesh
#      with QuadriFlow, and roll every opening inwards as a lip so no edge
#      looks paper thin.
#   5. Unwrap all three into one atlas and rasterise the fine folds of
#      folds.py, evaluated at each texel's bind position, into a height map.
#
# The face (the body triangles between the gaiter and the goggles) is built
# here too, with the base body's skin texture cropped to it.

import math
import time

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc

import cloth_sim
import folds
import foot_gear
import gearlib as g
import head_gear
from garments_math import TAU, band, smooth_rows, smooth_theta, sstep

NT = 96  # angular resolution of the radial profiles

# Part ids (TEXCOORD_1.v x 100 in the export); build-gear-model.ts reads them as the garment kind.
PART = {'jacket': 1, 'pants': 2, 'gaiter': 3, 'beanie': 4}

# Height map: stored as 0.5 + h / (2 * H_SCALE), so H_SCALE metres is full scale
# (src/character/riderLook.ts decodes it with the same scale).
H_SCALE = 0.01
ATLAS = 1024

# Simulation meshes and game meshes, in QuadriFlow quads (about 1 cm and 2 cm apart).
SIM_QUADS = {'jacket': 15000, 'pants': 9000}
GAME_QUADS = {'jacket': 4200, 'pants': 2800}

# Sleeve radius floor by |x| along the arm: full from the dropped shoulder, ending over the
# glove's gauntlet (its open cuff is about 0.068 m round at |x| 0.566). SLEEVE_END is the cuff's cut.
# The sleeve is cut 5 cm longer than it is worn: the drape (cloth_sim.py SLEEVE_STACK) holds its cuff on the
# gauntlet at about 0.62 and the spare length piles up along the forearm.
SLEEVE_STYLE = ([0.15, 0.22, 0.30, 0.40, 0.46, 0.52, 0.56, 0.60, 0.645, 0.695], [0.084, 0.088, 0.085, 0.080, 0.077, 0.076, 0.076, 0.078, 0.078, 0.078])
SLEEVE_END = 0.672
# The collar's cut at the back (it rises 0.16 m per metre forward): low enough to show the chin.
COLLAR_TOP = 1.565


# ---------------------------------------------------------------- profiles

def hull_radial(xy, nt=NT):
    """Radial function (nt angles) of the convex hull of 2D points round the origin."""
    if len(xy) < 3:
        return np.zeros(nt)
    pts = sorted(set(map(tuple, np.round(xy, 6))))
    if len(pts) < 3:
        return np.zeros(nt)

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = np.array(lower[:-1] + upper[:-1])
    th = np.arange(nt) * TAU / nt
    d = np.stack([np.cos(th), np.sin(th)], 1)
    a = hull
    e = np.roll(hull, -1, axis=0) - hull
    r = np.zeros(nt)
    for k in range(len(a)):
        # Ray t*d meets edge a + u*e.
        det = -d[:, 0] * e[k, 1] + d[:, 1] * e[k, 0]
        ok = np.abs(det) > 1e-12
        safe = np.where(ok, det, 1.0)
        t = (-a[k, 0] * e[k, 1] + a[k, 1] * e[k, 0]) / safe
        u = (d[:, 0] * a[k, 1] - d[:, 1] * a[k, 0]) / safe
        hit = ok & (t > 0) & (u >= -1e-9) & (u <= 1 + 1e-9)
        r = np.where(hit, np.maximum(r, t), r)
    return r


class Tube:
    """Rings along an axis: centre c[i], ring basis e1[i], e2[i] (angle 0 on e1, pi/2 on e2)."""

    def __init__(self, centres, e1, e2):
        self.c = np.asarray(centres, float)
        self.e1 = np.asarray(e1, float)
        self.e2 = np.asarray(e2, float)
        a = np.gradient(self.c, axis=0)
        self.axis = a / np.linalg.norm(a, axis=1, keepdims=True)
        self.n = len(self.c)
        self.th = np.arange(NT) * TAU / NT
        self.R = None

    def profile(self, pts, band_half, mask_fn=None, hull=True):
        """Radius of pts round each ring (0 where there are none): their convex hull, or with
        hull=False the outermost point per angle (hollows kept)."""
        R = np.zeros((self.n, NT))
        for i in range(self.n):
            d = pts - self.c[i]
            m = np.abs(d @ self.axis[i]) < band_half
            if mask_fn is not None:
                m &= mask_fn(pts, i)
            if m.sum() < 3:
                continue
            q = d[m]
            xy = np.stack([q @ self.e1[i], q @ self.e2[i]], 1)
            if hull:
                R[i] = hull_radial(xy)
                continue
            th = np.mod(np.arctan2(xy[:, 1], xy[:, 0]), TAU)
            k = (th / TAU * NT).astype(int) % NT
            r = np.zeros(NT)
            np.maximum.at(r, k, np.hypot(xy[:, 0], xy[:, 1]))
            have = np.where(r > 0)[0]
            if len(have) < 3:
                continue
            ext = np.concatenate([have - NT, have, have + NT])
            R[i] = np.interp(np.arange(NT), ext, np.tile(r[have], 3))
        return R

    def ring(self, R, i):
        th = self.th
        return self.c[i] + R[i][:, None] * (np.cos(th)[:, None] * self.e1[i] + np.sin(th)[:, None] * self.e2[i])

    def radius_at(self, i, theta):
        """R of ring i at any angle (periodic linear interpolation)."""
        return np.interp(np.mod(theta, TAU), np.append(self.th, TAU), np.append(self.R[i], self.R[i][0]))

    def volume(self, R, name, extra_start=(), extra_end=()):
        """Closed loft; extra_* = ((offset along axis, radius scale), ...) dome the ends."""
        b = g.Builder()
        rings = []
        for off, k in reversed(extra_start):
            rings.append(self.c[0] - self.axis[0] * off + (self.ring(R, 0) - self.c[0]) * k)
        for i in range(self.n):
            rings.append(self.ring(R, i))
        for off, k in extra_end:
            rings.append(self.c[-1] + self.axis[-1] * off + (self.ring(R, self.n - 1) - self.c[-1]) * k)
        start = rings[0].mean(axis=0)
        end = rings[-1].mean(axis=0)
        b.loft([[Vector(p) for p in r] for r in rings], closed=True, cap_start=Vector(start), cap_end=Vector(end))
        obj = b.object(name, col='garments')
        g.recalc_normals(obj)
        return obj


def drape(R, ease, down, up, step):
    """Cloth on its supports: going down (towards row 0) a ring comes in by at most `down` per metre, going up by `up`."""
    out = R + ease
    for i in range(out.shape[0] - 2, -1, -1):
        out[i] = np.maximum(out[i], out[i + 1] - down * step)
    for i in range(1, out.shape[0]):
        out[i] = np.maximum(out[i], out[i - 1] - up * step)
    return out


def fill_empty(R):
    """Rings with no body points take the nearest measured ring."""
    have = np.where(R.max(axis=1) > 0)[0]
    if len(have) == 0:
        raise RuntimeError('profile measured no body points')
    out = R.copy()
    for i in range(R.shape[0]):
        if R[i].max() <= 0:
            out[i] = R[have[np.argmin(np.abs(have - i))]]
    return out


def boot_points(ref):
    """Snowboard and ski boot surfaces (both feet), which the pants must clear."""
    pts = []
    for disc, spec in (('snowboard', foot_gear.BOARD_BOOT), ('ski', foot_gear.SKI_BOOT)):
        for side, sx in (('lead', 1), ('rear', -1)):
            shape = foot_gear.BootShape(ref.sole(disc, side), sx, spec)
            yr = spec['sole']
            while yr <= spec['top'] + 0.012:
                for p in shape.slice(yr, 48, 0.004):
                    pts.append((p.x, p.y, p.z))
                yr += 0.01
    return np.asarray(pts, float)


# ---------------------------------------------------------------- mesh ops

def object_coords(obj):
    co = np.zeros(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    return np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1)  # Blender -> game


def set_coords(obj, p):
    obj.data.vertices.foreach_set('co', np.stack([p[:, 0], -p[:, 2], p[:, 1]], 1).ravel())
    obj.data.update()


def vertex_normals(obj):
    me = obj.data
    me.update()
    n = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get('normal', n)
    n = n.reshape(-1, 3)
    return np.stack([n[:, 0], n[:, 2], -n[:, 1]], 1)


def cut(obj, co, no):
    """Removes everything on the +no side of the plane through co (game space)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-6, plane_co=g.g2b(co), plane_no=g.g2b(no), clear_outer=True)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def keep_largest(obj):
    """Drops loose fragments a cut can leave behind."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    seen = set()
    comps = []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack = [f]
        comp = []
        seen.add(f.index)
        while stack:
            x = stack.pop()
            comp.append(x)
            for e in x.edges:
                for y in e.link_faces:
                    if y.index not in seen:
                        seen.add(y.index)
                        stack.append(y)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    drop = [f for comp in comps[1:] for f in comp]
    if drop:
        bmesh.ops.delete(bm, geom=drop, context='FACES')
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return [len(c) for c in comps]


def laplacian(obj, iters, factor=0.5):
    m = obj.modifiers.new('smooth', 'SMOOTH')
    m.factor = factor
    m.iterations = iters
    g.apply_all(obj)


def displace(obj, field):
    p = object_coords(obj)
    n = vertex_normals(obj)
    set_coords(obj, p + n * field(p)[:, None])


def retopo(obj, quads):
    """QuadriFlow to about `quads` quads, keeping the open edges; decimation if it fails."""
    g.activate(obj)
    before = len(obj.data.polygons)
    ok = False
    try:
        res = bpy.ops.object.quadriflow_remesh(use_mesh_symmetry=False, use_preserve_sharp=False, use_preserve_boundary=True, preserve_attributes=False, smooth_normals=False, mode='FACES', target_faces=quads, seed=3)
        ok = 'FINISHED' in res and 0.5 * quads < len(obj.data.polygons) < 2.0 * quads
        print('GARMENT quadriflow %s: %s, %d faces' % (obj.name, res, len(obj.data.polygons)))
    except RuntimeError as err:
        print('GARMENT quadriflow failed on %s: %s' % (obj.name, err))
    if not ok:
        print('GARMENT %s: decimating instead of QuadriFlow' % obj.name)
        tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
        m = obj.modifiers.new('decimate', 'DECIMATE')
        m.ratio = quads * 2 / tris
        g.apply_all(obj)
    print('GARMENT %-7s retopo %d -> %d faces' % (obj.name, before, len(obj.data.polygons)))


def draped_copy(obj):
    """A BVH of the draped simulation mesh (bind space, Blender axes), for the fine-fold bake."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    return BVHTree.FromBMesh(bm)


# The fine folds the decimated mesh lost, as height along its normal, clamped inside the map's range.
DRAPED_LIMIT = 0.009
# Only part of it: at full depth the solver's finest wrinkles read as crumpled foil from the chase camera.
DRAPED_GAIN = 0.6


def draped_offset(bvh, pos, nrm):
    """Height of the draped surface over each point (game space) along its normal."""
    n = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
    out = np.zeros(len(pos))
    for i, (p, d) in enumerate(zip(pos, n)):
        hit = bvh.find_nearest(Vector((p[0], -p[2], p[1])), 0.03)
        if hit[0] is None:
            continue
        q = hit[0]
        out[i] = (q.x - p[0]) * d[0] + (q.z - p[1]) * d[1] + (-q.y - p[2]) * d[2]
    return np.clip(out, -DRAPED_LIMIT, DRAPED_LIMIT)


class Follower:
    """Carries a game mesh along with the simulation mesh it was retopologised beside: each game vertex is
    tied to the nearest point of the simulation mesh before the drape (its polygon and the weights of
    that polygon's corners) and keeps its offset from it, so after the drape it lands on the draped
    surface at the same place."""

    def __init__(self, sim, game):
        self.sim = sim
        self.game = game
        bm = bmesh.new()
        bm.from_mesh(sim.data)
        bvh = BVHTree.FromBMesh(bm)
        bm.free()
        polys = [list(p.vertices) for p in sim.data.polygons]
        S = [v.co.copy() for v in sim.data.vertices]
        self.ties = []
        for v in game.data.vertices:
            q, _, face, _ = bvh.find_nearest(v.co)
            corners = polys[face]
            w = poly_3d_calc([S[i] for i in corners], q)
            self.ties.append((corners, w, v.co - q))

    def apply(self):
        S = [v.co.copy() for v in self.sim.data.vertices]
        for v, (corners, w, off) in zip(self.game.data.vertices, self.ties):
            q = Vector((0.0, 0.0, 0.0))
            for i, wi in zip(corners, w):
                q += S[i] * wi
            v.co = q + off
        self.game.data.update()


def add_lips(obj, inward, depth=0.016, thick=0.0035):
    """Rolls every open edge inwards: a short wall `thick` deep, then `depth` along inward(p)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.normal_update()
    boundary = [e for e in bm.edges if e.is_boundary]
    rim = {v for e in boundary for v in e.verts}
    normal = {v: v.normal.copy() for v in rim}
    ret = bmesh.ops.extrude_edge_only(bm, edges=boundary)
    v1 = [v for v in ret['geom'] if isinstance(v, bmesh.types.BMVert)]
    set1 = set(v1)
    e1 = [e for e in ret['geom'] if isinstance(e, bmesh.types.BMEdge) and all(v in set1 for v in e.verts)]
    for v in v1:
        src = next((e.other_vert(v) for e in v.link_edges if e.other_vert(v) in rim), None)
        if src is not None:
            v.co = src.co - normal[src] * thick
    ret2 = bmesh.ops.extrude_edge_only(bm, edges=e1)
    for v in ret2['geom']:
        if isinstance(v, bmesh.types.BMVert):
            p = Vector((v.co.x, v.co.z, -v.co.y))
            v.co = v.co + g.g2b(inward(p)) * depth
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def uv_layers(obj):
    """The two UV maps every exported mesh has (gearlib.mesh_object's): 'uv' and 'part' (u = AO, v = part id)."""
    me = obj.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    me.uv_layers.new(name='uv')
    part = me.uv_layers.new(name='part')
    part.data.foreach_set('uv', [1.0, 0.0] * len(me.loops))


def outward_check(obj, axis_point_fn):
    """Flips the mesh if its normals point at the garment's axis."""
    n = vertex_normals(obj)
    p = object_coords(obj)
    d = p - axis_point_fn(p)
    if np.mean(np.sum(n * d, 1)) < 0:
        g.flip_normals(obj)


# ---------------------------------------------------------------- garments

class Garments:
    def __init__(self, ref):
        self.ref = ref
        self.body = np.asarray(ref.data['body']['positions'], float).reshape(-1, 3)
        self.J = {k: np.asarray(v, float) for k, v in ref.data['joints'].items()}
        self.cuts = {}

    def vertical_tube(self, y0, y1, zc, step=0.01):
        ys = np.arange(y0, y1 + 1e-9, step)
        c = np.stack([np.zeros_like(ys), ys, np.full_like(ys, zc)], 1)
        return Tube(c, np.tile([1.0, 0, 0], (len(ys), 1)), np.tile([0, 0, 1.0], (len(ys), 1))), ys

    def leg_centres(self, sx, ys):
        """Centre of the leg's flesh at each height (not on the bone: the legs splay)."""
        b = self.body
        arr = np.full((len(ys), 2), np.nan)
        for i, y in enumerate(ys):
            m = (np.abs(b[:, 1] - y) < 0.015) & (b[:, 0] * sx > 0.03) & (b[:, 1] > 0.05)
            if m.sum() >= 4:
                q = b[m]
                arr[i] = ((q[:, 0].min() + q[:, 0].max()) / 2, (q[:, 2].min() + q[:, 2].max()) / 2)
        have = np.where(~np.isnan(arr[:, 0]))[0]
        for i in range(len(ys)):
            if np.isnan(arr[i, 0]):
                arr[i] = arr[have[np.argmin(np.abs(have - i))]]
        return smooth_rows(arr, 12)

    def leg_centre_fn(self):
        """y -> (|x| of the left leg's centre, z), for folds.py."""
        t = self.leg[1]
        ys = t.c[:, 1]
        return lambda y: (np.interp(y, ys, t.c[:, 0]), np.interp(y, ys, t.c[:, 2]))

    # ---- pants -------------------------------------------------------------

    def build_pants(self):
        b = self.body
        boots = boot_points(self.ref)
        step = 0.01
        ys = np.arange(0.02, 0.86 + 1e-9, step)
        parts = []
        self.leg = {}
        for sx in (1, -1):
            cen = self.leg_centres(sx, ys)
            c = np.stack([cen[:, 0], ys, cen[:, 1]], 1)
            tube = Tube(c, np.tile([float(sx), 0, 0], (len(ys), 1)), np.tile([0, 0, 1.0], (len(ys), 1)))
            R = fill_empty(tube.profile(b, 0.012, lambda p, i, sx=sx: p[:, 0] * sx > 0.015))
            Rb = tube.profile(boots[boots[:, 0] * sx > 0], 0.01)
            R = np.maximum(smooth_theta(R, 3), Rb + 0.012)
            R = drape(R, 0.03, 0.12, 0.5, step)
            y = ys[:, None]
            th = tube.th[None, :]
            # Baggy: never under these radii (a wide, nearly straight leg), flared over the boots,
            # fuller in front of the shin.
            floor = 0.097 + 0.01 * sstep(0.62, 0.80, y) + 0.008 * (1 - sstep(0.12, 0.34, y))
            floor = floor * (1 + 0.07 * np.maximum(0, np.sin(th)) * (1 - sstep(0.3, 0.6, y)))
            R = smooth_rows(smooth_theta(np.maximum(R, floor), 4), 6)
            tube.R = R
            self.leg[sx] = tube
            parts.append(tube.volume(R, 'pants-leg'))
        hip, hys = self.vertical_tube(0.745, 1.08, -0.02)
        R = fill_empty(hip.profile(b, 0.012, lambda p, i: np.abs(p[:, 0]) < 0.27))
        R = drape(smooth_theta(R, 3), 0.02, 0.2, 0.6, 0.01)
        R = smooth_rows(R, 4)
        hip.R = R
        self.hip = hip
        # Domed underneath, so the crotch rounds off between the legs instead of ending in a shelf.
        parts.append(hip.volume(R, 'pants-hip', extra_start=((0.008, 0.82), (0.018, 0.55), (0.024, 0.25))))
        pants = g.join(parts, 'pants')
        g.remesh(pants, 0.005)
        laplacian(pants, 8, 0.5)
        hem_y, rise, z0 = folds.PANTS_HEM
        # Openings, cut once the closed volume is folded and retopologised (QuadriFlow needs it closed).
        self.cuts['pants'] = [(Vector((0, 1.03, 0)), Vector((0, 1, 0))), (Vector((0, hem_y, z0)), Vector((0, -1, rise)).normalized())]
        self.pants = pants
        return pants

    # ---- jacket ------------------------------------------------------------

    def build_jacket(self):
        b = self.body
        J = self.J
        step = 0.01
        tube, ys = self.vertical_tube(0.70, 1.57, folds.TORSO_Z)

        def torso_mask(p, i):
            lim = 0.205 if tube.c[i, 1] > 1.22 else 0.32
            return np.abs(p[:, 0]) < lim

        R = smooth_theta(fill_empty(tube.profile(b, 0.012, torso_mask)), 3)
        y = ys[:, None]
        # Oversized: a lot of ease, most of it below the chest, and it hangs almost straight down
        # from the chest and shoulder blades (a boxy cut, not a fitted waist).
        ease = 0.04 + 0.016 * (1 - sstep(0.95, 1.25, y))
        R = drape(R, ease, 0.05, 0.35, step)
        # Boxier in section: fuller at the four corners than a round tube.
        R = R * (1 + 0.05 * np.sin(2 * tube.th)[None, :] ** 2)
        # Square shoulders: the shoulder seam runs out level from the collar to the dropped shoulder
        # instead of sloping into the neck, so the rider stands tall in the jacket, not hunched in it.
        R = R + 0.018 * np.cos(tube.th)[None, :] ** 2 * band(y, 1.33, 1.39, 1.45, 1.49)
        # Clear the pants wherever they overlap.
        for i, yy in enumerate(ys):
            k = int(round((yy - self.hip.c[0, 1]) / 0.01))
            if 0 <= k < self.hip.n:
                R[i] = np.maximum(R[i], self.hip.R[k] + 0.016 + 0.01 * np.maximum(0, np.sin(tube.th)))
        R = drape(R, 0.0, 0.05, 0.35, step)
        # The hem blouses over its drawcord: fuller above the band, gathered at it.
        R = R * (1 + 0.03 * band(y, 0.80, 0.85, 0.89, 0.96)) - 0.005 * band(y, 0.76, 0.78, 0.815, 0.83)
        R = smooth_rows(smooth_theta(R, 5), 10)
        tube.R = R
        self.torso = tube
        parts = [tube.volume(R, 'jacket-torso')]

        # Sleeves, from inside the shoulder to inside the glove's gauntlet.
        self.sleeve = {}
        for sx in (1, -1):
            sl = 'l' if sx > 0 else 'r'
            a0 = J['upperarm_' + sl]
            a2 = J['hand_' + sl]
            xs = np.arange(0.15, 0.695 + 1e-9, 0.01)
            zc = np.interp(xs, [a0[0] * sx, a2[0] * sx], [a0[2], a2[2]])
            yc = np.interp(xs, [a0[0] * sx, a2[0] * sx], [a0[1], a2[1]]) - 0.004
            c = np.stack([xs * sx, yc, zc], 1)
            sv = Tube(c, np.tile([0, 1.0, 0], (len(xs), 1)), np.tile([0, 0, 1.0], (len(xs), 1)))
            Rs = smooth_theta(fill_empty(sv.profile(b, 0.012, lambda p, i, sx=sx: p[:, 0] * sx > 0.2)), 3)
            # Out along the arm is "down" the sleeve: it hangs from the shoulder.
            Rs = drape(Rs[::-1], 0.02, 0.12, 0.5, 0.01)[::-1]
            x = xs[:, None]
            # Oversized sleeves from a dropped shoulder, worn over the glove's gauntlet (the gauntlet
            # rides the forearm like the sleeve's end, so it stays inside when the wrist bends).
            style = np.interp(xs, SLEEVE_STYLE[0], SLEEVE_STYLE[1])[:, None]
            Rs = np.maximum(Rs, style)
            # Fuller underneath, where a baggy sleeve sags.
            Rs = Rs * (1 + 0.08 * np.maximum(0, -np.cos(sv.th))[None, :] * band(x, 0.18, 0.26, 0.44, 0.54))
            Rs = smooth_rows(smooth_theta(Rs, 3), 3)
            sv.R = Rs
            self.sleeve[sx] = sv
            parts.append(sv.volume(Rs, 'jacket-sleeve'))

        # High collar round the neck (the gaiter sits inside it).
        col, nys = self.vertical_tube(1.44, 1.60, -0.03)
        Rn = fill_empty(col.profile(b, 0.012, lambda p, i: (np.abs(p[:, 0]) < 0.11) & (p[:, 2] < 0.05)))
        Rc = np.maximum(smooth_theta(np.maximum(Rn, 0.05), 8) + 0.036, 0.088)
        Rc = smooth_rows(smooth_theta(Rc, 12), 6)
        col.R = Rc
        self.collar = col
        parts.append(col.volume(Rc, 'jacket-collar'))

        parts.append(self.hood_volume())
        jacket = g.join(parts, 'jacket')
        g.remesh(jacket, 0.005)
        laplacian(jacket, 6, 0.5)
        # Openings: the hem (dropped at the back), the cuffs inside the gauntlets, the collar top.
        hy, rise = folds.JACKET_HEM
        self.cuts['jacket'] = [(Vector((0, hy, 0)), Vector((0, -1, rise)).normalized()), (Vector((SLEEVE_END, 0, 0)), Vector((1, 0, 0))), (Vector((-SLEEVE_END, 0, 0)), Vector((-1, 0, 0))), (Vector((0, COLLAR_TOP, 0)), Vector((0, 1, 0.16)).normalized())]
        self.jacket = jacket
        return jacket

    def hood_volume(self):
        """The hood, down: a pouch lying on the upper back, wide under the collar, narrowing to its crown, thick where it piles up."""
        t = self.torso
        back = 1.5 * math.pi
        rings = []
        hys = np.arange(1.30, folds.HOOD_TOP + 1e-9, 0.01)
        thick = np.interp(hys, [1.30, 1.33, 1.39, 1.45, 1.50, folds.HOOD_TOP], [0.01, 0.024, 0.036, 0.046, 0.052, 0.048])
        for y, tk in zip(hys, thick):
            i = int(round((y - t.c[0, 1]) / 0.01))
            w = float(folds.hood_width(np.array([y]))[0])
            span = w / t.radius_at(i, back)
            outer = []
            inner = []
            n = 24
            for k in range(n + 1):
                u = -1 + 2 * k / n
                th = back + u * span
                r = t.radius_at(i, th)
                bump = (1 - abs(u) ** 2.4) ** 0.55
                d = np.array([math.cos(th), 0.0, math.sin(th)])
                base = t.c[i] + d * r
                outer.append(base + d * (tk * bump + 0.002))
                inner.append(base - d * 0.02)
            rings.append(outer + inner[::-1])
        b = g.Builder()
        b.loft([[Vector(p) for p in r] for r in rings], closed=True, cap_start=Vector(np.mean(rings[0], 0)), cap_end=Vector(np.mean(rings[-1], 0)))
        obj = b.object('jacket-hood', col='garments')
        g.recalc_normals(obj)
        return obj

    # ---- gaiter ------------------------------------------------------------

    def build_gaiter(self):
        """A tube from inside the collar up over the nose, under the goggles and helmet."""
        b = self.body
        z0 = -0.02
        ys = np.arange(1.455, 1.675 + 1e-9, 0.005)
        tube, _ = self.vertical_tube(1.455, 1.675, z0, 0.005)
        ears = lambda p, i: (np.abs(p[:, 0]) < np.where(p[:, 1] > 1.6, 0.074, 0.12))
        hull = fill_empty(tube.profile(b, 0.006, ears))
        actual = fill_empty(tube.profile(b, 0.006, ears, hull=False))
        y = ys[:, None]
        # Knit is elastic: over the face it only partly bridges the hollows (nose to cheek), round
        # the neck it hangs from the chin.
        R = smooth_theta(actual + (hull - actual) * (0.3 + 0.7 * (1 - sstep(1.56, 1.60, y))), 3)
        R = drape(R, 0.0, 0.5, 2.0, 0.005)
        R = smooth_rows(smooth_theta(R + 0.0075 + 0.008 * (1 - sstep(1.50, 1.58, y)), 3), 2)
        # The top hem hugs the face.
        R -= 0.003 * sstep(1.62, 1.66, y)
        # Smoothing round the tube rounds off the narrow nose peak, which then pokes through the knit
        # as a skin-coloured dot under the goggles: keep the knit clear of the face everywhere.
        R = np.maximum(R, actual + 0.004 * sstep(1.56, 1.60, y))
        for i, yy in enumerate(ys):
            k = int(round((yy - self.collar.c[0, 1]) / 0.01))
            if 0 <= k < self.collar.n and yy < 1.59:
                R[i] = np.minimum(R[i], self.collar.R[k] - 0.007)
        tube.R = R
        self.gaiter_tube = tube
        th = tube.th
        bottom = ys[0]
        if self.ref.data.get('faceOpen', 'eyes') == 'lower':
            # Pulled down: a rolled neck under the jaw line (low under the chin, up behind to tuck
            # 5 mm under the beanie's rim at the nape, 1.63 m), so the chin and mouth show and the
            # back of the neck does not read as a pale strip between the knit and the collar.
            # Shorter, so it starts higher inside the collar, clear of the base of the neck.
            top = 1.605 - 0.04 * sstep(0.3, 0.95, np.sin(th)) + 0.03 * sstep(0.3, 0.9, -np.sin(th))
            bottom = 1.505
        else:
            # Up: over the cheeks to the goggles and over the nose into the frame's nose cut-out (no
            # strip of bare skin between them), lower under the helmet behind.
            top = 1.62 + 0.044 * sstep(-0.6, 0.5, np.sin(th)) + 0.012 * sstep(0.85, 0.99, np.sin(th))
        bm = g.Builder()
        rows = 18
        grid = []
        cols = range(0, NT, 2)
        for k in range(rows + 1):
            yy = bottom + (top - bottom) * (k / rows)
            ring = []
            for j in cols:
                fi = (yy[j] - ys[0]) / 0.005
                i0 = int(min(len(ys) - 2, max(0, math.floor(fi))))
                u = min(1.0, max(0.0, fi - i0))
                r = R[i0, j] * (1 - u) + R[i0 + 1, j] * u
                ring.append(Vector((r * math.cos(th[j]), yy[j], z0 + r * math.sin(th[j]))))
            grid.append(bm.ring(ring))
        for r0, r1 in zip(grid, grid[1:]):
            bm.bridge(r0, r1)
        gaiter = bm.object('gaiter', col='garments')
        g.recalc_normals(gaiter)
        outward_check(gaiter, lambda p: np.stack([np.zeros(len(p)), p[:, 1], np.full(len(p), z0)], 1))
        self.gaiter = gaiter
        return gaiter

    # ---- beanie ------------------------------------------------------------

    def build_beanie(self, shape):
        """The knit beanie (head_gear.build_beanie), finished with the clothes so it shares their atlas and draw."""
        beanie = head_gear.build_beanie(shape)
        outward_check(beanie, lambda p: np.tile([head_gear.HEAD_CENTRE.x, head_gear.HEAD_CENTRE.y, head_gear.HEAD_CENTRE.z], (len(p), 1)))
        self.beanie = beanie
        return beanie

    # ---- finishing ---------------------------------------------------------

    def fields(self):
        centres = self.leg_centre_fn()
        return {
            'jacket': lambda p, fine: folds.jacket(p, fine),
            'pants': lambda p, fine: folds.pants(p, fine, centres),
            'gaiter': lambda p, fine: folds.gaiter(p, fine),
            'beanie': lambda p, fine: folds.beanie(p, fine),
        }

    def finish(self, height_path):
        """Coarse folds, game meshes, lips, the shared atlas and the height map. Returns the four objects."""
        F = self.fields()
        objs = [self.jacket, self.pants, self.gaiter, self.beanie]
        for o in objs:
            displace(o, lambda p, f=F[o.name]: f(p, False))
        # Two retopologies of each closed garment: a dense one (about 1 cm) the cloth is simulated on, and
        # the game mesh in clean quads. The pants are draped, then the jacket over them, in the riding
        # stance (cloth_sim.py); the game mesh follows the draped surface, and what it is too coarse to
        # carry goes into the height map.
        sims = {}
        for o in (self.jacket, self.pants):
            sim = o.copy()
            sim.data = o.data.copy()
            sim.name = 'sim-' + o.name
            o.users_collection[0].objects.link(sim)
            retopo(sim, SIM_QUADS[o.name])
            retopo(o, GAME_QUADS[o.name])
            for m in (sim, o):
                for co, no in self.cuts[o.name]:
                    cut(m, co, no)
                print('GARMENT %s pieces after cuts %s' % (m.name, keep_largest(m)[:4]))
            sims[o.name] = sim
        follow = {name: Follower(sims[name], getattr(self, name)) for name in sims}
        t0 = time.time()
        cloth_sim.drape(cloth_sim.Skin(self.ref), [('pants', sims['pants']), ('jacket', sims['jacket'])], boot_points(self.ref), lambda name, st: print('GARMENT drape %s %s' % (name, st)))
        print('GARMENT drape in %.1f s' % (time.time() - t0))
        self.draped = {}
        for name, sim in sims.items():
            follow[name].apply()
            self.draped[name] = draped_copy(sim)
            bpy.data.objects.remove(sim)

        def jacket_in(p):
            if p.y < 1.0:
                return Vector((0, 1, 0))
            if abs(p.x) > 0.45:
                return Vector((-math.copysign(1, p.x), 0, 0))
            return Vector((0, -1, 0))

        add_lips(self.jacket, jacket_in)
        add_lips(self.pants, lambda p: Vector((0, 1, 0)) if p.y < 0.6 else Vector((0, -1, 0)))
        add_lips(self.gaiter, lambda p: Vector((0, -1, 0)) if p.y > 1.55 else Vector((0, 1, 0)), depth=0.01, thick=0.002)
        # The beanie's rim rolls up inside, as the fold of a knit cuff does.
        add_lips(self.beanie, lambda p: Vector((0, 1, 0)), depth=0.012, thick=0.004)
        for o in objs:
            o.data.shade_smooth()
            uv_layers(o)
            g.tag(o, PART[o.name])
            g.set_slots(o, ['fabric_' + o.name])
        self.unwrap(objs)
        H = self.raster(objs, F)
        save_height(H, height_path)
        for o in objs:
            print('GARMENT %-7s %6d triangles' % (o.name, g.triangles(o)))
        return objs

    def unwrap(self, objs):
        for o in bpy.context.view_layer.objects:
            o.select_set(False)
        for o in objs:
            o.data.uv_layers.active = o.data.uv_layers['uv']
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(70), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
        bpy.ops.uv.select_all(action='SELECT')
        bpy.ops.uv.average_islands_scale()
        bpy.ops.uv.pack_islands(rotate=True, margin=0.005)
        bpy.ops.object.mode_set(mode='OBJECT')

    def raster(self, objs, F, size=ATLAS):
        """Fine folds at every texel the atlas covers (texel centres), dilated past the islands' edges."""
        H = np.zeros((size, size))
        hits = np.zeros((size, size), int)
        for o in objs:
            me = o.data
            me.calc_loop_triangles()
            nt = len(me.loop_triangles)
            loops = np.zeros(nt * 3, int)
            me.loop_triangles.foreach_get('loops', loops)
            loops = loops.reshape(-1, 3)
            uv = np.zeros(len(me.loops) * 2)
            me.uv_layers['uv'].data.foreach_get('uv', uv)
            uv = uv.reshape(-1, 2)
            lv = np.zeros(len(me.loops), int)
            me.loops.foreach_get('vertex_index', lv)
            P = object_coords(o)
            N = vertex_normals(o)
            pix_x, pix_y, pos, nrm = [], [], [], []
            for tri in loops:
                t = uv[tri] * size - 0.5
                lo = np.floor(t.min(0)).astype(int)
                hi = np.ceil(t.max(0)).astype(int)
                xs, ys = np.meshgrid(np.arange(max(lo[0], 0), min(hi[0], size - 1) + 1), np.arange(max(lo[1], 0), min(hi[1], size - 1) + 1))
                xs = xs.ravel()
                ys = ys.ravel()
                if len(xs) == 0:
                    continue
                (x0, y0), (x1, y1), (x2, y2) = t
                det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
                if abs(det) < 1e-12:
                    continue
                l0 = ((y1 - y2) * (xs - x2) + (x2 - x1) * (ys - y2)) / det
                l1 = ((y2 - y0) * (xs - x2) + (x0 - x2) * (ys - y2)) / det
                l2 = 1 - l0 - l1
                m = (l0 > -0.02) & (l1 > -0.02) & (l2 > -0.02)
                if not m.any():
                    continue
                v = P[lv[tri]]
                pos.append(l0[m, None] * v[0] + l1[m, None] * v[1] + l2[m, None] * v[2])
                n = N[lv[tri]]
                nrm.append(l0[m, None] * n[0] + l1[m, None] * n[1] + l2[m, None] * n[2])
                pix_x.append(xs[m])
                pix_y.append(ys[m])
            if not pos:
                continue
            pos = np.concatenate(pos)
            px = np.concatenate(pix_x)
            py = np.concatenate(pix_y)
            h = F[o.name](pos, True)
            if o.name in self.draped:
                h += DRAPED_GAIN * draped_offset(self.draped[o.name], pos, np.concatenate(nrm))
            np.add.at(H, (py, px), h)
            np.add.at(hits, (py, px), 1)
        covered = hits > 0
        H[covered] /= hits[covered]
        print('GARMENT atlas coverage %.1f%%, height range %.4f..%.4f m' % (100 * covered.mean(), H[covered].min(), H[covered].max()))
        # Dilate into the gutters so filtering and mips never pull in a false edge.
        filled = covered.copy()
        for _ in range(12):
            acc = np.zeros_like(H)
            cnt = np.zeros_like(H)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    acc += np.roll(np.roll(np.where(filled, H, 0), dy, 0), dx, 1)
                    cnt += np.roll(np.roll(filled, dy, 0), dx, 1)
            grow = (~filled) & (cnt > 0)
            H[grow] = acc[grow] / cnt[grow]
            filled |= grow
        return H


def save_height(H, path):
    """8-bit grey, 0.5 = no height, lossless WebP (Blender's writer is lossless at quality 100)."""
    size = H.shape[0]
    v = np.clip(0.5 + H / (2 * H_SCALE), 0, 1)
    v = np.round(v * 255) / 255
    img = bpy.data.images.new('outfit-height', size, size, alpha=False, float_buffer=False, is_data=True)
    px = np.ones((size, size, 4))
    px[..., 0] = v
    px[..., 1] = v
    px[..., 2] = v
    img.pixels.foreach_set(px.astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'WEBP'
    s = bpy.context.scene.render.image_settings
    keep = (s.file_format, s.color_mode, s.quality)
    s.file_format = 'WEBP'
    s.color_mode = 'RGB'
    s.quality = 100
    img.save_render(path)
    s.file_format, s.color_mode, s.quality = keep
    back = bpy.data.images.load(path)
    got = np.array(back.pixels[:]).reshape(size, size, 4)[..., 0]
    err = np.abs(got - v).max() * 255
    if err > 0.51:
        raise RuntimeError('height map did not survive WebP: max error %.2f levels' % err)
    print('GARMENT height map %s (%d px), round trip error %.2f levels' % (path, size, err))


# ---------------------------------------------------------------- face

def build_face(ref, skin_path, out_path, margin=8):
    """The face (the reference's uncovered body triangles) as its own mesh, its UVs on a crop
    of the skin texture, and that crop saved as WebP."""
    b = ref.data['body']
    P = np.asarray(b['positions'], float).reshape(-1, 3)
    UV = np.asarray(b['uv'], float).reshape(-1, 2)  # glTF convention: v runs down the image
    tri = np.asarray(ref.data['face'], int).reshape(-1, 3)
    used, inv = np.unique(tri.ravel(), return_inverse=True)
    obj = g.mesh_object('face', [Vector(p) for p in P[used]], [tuple(f) for f in inv.reshape(-1, 3)])
    g.set_slots(obj, ['skin'])
    obj.data.shade_smooth()

    src = bpy.data.images.load(skin_path)
    W, H = src.size
    uv = UV[used]
    x0 = max(0, int(np.floor(uv[:, 0].min() * W)) - margin)
    x1 = min(W, int(np.ceil(uv[:, 0].max() * W)) + margin)
    y0 = max(0, int(np.floor(uv[:, 1].min() * H)) - margin)
    y1 = min(H, int(np.ceil(uv[:, 1].max() * H)) + margin)
    rows = np.array(src.pixels[:], np.float32).reshape(H, W, 4)[::-1]  # Blender stores rows bottom up
    crop = np.ascontiguousarray(rows[y0:y1, x0:x1][::-1])
    cw, ch = x1 - x0, y1 - y0
    img = bpy.data.images.new('face', cw, ch, alpha=False, float_buffer=False, is_data=True)
    img.pixels.foreach_set(crop.ravel())
    s = bpy.context.scene.render.image_settings
    keep = (s.file_format, s.color_mode, s.quality)
    s.file_format = 'WEBP'
    s.color_mode = 'RGB'
    s.quality = 90
    img.save_render(out_path)
    s.file_format, s.color_mode, s.quality = keep
    back = bpy.data.images.load(out_path)
    got = np.array(back.pixels[:]).reshape(ch, cw, 4)[..., :3]
    err = np.abs(got - crop[..., :3]).mean() * 255
    if err > 3:
        raise RuntimeError('face texture changed colour on save: mean error %.1f levels' % err)

    # UVs on the crop, v up as Blender keeps them (the glTF export flips v, build-gear-model.ts flips it back).
    u = (uv[:, 0] * W - x0) / cw
    v = 1 - (uv[:, 1] * H - y0) / ch
    me = obj.data
    lv = np.zeros(len(me.loops), int)
    me.loops.foreach_get('vertex_index', lv)
    me.uv_layers['uv'].data.foreach_set('uv', np.stack([u[lv], v[lv]], 1).ravel())
    print('GARMENT face %d triangles, texture %dx%d px (from %dx%d), mean save error %.2f levels' % (len(tri), cw, ch, W, H, err))
    return obj

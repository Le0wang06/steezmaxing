# Gloves, fitted to the base body's hands (bind space, game axes).
#
# Each glove is built in its hand's frame (x along the fingers, y out of the
# back of the hand, z across towards the little finger): a lofted gauntlet
# and palm (double-walled at the open cuff so it reads as a cuff over the
# sleeve), five separate fingers as tapered tubes whose radii and lengths are
# measured on the body's own fingers, a thenar pad, a padded knuckle panel,
# a cinch strap with a pull tab and a wrist strap. Fingers stay separate
# tubes, so they read as fingers rather than a mitten blob, and the game
# skins them to the finger bones (tools/character/build-gear-model.ts).

import math

from mathutils import Vector

import gearlib as g

FINGERS = ('index', 'middle', 'ring', 'pinky')
GLOVE = 0.0035  # glove thickness over the skin
# Insulated fingers are fat: at least this radius, pressed together at the base (2.5 cm apart). Fat fingers
# also read shorter, which keeps the gloved hand from looking like a mannequin's long thin one.
MIN_RADIUS = {'index': 0.0136, 'middle': 0.0140, 'ring': 0.0133, 'pinky': 0.0120, 'thumb': 0.0150}
MAX_RADIUS = 0.0156
# Glove finger length from the knuckle, against the hand's own.
SHORTEN = {'finger': 0.9, 'thumb': 0.95}


class HandFrame:
    def __init__(self, ref, s):
        self.s = s
        self.h = ref.joint('hand_' + s)
        m1 = ref.joint('middle_01_' + s)
        self.x = (m1 - self.h).normalized()
        across = ref.joint('pinky_01_' + s) - ref.joint('index_01_' + s)
        across -= self.x * across.dot(self.x)
        self.z = across.normalized()
        self.y = self.x.cross(self.z).normalized()
        if self.y.y < 0:
            self.y = -self.y
        self.knuckle = (m1 - self.h).dot(self.x)

    def at(self, lx, ly, lz):
        return self.h + self.x * lx + self.y * ly + self.z * lz

    def local(self, p):
        d = p - self.h
        return d.dot(self.x), d.dot(self.y), d.dot(self.z)


def measure_finger(ref, chain):
    """Radius per segment and the length past the last joint, from the body's own finger."""
    pts = [ref.joint(n) for n in chain]
    radii = []
    for a, b in zip(pts, pts[1:]):
        d = (b - a)
        L = d.length
        d.normalize()
        best = []
        for v in ref.body:
            t = (v - a).dot(d)
            if t < 0.1 * L or t > 0.9 * L:
                continue
            r = ((v - a) - d * t).length
            if r < 0.016:
                best.append(r)
        best.sort()
        r = best[int(len(best) * 0.9)] if best else 0.009
        radii.append(r)
    d = (pts[-1] - pts[-2]).normalized()
    reach = 0.0
    for v in ref.body:
        w = v - pts[-1]
        t = w.dot(d)
        if t > 0 and (w - d * t).length < radii[-1] + 0.004:
            reach = max(reach, t)
    return pts, radii, max(reach, 0.02)


def profile(lx, f):
    """Half width (z), half height (y), centre (ly, lz) and superellipse exponent of the gauntlet and palm at lx."""
    k = f.knuckle
    # Keys: open cuff over the sleeve, cuff, wrist (cinched), palm, knuckles.
    keys = [
        (-0.140, 0.068, 0.065, -0.007, 0.012, 2.0),
        (-0.085, 0.064, 0.061, -0.007, 0.010, 2.0),
        (-0.040, 0.049, 0.043, -0.006, 0.002, 2.1),
        (-0.010, 0.042, 0.033, -0.006, -0.004, 2.3),
        (0.030, 0.054, 0.038, -0.007, -0.002, 2.7),
        (k - 0.004, 0.059, 0.035, -0.006, -0.002, 3.0),
    ]
    if lx <= keys[0][0]:
        return keys[0][1:]
    for a, b in zip(keys, keys[1:]):
        if lx <= b[0]:
            t = g.smoothstep(a[0], b[0], lx)
            return tuple(g.lerp(a[i], b[i], t) for i in range(1, 6))
    return keys[-1][1:]


def section(f, lx, sides, grow=0.0, scale=1.0):
    w, h, cy, cz, p = profile(lx, f)
    pts = []
    for k in range(sides):
        u, v = g.superellipse(2 * math.pi * k / sides, p)
        pts.append(f.at(lx, cy + v * (h * scale + grow), cz + u * (w * scale + grow)))
    return pts


def build_glove(ref, s):
    f = HandFrame(ref, s)
    sides = 22
    parts = []

    # Gauntlet and palm: outer loft from the open cuff to the knuckles, rounded off.
    b = g.Builder()
    # Rings 11 mm apart: the gauntlet and palm curve gently along their length (finer rings cost a
    # third of the glove's triangles and showed nothing).
    xs = [-0.140 + i * 0.011 for i in range(int((f.knuckle + 0.140) / 0.011) + 1)]
    outer = [section(f, x, sides) for x in xs]
    for k in range(1, 4):
        a = (math.pi / 2) * k / 4
        outer.append(section(f, xs[-1] + 0.012 * math.sin(a), sides, 0.0, math.cos(a)))
    ids = [b.ring(r) for r in outer]
    for r0, r1 in zip(ids, ids[1:]):
        b.bridge(r0, r1)
    b.cap(ids[-1], f.at(xs[-1] + 0.012, -0.006, -0.003))
    # Inner wall of the cuff, a rolled lip joining it to the outside, closed deep inside.
    inner = [section(f, x, sides, -0.005) for x in xs if x < -0.05]
    lip = section(f, -0.143, sides, -0.0025)
    i_ids = [b.ring(r) for r in inner]
    lip_id = b.ring(lip)
    b.bridge(lip_id, ids[0])
    b.bridge(i_ids[0], lip_id)
    for r0, r1 in zip(i_ids, i_ids[1:]):
        b.bridge(r1, r0)
    b.cap(i_ids[-1], f.at(inner and -0.05 or -0.05, -0.007, 0.004), flip=True)
    palm = b.object('glove-palm-' + s)
    g.recalc_normals(palm)

    def palm_mat(c, n):
        lx, ly, lz = f.local(c)
        w, h, cy, cz, p = profile(lx, f)
        # Inside the cuff (the lining) is well inside the outer profile.
        if lx < -0.045 and math.hypot((ly - cy) / h, (lz - cz) / w) < 0.93:
            return 'glove_lining'
        if lx < -0.03:
            return 'glove_cuff'
        if n.dot(f.y) < -0.25:
            return 'glove_leather'
        return 'glove_shell'

    g.assign_by_region(palm, palm_mat)
    g.tag(palm, 0)
    parts.append(palm)

    # Fingers and thumb: tapered tubes from inside the palm to a rounded tip.
    chains = [[n + '_0' + str(i) + '_' + s for i in (1, 2, 3)] for n in FINGERS]
    chains.append(['thumb_0' + str(i) + '_' + s for i in (1, 2, 3)])
    for part, chain in enumerate(chains, start=1):
        pts, radii, reach = measure_finger(ref, chain)
        thumb = chain[0].startswith('thumb')
        floor = MIN_RADIUS[chain[0].split('_')[0]]
        rad = [max(floor, min(MAX_RADIUS, r + GLOVE + 0.0015)) for r in radii]
        d0 = (pts[1] - pts[0]).normalized()
        d1 = (pts[-1] - pts[-2]).normalized()
        r_tip = rad[-1] * 0.92
        tip = pts[-1] + d1 * max(0.006, reach + GLOVE - r_tip)
        base = pts[0] - d0 * (0.022 if thumb else 0.016)
        # Insulated glove fingers are shorter than the hand's own (the padding fills the tip): pull
        # the joints and the tip in towards the knuckle.
        short = SHORTEN['thumb' if thumb else 'finger']
        knuckle = pts[0]
        path = [base, knuckle] + [knuckle + (p - knuckle) * short for p in (pts[1], pts[2], tip)]
        # Flatter than round (a padded finger is wider than it is deep), swelling a little at the
        # middle joint and narrowing before the tip, so it reads as a finger rather than a tube.
        r_path = [rad[0] * (1.15 if thumb else 1.0), rad[0] * 1.08, rad[1] * 1.08, rad[1] * 0.97, r_tip]
        fb = g.Builder()
        g.capsule_chain(fb, path, r_path, sides=10, up_hint=f.y, flat=0.8, steps=3, start_cap=False)
        finger = fb.object('glove-finger-' + s)
        g.recalc_normals(finger)

        def finger_mat(c, n, tip=path[-1], d1=d1, thumb=thumb):
            if (c - tip).dot(d1) > -0.011:
                return 'glove_leather'
            if n.dot(f.y) < (0.2 if thumb else -0.15):
                return 'glove_leather'
            return 'glove_shell'

        g.assign_by_region(finger, finger_mat)
        g.tag(finger, part)
        parts.append(finger)

    # Thenar pad between the wrist and the thumb.
    t1 = ref.joint('thumb_01_' + s)
    ax = (t1 - f.h).normalized()
    side = ax.cross(f.y).normalized()
    up = side.cross(ax).normalized()
    tb = g.Builder()
    g.ellipsoid(tb, f.h.lerp(t1, 0.55) - f.y * 0.004, (0.030, 0.017, 0.021), (ax, up, side), 16, 8)
    thenar = tb.object('glove-thenar-' + s)
    g.assign_by_region(thenar, lambda c, n: 'glove_leather' if n.dot(f.y) < 0.3 else 'glove_shell')
    g.tag(thenar, 6)
    parts.append(thenar)

    # Padded knuckle panel on the back of the hand, standing proud of the shell (it used to sit
    # just under the surface and poke through in patches).
    pb = g.Builder()
    lx = f.knuckle - 0.028
    w, h, cy, cz, p = profile(lx, f)
    g.ellipsoid(pb, f.at(lx, cy + h - 0.0035, cz), (0.030, 0.007, w * 0.8), (f.x, f.y, f.z), 18, 8)
    pad = pb.object('glove-pad-' + s)
    g.set_slots(pad, ['glove_pad'])
    g.tag(pad, 7)
    parts.append(pad)

    # Cinch strap round the cuff with a pull tab, and a wrist strap with a tab.
    for x0, x1, grow, tab_at, tab_len in ((-0.122, -0.104, 0.0028, -0.113, 0.03), (-0.026, -0.010, 0.0024, -0.018, 0.022)):
        sb = g.Builder()
        rings = [section(f, x0, sides, grow - 0.0015), section(f, x0, sides, grow), section(f, x1, sides, grow), section(f, x1, sides, grow - 0.0015)]
        sb.loft(rings)
        band = sb.object('glove-strap-' + s)
        g.recalc_normals(band)
        g.set_slots(band, ['glove_strap'])
        g.tag(band, 8)
        parts.append(band)
        w, h, cy, cz, p = profile(tab_at, f)
        kb = g.Builder()
        kb.box(f.at(tab_at - tab_len * 0.3, cy + h + grow + 0.002, cz + w * 0.45), (tab_len / 2, 0.0022, 0.009), (f.x, f.y, f.z))
        tab = kb.object('glove-tab-' + s)
        g.set_slots(tab, ['glove_tab'])
        g.tag(tab, 8)
        parts.append(tab)

    glove = g.join(parts, 'glove_' + s)
    g.shade(glove, 60)
    return glove

# Boots and snowboard bindings, fitted around the boot soles the game already
# uses (bind space, game axes; the sole centre comes from the reference).
#
# Boots are lofted from horizontal slices, each a superellipse whose front,
# back, width and centre follow keyed profiles: a rounded toe box, the instep
# rising to the shaft, the shaft set over the inside of the foot as a leg is.
# The snowboard boot gets a two-tone outsole, a rubber toe cap and heel
# counter, a raised tongue with criss-cross laces and eyelets, and a BOA dial
# for the upper zone. The ski boot is a glossy two-piece shell (lower shell
# and cuff on a hinge rivet) with DIN toe and heel lugs and two buckles
# (lever, bail and catch ladder) over the instep.
#
# Bindings are built round the boot they hold, then moved into the board's
# frame by board_gear.py: baseplate, heel hoop, highback, a padded ankle strap and
# a toe strap, each strap with a ratchet on the outside of the foot.

import math

from mathutils import Vector

import gearlib as g

BOARD_BOOT = {
    'front': [(0.0, 0.150), (0.018, 0.155), (0.04, 0.151), (0.06, 0.136), (0.078, 0.104), (0.10, 0.066), (0.125, 0.030), (0.155, 0.008), (0.20, 0.006), (0.27, 0.010)],
    'back': [(0.0, -0.141), (0.012, -0.149), (0.035, -0.152), (0.09, -0.150), (0.15, -0.143), (0.27, -0.133)],
    'medial': [(0.0, 0.0), (0.06, 0.0), (0.14, 0.026), (0.27, 0.030)],
    'heel_w': 0.044,
    'ball_w': 0.059,
    'shaft_w': 0.042,
    'p_foot': 2.4,
    'p_shaft': 2.1,
    'sole': 0.022,
    'top': 0.27,
}

SKI_BOOT = {
    'front': [(0.0, 0.158), (0.02, 0.164), (0.05, 0.160), (0.072, 0.140), (0.092, 0.106), (0.12, 0.060), (0.15, 0.030), (0.20, 0.022), (0.37, 0.036)],
    'back': [(0.0, -0.146), (0.02, -0.154), (0.06, -0.157), (0.20, -0.153), (0.37, -0.158)],
    'medial': [(0.0, 0.0), (0.07, 0.0), (0.15, 0.026), (0.37, 0.030)],
    'heel_w': 0.046,
    'ball_w': 0.057,
    'shaft_w': 0.047,
    'p_foot': 2.9,
    'p_shaft': 2.4,
    'sole': 0.028,
    'top': 0.37,
}


class BootShape:
    def __init__(self, sole, sx, spec):
        self.S = sole
        self.sx = sx
        self.k = spec

    def front(self, yr):
        return self.S.z + g.keyed(self.k['front'], yr)

    def back(self, yr):
        return self.S.z + g.keyed(self.k['back'], yr)

    def xmid(self, yr):
        return self.S.x - self.sx * g.keyed(self.k['medial'], yr)

    def half_width(self, yr, z):
        zb = self.back(0.02)
        zf = self.front(0.02)
        zr = (z - zb) / (zf - zb)
        foot = self.k['heel_w'] + (self.k['ball_w'] - self.k['heel_w']) * g.smoothstep(0.18, 0.68, zr) - 0.006 * g.smoothstep(0.78, 1.0, zr)
        return g.lerp(foot, self.k['shaft_w'], g.smoothstep(0.07, 0.15, yr))

    def slice(self, yr, n, grow=0.0):
        zf = self.front(yr) + grow
        zb = self.back(yr) - grow
        zc = (zf + zb) / 2
        hl = (zf - zb) / 2
        p = g.lerp(self.k['p_foot'], self.k['p_shaft'], g.smoothstep(0.07, 0.15, yr))
        xm = self.xmid(yr)
        pts = []
        for i in range(n):
            u, v = g.superellipse(2 * math.pi * i / n, p)
            z = zc + hl * u
            pts.append(Vector((xm + self.sx * v * (self.half_width(yr, z) + grow), self.S.y + yr, z)))
        return pts

    def front_point(self, yr, x_off):
        """A point on the front of the upper at height yr, x_off from the centre line (lateral +)."""
        ring = self.slice(yr, 96)
        xm = self.xmid(yr)
        best = None
        for p in ring:
            if p.z < (self.front(yr) + self.back(yr)) / 2:
                continue
            d = abs((p.x - xm) * self.sx - x_off)
            if best is None or d < best[0]:
                best = (d, p)
        return best[1]


def loft_upper(shape, n=40, inner_cap=True):
    k = shape.k
    b = g.Builder()
    ys = []
    yr = k['sole'] - 0.004
    while yr < k['top']:
        ys.append(yr)
        yr += 0.006 if yr < 0.16 else 0.015
    ys.append(k['top'])
    rings = [shape.slice(y, n) for y in ys]
    # Padded collar: roll the top over and back down inside.
    top = k['top']
    rings.append(shape.slice(top + 0.006, n, 0.003))
    rings.append(shape.slice(top + 0.008, n, -0.004))
    rings.append(shape.slice(top - 0.004, n, -0.009))
    ids = [b.ring(r) for r in rings]
    for r0, r1 in zip(ids, ids[1:]):
        b.bridge(r0, r1)
    b.cap(ids[0], 'flat' and None, flip=True)
    if inner_cap:
        c = sum(rings[-1], Vector()) / n
        b.cap(ids[-1], c)
    return b


def loft_sole(shape, n=40, stripe=True):
    """Outsole and midsole: the lowest slice grown outwards, flat underneath."""
    k = shape.k
    S = shape.S
    base = shape.slice(k['sole'], n)
    xm = shape.xmid(0)
    zc = (shape.front(0.02) + shape.back(0.02)) / 2

    def grow(pts, d, y):
        out = []
        for p in pts:
            v = Vector((p.x - xm, 0, (p.z - zc) * 0.35))
            v.normalize()
            q = p + v * d
            out.append(Vector((q.x, S.y + y, q.z)))
        return out

    b = g.Builder()
    rings = [grow(base, 0.000, 0.0), grow(base, 0.005, 0.002), grow(base, 0.006, 0.010), grow(base, 0.0045, 0.012), grow(base, 0.006, 0.014), grow(base, 0.006, k['sole'] - 0.002), grow(base, 0.001, k['sole'] + 0.002)]
    ids = [b.ring(r) for r in rings]
    for r0, r1 in zip(ids, ids[1:]):
        b.bridge(r0, r1)
    b.cap(ids[0], None, flip=True)
    b.cap(ids[-1], None)
    return b


def lace_point(shape, yr, x_off, lift):
    p = shape.front_point(yr, x_off)
    zc = (shape.front(yr) + shape.back(yr)) / 2
    out = Vector((0, 0.35, 1)).normalized() if p.z > zc else Vector((0, 0, -1))
    return p + out * lift


def build_boot(ref, side):
    sx = 1 if side == 'lead' else -1
    S = ref.sole('snowboard', side)
    shape = BootShape(S, sx, BOARD_BOOT)
    name_s = 'l' if sx > 0 else 'r'
    upper = loft_upper(shape).object('boot-upper')
    g.recalc_normals(upper)
    zb0 = shape.back(0.03)
    zf0 = shape.front(0.03)

    def upper_mat(c, n):
        yr = c.y - S.y
        zr = (c.z - zb0) / (zf0 - zb0)
        if yr > BOARD_BOOT['top'] + 0.002:
            return 'boot_collar'
        if zr > 0.80 and yr < 0.058:
            return 'boot_rubber'
        if zr < 0.16 and yr < 0.080:
            return 'boot_rubber'
        if 0.088 < yr < 0.150 and zr < 0.55:
            return 'boot_panel'
        return 'boot_upper'

    g.assign_by_region(upper, upper_mat)
    sole = loft_sole(shape).object('boot-sole')
    g.recalc_normals(sole)
    g.assign_by_region(sole, lambda c, n: 'boot_outsole' if c.y - S.y < 0.011 else 'boot_midsole')
    parts = [upper, sole]

    # Tongue: a raised padded strip up the instep, under the laces.
    tb = g.Builder()
    rings = []
    for k in range(14):
        yr = g.lerp(0.072, 0.25, k / 13)
        row = []
        for x_off, lift in ((-0.030, 0.0), (-0.026, 0.004), (0.026, 0.004), (0.030, 0.0)):
            row.append(lace_point(shape, yr, x_off, lift))
        rings.append(row)
    tb.loft(rings, closed=False)
    tongue = tb.object('boot-tongue')
    g.set_slots(tongue, ['boot_tongue'])
    parts.append(tongue)

    # Laces: five criss-crosses with eyelets, sitting on the tongue.
    lb = g.Builder()
    levels = [0.080, 0.097, 0.114, 0.131, 0.148, 0.165]
    for i in range(len(levels) - 1):
        for a, c in ((-1, 1), (1, -1)):
            p0 = lace_point(shape, levels[i], a * 0.024, 0.006)
            p1 = lace_point(shape, levels[i + 1], c * 0.024, 0.006)
            mid = p0.lerp(p1, 0.5) + (lace_point(shape, (levels[i] + levels[i + 1]) / 2, 0, 0.008) - p0.lerp(p1, 0.5)) * (0.6 if a < 0 else 0.35)
            g.capsule_chain(lb, [p0, mid, p1], [0.0024, 0.0024, 0.0024], sides=6, steps=3)
    laces = lb.object('boot-laces')
    g.recalc_normals(laces)
    g.set_slots(laces, ['boot_lace'])
    parts.append(laces)
    eb = g.Builder()
    for y in levels:
        for a in (-1, 1):
            p = lace_point(shape, y, a * 0.027, 0.004)
            eb.box(p, (0.0045, 0.004, 0.003))
    eyelets = eb.object('boot-eyelets')
    g.set_slots(eyelets, ['boot_metal'])
    parts.append(eyelets)

    # BOA dial for the upper zone, on the outside of the shaft.
    yr = 0.135
    zc = (shape.front(yr) + shape.back(yr)) / 2 - 0.02
    ring = shape.slice(yr, 96)
    side_pt = max(ring, key=lambda p: (p.x - shape.xmid(yr)) * sx - abs(p.z - zc) * 2)
    out = Vector((sx, 0, 0))
    db = g.Builder()
    rings = []
    for k, (r, d) in enumerate(((0.0185, -0.004), (0.0185, 0.008), (0.0165, 0.012), (0.012, 0.0135))):
        row = []
        for i in range(32):
            a = 2 * math.pi * i / 32
            rr = r * (1.0 if (i % 2 == 0 or k > 1) else 0.94)
            row.append(side_pt + out * d + Vector((0, math.sin(a) * rr, math.cos(a) * rr)))
        rings.append(row)
    ids = db.loft(rings, cap_start='flat', cap_end=side_pt + out * 0.0135)
    dial = db.object('boot-boa')
    g.recalc_normals(dial)
    g.assign_by_region(dial, lambda c, n: 'boot_boa' if (c - side_pt).dot(out) > 0.009 else 'boot_boa_ring')
    parts.append(dial)

    boot = g.join(parts, 'boot_' + name_s)
    g.shade(boot, 55)
    return boot, shape


def build_ski_boot(ref, side):
    sx = 1 if side == 'lead' else -1
    S = ref.sole('ski', side)
    shape = BootShape(S, sx, SKI_BOOT)
    name_s = 'l' if sx > 0 else 'r'
    upper = loft_upper(shape).object('skiboot-shell')
    g.recalc_normals(upper)
    zb0 = shape.back(0.04)
    zf0 = shape.front(0.04)

    def shell_mat(c, n):
        yr = c.y - S.y
        if yr > SKI_BOOT['top'] + 0.002:
            return 'skiboot_liner'
        # The cuff wraps the back and sides above the hinge; the lower shell runs up the front.
        zr = (c.z - zb0) / (zf0 - zb0)
        if yr > 0.205 or (yr > 0.118 and zr < 0.5):
            return 'skiboot_cuff'
        return 'skiboot_shell'

    g.assign_by_region(upper, shell_mat)
    sole = loft_sole(shape).object('skiboot-sole')
    g.recalc_normals(sole)
    g.set_slots(sole, ['skiboot_sole'])
    parts = [upper, sole]

    # DIN lugs: the toe and heel welts the binding clamps.
    lb = g.Builder()
    zt = shape.front(0.02)
    zh = shape.back(0.02)
    xm = shape.xmid(0.0)
    lb.box((xm, S.y + 0.0095, zt + 0.006), (0.031, 0.0095, 0.014))
    lb.box((xm, S.y + 0.0095, zh - 0.006), (0.033, 0.0095, 0.014))
    lugs = lb.object('skiboot-lugs')
    g.set_slots(lugs, ['skiboot_sole'])
    parts.append(lugs)

    # Hinge rivets on both sides of the ankle.
    for s in (1, -1):
        yr = 0.118
        zc = (shape.front(yr) + shape.back(yr)) / 2 - 0.01
        hw = shape.half_width(yr, zc)
        p = Vector((shape.xmid(yr) + s * sx * (hw + 0.001), S.y + yr, zc))
        rb = g.Builder()
        rings = []
        for d, r in ((-0.003, 0.009), (0.003, 0.009), (0.0045, 0.006)):
            rings.append([p + Vector((s * sx * d, math.sin(2 * math.pi * i / 16) * r, math.cos(2 * math.pi * i / 16) * r)) for i in range(16)])
        rb.loft(rings, cap_start='flat', cap_end=p + Vector((s * sx * 0.0045, 0, 0)))
        rivet = rb.object('skiboot-rivet')
        g.recalc_normals(rivet)
        g.set_slots(rivet, ['skiboot_metal'])
        parts.append(rivet)

    # Buckles over the instep: catch ladder on the inside, bail across the top, lever on the outside.
    for yr, x_ang in ((0.072, 0.0), (0.100, 0.0), (0.175, 0.0), (0.235, 0.0)):
        ring = shape.slice(yr, 96, 0.003)
        xm = shape.xmid(yr)
        zc = (shape.front(yr) + shape.back(yr)) / 2
        front = [p for p in ring if p.z > zc - 0.005]
        lat = max(front, key=lambda p: (p.x - xm) * sx - abs(p.z - zc - 0.02) * 1.5)
        med = max(front, key=lambda p: -(p.x - xm) * sx - abs(p.z - zc - 0.02) * 1.5)
        # Bail: a thin wire strip over the front between the two.
        arc = sorted(front, key=lambda p: (p.x - xm) * sx)
        arc = [p for p in arc if (p.x - lat.x) * sx <= 0.001 and (p.x - med.x) * sx >= -0.001 and p.z >= min(lat.z, med.z) - 0.002]
        if len(arc) >= 3:
            bb = g.Builder()
            path = g.resample(arc, 14)
            g.capsule_chain(bb, path, [0.0017] * len(path), sides=6, steps=1)
            bail = bb.object('skiboot-bail')
            g.recalc_normals(bail)
            g.set_slots(bail, ['skiboot_metal'])
            parts.append(bail)
        # Lever on the outside, a catch ladder on the inside.
        out = Vector((sx, 0, 0))
        kb = g.Builder()
        kb.box(lat + out * 0.005 + Vector((0, 0, -0.012)), (0.005, 0.007, 0.021))
        kb.box(med - out * 0.003, (0.003, 0.006, 0.014))
        lever = kb.object('skiboot-buckle')
        g.assign_by_region(lever, lambda c, n, xm=xm: 'skiboot_buckle' if (c.x - xm) * sx > 0 else 'skiboot_metal')
        parts.append(lever)

    # Power strap round the top of the cuff.
    pb = g.Builder()
    ys = (SKI_BOOT['top'] - 0.045, SKI_BOOT['top'] - 0.008)
    pb.loft([shape.slice(ys[0], 40, 0.001), shape.slice(ys[0], 40, 0.004), shape.slice(ys[1], 40, 0.004), shape.slice(ys[1], 40, 0.001)])
    strap = pb.object('skiboot-strap')
    g.recalc_normals(strap)
    g.set_slots(strap, ['skiboot_strap'])
    parts.append(strap)

    boot = g.join(parts, 'skiboot_' + name_s)
    g.shade(boot, 50)
    return boot, shape


# ---------------------------------------------------------------- snowboard bindings

def band_on(obj, co, no, keep, width, thick, lift, name, mat, n=40):
    """A strap or hoop following where a plane cuts `obj`: the cut is offset out by `lift`, kept where keep(p)."""
    loop = g.cut_loop(obj, co, no)
    pts = [p for p in loop if keep(p)]
    if len(pts) < 4:
        raise RuntimeError('band ' + name + ' found no surface to follow')
    # Order along the cut (the loop is ordered; keeping a contiguous run).
    path = g.resample(pts, n)
    centre = sum(loop, Vector()) / len(loop)
    nrm = Vector(no).normalized()
    b = g.Builder()
    rings = []
    for p in path:
        out = p - centre
        out -= nrm * out.dot(nrm)
        out.normalize()
        q = p + out * lift
        ring = []
        for k in range(12):
            u, v = g.superellipse(2 * math.pi * k / 12, 3.0)
            ring.append(q + nrm * (u * width / 2) + out * ((v + 1) / 2 * thick))
        rings.append(ring)
    b.loft(rings, cap_start='flat', cap_end='flat')
    obj2 = b.object(name)
    g.recalc_normals(obj2)
    g.set_slots(obj2, [mat])
    return obj2, path, centre


def build_binding(ref, side, boot, shape, pants):
    """One binding round its boot, in bind space (board_gear.place_binding moves it onto the
    board), and its highback, which stays in bind space: the game skins it to the leg like the
    boot, so it leans forward with the shin instead of standing up off the calf. `pants` are the
    pants' vertex positions, checked to cover the highback."""
    S = shape.S
    sx = shape.sx
    parts = []
    # Baseplate: the sole outline grown 7 mm, 12 mm thick under the sole, with a raised rim.
    base = shape.slice(BOARD_BOOT['sole'], 40)
    xm = shape.xmid(0)
    zc = (shape.front(0.02) + shape.back(0.02)) / 2

    def grown(d, y):
        out = []
        for p in base:
            v = Vector((p.x - xm, 0, (p.z - zc) * 0.3)).normalized()
            q = p + v * d
            out.append(Vector((q.x, S.y + y, q.z)))
        return out

    bb = g.Builder()
    ids = [bb.ring(r) for r in (grown(0.004, -0.012), grown(0.009, -0.010), grown(0.009, -0.002), grown(0.007, 0.0005), grown(0.001, 0.0005))]
    for r0, r1 in zip(ids, ids[1:]):
        bb.bridge(r0, r1)
    bb.cap(ids[0], None, flip=True)
    bb.cap(ids[-1], None)
    plate = bb.object('binding-base')
    g.recalc_normals(plate)
    zf = shape.front(0.02)
    g.assign_by_region(plate, lambda c, n: 'binding_pedal' if c.z > zf - 0.07 else 'binding_base')
    parts.append(plate)

    # Heel hoop: a band round the heel rising from the baseplate to the ankle.
    hb = g.Builder()
    rows = []
    for k in range(6):
        yr = g.lerp(0.004, 0.075, k / 5)
        ring = shape.slice(max(yr, BOARD_BOOT['sole']), 96, 0.007)
        zmid = (shape.front(yr) + shape.back(yr)) / 2
        cut = zmid - 0.035 + 0.01 * k
        back_half = [p for p in ring if p.z < cut]
        back_half.sort(key=lambda p: math.atan2((p.x - shape.xmid(yr)) * sx, -(p.z - zmid)))
        rows.append(g.resample(back_half, 28))
    outer = rows
    inner = [[p + (Vector((shape.xmid(0.05), p.y, (shape.front(0.05) + shape.back(0.05)) / 2)) - p).normalized() * 0.0 for p in r] for r in rows]
    thick = 0.007
    o_ids = [hb.ring([p + (p - Vector((shape.xmid(0.05), p.y, zc))).normalized() * thick for p in r]) for r in outer]
    i_ids = [hb.ring(r) for r in inner]
    for r0, r1 in zip(o_ids, o_ids[1:]):
        hb.bridge(r0, r1, closed=False)
    for r0, r1 in zip(i_ids, i_ids[1:]):
        hb.bridge(r1, r0, closed=False)
    for edge in (0, -1):
        a = o_ids[edge]
        c = i_ids[edge]
        for i in range(len(a) - 1):
            hb.f.append((a[i], c[i], c[i + 1], a[i + 1]))
    for col in (0, -1):
        side_o = [r[col] for r in o_ids]
        side_i = [r[col] for r in i_ids]
        for i in range(len(side_o) - 1):
            hb.f.append((side_o[i], side_o[i + 1], side_i[i + 1], side_i[i]))
    hoop = hb.object('binding-hoop')
    g.recalc_normals(hoop)
    g.set_slots(hoop, ['binding_frame'])
    parts.append(hoop)

    # Highback: a curved plate hugging the back of the boot, inside the pants, which drape
    # over it as they do on the hill (only its foot shows under the hem). Skinned like the
    # boot, it leans with the shin, so no gap opens behind the calf in a deep crouch.
    hrows = []
    for k in range(9):
        yr = g.lerp(0.06, 0.29, k / 8)
        yc = min(yr, BOARD_BOOT['top'])
        ring = shape.slice(yc, 120, 0.004)
        zmid = (shape.front(yc) + shape.back(yc)) / 2
        xm2 = shape.xmid(yc)
        ang = lambda p: math.atan2((p.x - xm2) * sx, -(p.z - zmid))
        # The back of the leg only: +-62 degrees either side of straight back.
        back_half = [p.copy() for p in ring if abs(ang(p)) < math.radians(62)]
        back_half.sort(key=ang)
        for p in back_half:
            p.y = S.y + yr
        hrows.append(g.resample(back_half, 22))
    # The pants must cover it: their back stays behind the highback's outer face at every row.
    clearances = []
    for row in hrows:
        y = row[0].y
        band = [p for p in pants if abs(p.y - y) < 0.012 and -0.09 < (p.x - S.x) * sx < 0.06]
        if band:
            clearances.append(min(p.z for p in row) - 0.006 - min(p.z for p in band))
    if clearances and min(clearances) < 0.004:
        raise RuntimeError('highback %s pokes through the pants: clearances %s' % (side, clearances))
    hb2 = g.Builder()
    o_ids = [hb2.ring([p + Vector((0, 0, -0.006)) for p in r]) for r in hrows]
    i_ids = [hb2.ring(r) for r in hrows]
    for r0, r1 in zip(o_ids, o_ids[1:]):
        hb2.bridge(r0, r1, closed=False)
    for r0, r1 in zip(i_ids, i_ids[1:]):
        hb2.bridge(r1, r0, closed=False)
    for edge in (0, -1):
        a = o_ids[edge]
        c = i_ids[edge]
        for i in range(len(a) - 1):
            hb2.f.append((a[i], c[i], c[i + 1], a[i + 1]))
    for col in (0, -1):
        side_o = [r[col] for r in o_ids]
        side_i = [r[col] for r in i_ids]
        for i in range(len(side_o) - 1):
            hb2.f.append((side_o[i], side_o[i + 1], side_i[i + 1], side_i[i]))
    highback = hb2.object('highback')
    g.recalc_normals(highback)
    g.assign_by_region(highback, lambda c, n: 'binding_highback_pad' if n.z > 0.5 else 'binding_highback')
    g.shade(highback, 45)
    print('GEAR highback %s under the pants, clearance %s' % (side, ' '.join('%.3f' % v for v in clearances)))

    # Ankle strap over the instep, toe strap over the toe box.
    for co, no, keep, width, thick, lift, mat, ratchet_at in (
        (Vector((S.x, S.y + 0.115, S.z + 0.035)), Vector((0, 0.55, -1.0)), lambda p: p.y > S.y + 0.055, 0.052, 0.013, 0.002, 'binding_strap', 0.6),
        (Vector((S.x, S.y + 0.045, S.z + 0.128)), Vector((0, -0.25, 1.0)), lambda p: p.y > S.y + 0.03, 0.030, 0.009, 0.001, 'binding_toestrap', 0.55),
    ):
        strap, path, centre = band_on(boot, co, no, keep, width, thick, lift, 'binding-strap', mat)
        parts.append(strap)
        # Ratchet on the outside of the foot.
        p = max(path, key=lambda q: (q.x - S.x) * sx * 0.6 + q.y * 0.4 * ratchet_at)
        out = (p - centre)
        out.y *= 0.3
        out.normalize()
        kb = g.Builder()
        along = Vector(no).normalized()
        up = out.cross(along).normalized()
        kb.box(p + out * (thick + 0.006), (0.011, 0.006, 0.018), (along, out, up))
        ratchet = kb.object('binding-ratchet')
        g.set_slots(ratchet, ['binding_ratchet'])
        parts.append(ratchet)
    binding = g.join(parts, 'binding')
    g.shade(binding, 45)
    return binding, highback

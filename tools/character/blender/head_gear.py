# Helmet and goggles, fitted to the base body's head (bind space, game axes).
#
# Helmet: a hard shell 22 mm thick (outer shell plus foam liner), its rim low
# at the back and over the ears and high over the brow, a raised ridge from the
# brow over the crown, a short brim that tapers into the shell at the temples
# and clears the goggle frame (a flat, full-width peak read as a ledge), ten
# vent slots running front to back with a dark grille floor, soft ear pads and
# a goggle clip at the back.
# Goggles: a wraparound frame (superellipse outline with a nose cut-out) with
# a foam face, a separate toric lens set into it, and a strap round the back of
# the helmet with a slider on each side.

import math

from mathutils import Vector

import gearlib as g

# Head measured on the slimmed base body: crown 1.81 m, temples +-0.074 m at
# 1.74 m, ears +-0.09 m at 1.66-1.70 m, back of the head z -0.10 m, brow z 0.09 m.
HELMET_CENTRE = Vector((0.0, 1.700, -0.005))
HELMET_R = (0.113, 0.146, 0.131, 0.136)  # x, up, front, back
SHELL = 0.022
EDGE_FRONT = 1.747
EDGE_BACK = 1.605
GOGGLE_CENTRE_Z = -0.02
GOGGLE_Y = 1.705


def helmet_edge(a):
    """Height of the shell's rim at azimuth a (0 = front, +-pi = back)."""
    w = (0.5 + 0.5 * math.cos(a)) ** 1.6
    ear = 0.014 * math.exp(-((abs(a) - math.radians(100)) / math.radians(28)) ** 2)
    return EDGE_BACK + (EDGE_FRONT - EDGE_BACK) * w - ear


RIDGE = 0.006  # height of the ridge from brow to crown


def helmet_point(a, phi, inset=0.0):
    """Point on the shell (azimuth a, elevation phi), `inset` metres inwards. The outer surface
    carries the ridge down the middle, from the brow over the crown to the back."""
    rx, ry, rf, rb = HELMET_R
    rz = rf if math.cos(a) >= 0 else rb
    c = HELMET_CENTRE
    p = Vector((
        (rx - inset) * math.cos(phi) * math.sin(a),
        c.y + (ry - inset) * math.sin(phi),
        c.z + (rz - inset) * math.cos(phi) * math.cos(a),
    ))
    if inset < 1e-9:
        bump = RIDGE * math.exp(-(p.x / 0.011) ** 2) * g.smoothstep(1.735, 1.775, p.y)
        p += (p - c).normalized() * bump
    return p


def phi_at(a, y, inset=0.0):
    s = (y - HELMET_CENTRE.y) / (HELMET_R[1] - inset)
    return math.asin(g.clamp(s, -0.99, 0.99))


def helmet_radius_xz(a, y, extra=0.0):
    """Outer shell point at azimuth a and height y, pushed out by `extra`."""
    phi = phi_at(a, y)
    p = helmet_point(a, phi)
    d = Vector((p.x, 0, p.z - HELMET_CENTRE.z))
    if d.length > 0:
        d.normalize()
    return p + d * extra


def build_helmet():
    seg = 64
    rows = 18
    b = g.Builder()
    outer = []
    inner = []
    for j in range(rows):
        t = j / rows
        o_row = []
        i_row = []
        for i in range(seg):
            a = -math.pi + 2 * math.pi * i / seg
            pe_o = phi_at(a, helmet_edge(a))
            pe_i = phi_at(a, helmet_edge(a) + 0.004, SHELL)
            phi_o = g.lerp(pe_o, math.pi / 2, t ** 0.85)
            phi_i = g.lerp(pe_i, math.pi / 2, t ** 0.85)
            o_row.append(helmet_point(a, phi_o))
            i_row.append(helmet_point(a, phi_i, SHELL))
        outer.append(o_row)
        inner.append(i_row)
    o_ids = [b.ring(r) for r in outer]
    i_ids = [b.ring(r) for r in inner]
    # Outer surface, edge to crown (faces out), and the crown cap.
    for r0, r1 in zip(o_ids, o_ids[1:]):
        b.bridge(r0, r1)
    b.cap(o_ids[-1], helmet_point(0, math.pi / 2))
    for r0, r1 in zip(i_ids, i_ids[1:]):
        b.bridge(r1, r0)
    b.cap(i_ids[-1], helmet_point(0, math.pi / 2, SHELL), flip=True)
    # Rolled rim: two rings between the outer edge and the inner edge.
    mid = []
    for i in range(seg):
        po = outer[0][i]
        pi = inner[0][i]
        down = Vector((0, -0.004, 0))
        mid.append([po.lerp(pi, 0.3) + down, po.lerp(pi, 0.7) + down])
    m0 = b.ring([m[0] for m in mid])
    m1 = b.ring([m[1] for m in mid])
    b.bridge(m0, o_ids[0])
    b.bridge(m1, m0)
    b.bridge(i_ids[0], m1)
    shell = b.object('helmet')
    shell_rim_y = {}

    # Vents: recessed slots with a grille floor, cut 8 mm into the shell.
    cut = g.Builder()
    vents = []
    for sgn in (-1, 1):
        vents += [
            (sgn * math.radians(24), 0.46, 0.046, 0.012),
            (sgn * math.radians(30), 0.76, 0.064, 0.012),
            (sgn * math.radians(52), 0.62, 0.05, 0.011),
            (sgn * math.radians(150), 0.5, 0.05, 0.011),
            (sgn * math.radians(165), 0.72, 0.05, 0.011),
        ]
    for a, t, length, width in vents:
        phi = g.lerp(phi_at(a, helmet_edge(a)), math.pi / 2, t)
        centre = helmet_point(a, phi)
        n = (helmet_point(a, phi) - helmet_point(a, phi, 0.01)).normalized()
        north = (helmet_point(a, phi + 0.02) - centre).normalized()
        east = north.cross(n).normalized()
        north = n.cross(east).normalized()
        outline = []
        for k in range(20):
            u, v = g.superellipse(2 * math.pi * k / 20, 5)
            outline.append(east * (u * width) + north * (v * length / 2))
        top = [centre + o + n * 0.012 for o in outline]
        bottom = [centre + o - n * 0.008 for o in outline]
        cut.loft([bottom, top], cap_start='flat', cap_end='flat')
    cutter = cut.object('vent-cutter')
    g.set_slots(cutter, ['helmet_vent'])
    g.recalc_normals(cutter)
    g.recalc_normals(shell)
    g.assign_by_region(shell, lambda c, n: helmet_material(c))
    g.boolean(shell, cutter)

    parts = [shell, build_brim()]
    # Ear pads: soft covers over the ears, tucked inside the shell, a sliver showing below the rim.
    for s in (1, -1):
        eb = g.Builder()
        g.ellipsoid(eb, (s * 0.088, 1.664, -0.012), (0.031, 0.012, 0.032), (Vector((0, 1, 0)), Vector((s, 0, 0)), Vector((0, 0, 1))), 20, 10)
        ear = eb.object('helmet-ear')
        g.set_slots(ear, ['helmet_pad'])
        parts.append(ear)
    # Goggle clip at the back, over the strap.
    cb = g.Builder()
    back = helmet_radius_xz(math.pi, GOGGLE_Y, 0.006)
    cb.box(back, (0.016, 0.026, 0.006))
    clip = cb.object('helmet-clip')
    g.set_slots(clip, ['helmet_clip'])
    parts.append(clip)
    helmet = g.join(parts, 'helmet')
    g.shade(helmet, 50)
    return helmet


def build_brim():
    """A short brim over the goggles: longest over the nose, tapering into the shell at the temples,
    sloping a little down, its underside clear of the goggle frame's top (GOGGLE_Y + FRAME_HH)."""
    b = g.Builder()
    rings = []
    span = math.radians(72)
    root_y = GOGGLE_Y + 0.067
    for k in range(29):
        a = -span + 2 * span * k / 28
        reach = 0.032 * math.cos(0.5 * math.pi * a / span) ** 0.8 + 0.001
        root = helmet_radius_xz(a, root_y, -0.004)
        out = Vector((root.x, 0, root.z - HELMET_CENTRE.z)).normalized()
        down = Vector((0, -1, 0))
        tip = root + out * (reach + 0.004) + down * (0.2 * reach)
        thick = 0.0025 + 0.004 * reach / 0.033
        # Section: root top, tip top, rounded tip, tip underside, root underside.
        rings.append([
            root,
            tip - out * 0.003,
            tip + down * (thick * 0.5),
            tip - out * 0.003 + down * thick,
            root + down * (thick + 0.006),
        ])
    b.loft(rings, cap_start='flat', cap_end='flat')
    brim = b.object('helmet-brim')
    g.recalc_normals(brim)
    g.set_slots(brim, ['helmet_shell'])
    return brim


def helmet_material(c):
    """Outer shell, the rubber rim band and the dark foam liner inside."""
    d = c - HELMET_CENTRE
    a = math.atan2(d.x, d.z)
    rx, ry, rf, rb = HELMET_R
    rz = rf if math.cos(a) >= 0 else rb
    # Normalised radius on the outer ellipsoid: 1 on the shell, less inside.
    r = math.sqrt((d.x / rx) ** 2 + (d.y / ry) ** 2 + (d.z / rz) ** 2)
    if r < 0.93:
        return 'helmet_liner'
    if c.y < helmet_edge(a) + 0.006:
        return 'helmet_rim'
    return 'helmet_shell'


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


def build_goggles():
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

    # Strap: from each side of the frame round the back of the helmet.
    sb = g.Builder()
    rings = []
    steps = 48
    a0 = math.atan2(cyl(FRAME_TH, GOGGLE_Y, FRONT_R).x, cyl(FRAME_TH, GOGGLE_Y, FRONT_R).z - HELMET_CENTRE.z)
    end_l = cyl(FRAME_TH - math.radians(3), GOGGLE_Y, FACE_R, 0.006)
    for k in range(steps + 1):
        a = g.lerp(a0 - math.radians(4), 2 * math.pi - a0 + math.radians(4), k / steps)
        p = helmet_radius_xz(a, GOGGLE_Y, 0.0035)
        out = Vector((p.x, 0, p.z - HELMET_CENTRE.z)).normalized()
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
        p = helmet_radius_xz(a, GOGGLE_Y, 0.006)
        out = Vector((p.x, 0, p.z - HELMET_CENTRE.z)).normalized()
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

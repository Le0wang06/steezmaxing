# The snowboard (board frame: x along the board, nose +x, y out of the
# topsheet, z towards the toe edge, base at y = 0), the skis with their
# bindings (bind space, rigid on the foot bones) and the poles (bind space,
# rigid on the hand bones).
#
# Outlines use the game's own numbers (the physics carves on the same
# sidecuts): board 156 cm, 25 cm waist, 7.6 m sidecut over a 118 cm edge,
# 5.5 cm rise; skis 170 cm, 130/85/115, 15 m sidecut, 5.5 / 2.8 cm tip and
# tail rise. The cross-section is modelled as a real one: base, a 2 mm steel
# edge, a sidewall and a topsheet rolled over a bevelled top edge.

import math

from mathutils import Matrix, Vector

import gearlib as g


# ---------------------------------------------------------------- snowboard

class BoardShape:
    def __init__(self, k):
        self.k = k

    def half_width(self, x):
        k = self.k
        R = k['sidecutRadius']
        e = k['effectiveEdgeHalf']
        ax = min(abs(x), e)
        sidecut = k['waistHalf'] + R - math.sqrt(R * R - ax * ax)
        if abs(x) <= e:
            return sidecut
        tip = k['length'] / 2 - e
        t = min(1.0, (abs(x) - e) / tip)
        return sidecut * max(0.0, 1 - t ** 2.6) ** (1 / 2.6)

    def base_y(self, x):
        k = self.k
        e = k['effectiveEdgeHalf']
        t = max(0.0, (abs(x) - e) / (k['length'] / 2 - e))
        return k['rise'] * t * t

    def thickness(self, x):
        k = self.k
        t = min(1.0, abs(x) / (k['length'] / 2))
        return k['thickCentre'] + (k['thickTip'] - k['thickCentre']) * t * t


def build_board(ref):
    k = ref.data['board']
    shape = BoardShape(k)
    L = k['length'] / 2
    segs = 140
    across = 4
    xs = [L * 0.9995 * math.sin((i / segs - 0.5) * math.pi) for i in range(segs + 1)]
    waist2 = 2 * shape.half_width(0.0)
    b = g.Builder()
    uvs = {}
    faces_mat = []

    def vert(p, uv):
        i = b.add(p)
        uvs[i] = uv
        return i

    edge_w = 0.002  # steel edge, bottom of the side
    top_bevel = 0.0025
    for face, yfun, inset in (('board_top', lambda x: shape.base_y(x) + shape.thickness(x), top_bevel), ('board_base', shape.base_y, edge_w)):
        rows = []
        for x in xs:
            w = max(1e-4, shape.half_width(x) - inset)
            row = []
            for j in range(across + 1):
                z = -w + 2 * w * j / across
                row.append(vert(Vector((x, yfun(x), z)), ((x + L) / (2 * L), z / waist2 + 0.5)))
            rows.append(row)
        for r0, r1 in zip(rows, rows[1:]):
            for j in range(across):
                if face == 'board_top':
                    b.f.append((r0[j], r0[j + 1], r1[j + 1], r1[j]))
                else:
                    b.f.append((r0[j], r1[j], r1[j + 1], r0[j + 1]))
                faces_mat.append(face)
    # Sides: steel edge (base corner, 2 mm), sidewall, then the bevel rolling onto the topsheet.
    for s in (-1, 1):
        rows = []
        for x in xs:
            w = shape.half_width(x)
            yb = shape.base_y(x)
            yt = yb + shape.thickness(x)
            prof = [
                (w - edge_w, yb), (w, yb + 0.0005), (w, yb + 0.0022),  # steel
                (w, yb + 0.0022), (w - 0.0004, yt - 0.0016),  # sidewall
                (w - 0.0004, yt - 0.0016), (w - 0.0012, yt - 0.0004), (w - top_bevel, yt),  # bevel
            ]
            rows.append([vert(Vector((x, y, s * zz)), (0.5, 0.06)) for zz, y in prof])
        mats = ['board_edge', 'board_edge', None, 'board_sidewall', None, 'board_top_edge', 'board_top_edge']
        for r0, r1 in zip(rows, rows[1:]):
            for j, m in enumerate(mats):
                if m is None:
                    continue
                if s > 0:
                    b.f.append((r0[j], r1[j], r1[j + 1], r0[j + 1]))
                else:
                    b.f.append((r0[j], r0[j + 1], r1[j + 1], r1[j]))
                faces_mat.append(m)
    board = b.object('board')
    names = sorted(set(faces_mat))
    g.set_slots(board, names)
    board.data.polygons.foreach_set('material_index', [names.index(m) for m in faces_mat])
    uv = board.data.uv_layers['uv']
    for loop in board.data.loops:
        uv.data[loop.index].uv = uvs[loop.vertex_index]
    g.shade(board, 30)
    return board, shape


def place_binding(binding, ref, side, shape):
    """Moves a binding built round its boot (bind space) onto the board, as board.ts placed it."""
    st = ref.data['stance']
    S = ref.sole('snowboard', side)
    x = st['halfWidth'] if side == 'lead' else -st['halfWidth']
    angle = st['leadAngle'] if side == 'lead' else st['rearAngle']
    top = shape.base_y(x) + shape.thickness(x)
    c = math.cos(angle)
    s = math.sin(angle)
    for v in binding.data.vertices:
        # Blender -> game, sole to the origin with the baseplate on the topsheet, turn, place.
        p = Vector((v.co.x, v.co.z, -v.co.y)) - S + Vector((0, 0.012, 0))
        q = Vector((p.x * c + p.z * s, p.y + top, -p.x * s + p.z * c))
        q.x += x
        v.co = g.g2b(q)
    binding.data.update()


# ---------------------------------------------------------------- skis

class SkiShape:
    def __init__(self, k):
        self.k = k

    def half_width(self, u):
        k = self.k
        c = k['contactHalf']
        R = k['sidecut']
        at_contact = k['waistHalf'] + (R - math.sqrt(R * R - c * c))
        if abs(u) <= c:
            return k['waistHalf'] + (R - math.sqrt(R * R - u * u))
        end = k['length'] / 2 - c
        s = min(1.0, (abs(u) - c) / end)
        if u > 0:
            return at_contact * (1 + 0.1 * s) * math.sqrt(max(0.0, 1 - s ** 4))
        return at_contact * math.sqrt(max(0.0, 1 - s ** 6))

    def rise(self, u):
        k = self.k
        c = k['contactHalf']
        if abs(u) <= c:
            return 0.0
        s = min(1.0, (abs(u) - c) / (k['length'] / 2 - c))
        return (k['tipRise'] if u > 0 else k['tailRise']) * s * s

    def thickness(self, u):
        k = self.k
        t = min(1.0, abs(u) / (k['length'] / 2))
        return k['thickEnd'] + (k['thickWaist'] - k['thickEnd']) * (1 - t * t)


TOP_V0 = 0.25  # the topsheet's band in the gear atlas (src/character/gearLook.ts)


def build_ski(ref, side, boot_shape):
    k = ref.data['ski']
    shape = SkiShape(k)
    S = ref.sole('ski', side)
    centre = S + Vector((0, -k['stack'], k['mount']))
    half = k['length'] / 2
    n = 90
    b = g.Builder()
    uvs = {}
    mats = []

    def vert(p, uv=(0.5, 0.06)):
        i = b.add(p)
        uvs[i] = uv
        return i

    def at(u, across, y):
        # Along +z, the ski's right edge towards -x.
        return centre + Vector((-across, y, u))

    us = [-half + k['length'] * (0.5 - 0.5 * math.cos(math.pi * i / n)) for i in range(n + 1)]
    across_n = 4
    top_rows = []
    base_rows = []
    side_rows = {1: [], -1: []}
    for u in us:
        w = max(0.0015, shape.half_width(u))
        y0 = shape.rise(u)
        y1 = y0 + shape.thickness(u)
        tu = (u + half) / k['length']
        wt = max(0.001, w - 0.002)
        top_rows.append([vert(at(u, -wt + 2 * wt * j / across_n, y1 + 0.0012 * math.sin(math.pi * j / across_n)), (tu, g.lerp(TOP_V0, 1.0, j / across_n))) for j in range(across_n + 1)])
        wb = max(0.001, w - 0.0018)
        base_rows.append([vert(at(u, -wb + 2 * wb * j / across_n, y0)) for j in range(across_n + 1)])
        for s in (1, -1):
            prof = [(wb, y0), (w, y0 + 0.0005), (w, y0 + 0.002), (w, y0 + 0.002), (w - 0.0003, y1 - 0.0012), (w - 0.0003, y1 - 0.0012), (wt, y1)]
            side_rows[s].append([vert(at(u, s * a, y)) for a, y in prof])
    for r0, r1 in zip(top_rows, top_rows[1:]):
        for j in range(across_n):
            b.f.append((r0[j + 1], r0[j], r1[j], r1[j + 1]))
            mats.append('ski_top')
    for r0, r1 in zip(base_rows, base_rows[1:]):
        for j in range(across_n):
            b.f.append((r0[j], r0[j + 1], r1[j + 1], r1[j]))
            mats.append('ski_base')
    for s in (1, -1):
        for r0, r1 in zip(side_rows[s], side_rows[s][1:]):
            for j, m in enumerate(['ski_edge', 'ski_edge', None, 'ski_sidewall', None, 'ski_sidewall']):
                if m is None:
                    continue
                b.f.append((r0[j], r1[j], r1[j + 1], r0[j + 1]))
                mats.append(m)
    ski = b.object('ski')
    names = sorted(set(mats))
    g.set_slots(ski, names)
    ski.data.polygons.foreach_set('material_index', [names.index(m) for m in mats])
    uv = ski.data.uv_layers['uv']
    for loop in ski.data.loops:
        uv.data[loop.index].uv = uvs[loop.vertex_index]
    g.recalc_normals(ski)
    g.shade(ski, 30)

    # Binding round the boot's DIN lugs: track, toe piece, heel piece with its step-in lever, brakes.
    top_y = centre.y + shape.thickness(0)
    zt = boot_shape.front(0.02)
    zh = boot_shape.back(0.02)
    xm = boot_shape.xmid(0.0)
    parts = []

    def block(name, c, half, mat, bevel=0.0025, axes=None):
        bb = g.Builder()
        if axes:
            bb.box(c, half, axes)
        else:
            bb.box(c, half)
        o = bb.object(name)
        g.recalc_normals(o)
        if bevel:
            m = o.modifiers.new('bevel', 'BEVEL')
            m.width = bevel
            m.segments = 2
            g.apply_all(o)
        g.set_slots(o, [mat])
        parts.append(o)
        return o

    y_sole = S.y
    block('track', (xm, (top_y + y_sole - 0.010) / 2, (zt + zh) / 2), (0.031, (y_sole - 0.010 - top_y) / 2, (zt - zh) / 2 + 0.05), 'skibinding_plate', 0.0015)
    # Toe piece: housing ahead of the toe lug and wings over it.
    block('toe', (xm, (top_y + y_sole + 0.012) / 2, zt + 0.048), (0.034, (y_sole + 0.012 - top_y) / 2, 0.030), 'skibinding_body', 0.006)
    block('toe-wings', (xm, y_sole + 0.026, zt + 0.012), (0.036, 0.008, 0.022), 'skibinding_body', 0.004)
    block('toe-cap', (xm, y_sole + 0.030, zt + 0.052), (0.022, 0.012, 0.018), 'skibinding_accent', 0.005)
    block('afd', (xm, y_sole - 0.0035, zt - 0.025), (0.030, 0.0035, 0.025), 'skibinding_metal', 0.001)
    # Heel piece: housing behind the heel lug, a cup over it and the step-in lever behind.
    block('heel', (xm, (top_y + y_sole + 0.03) / 2, zh - 0.050), (0.036, (y_sole + 0.03 - top_y) / 2, 0.034), 'skibinding_body', 0.006)
    block('heel-cup', (xm, y_sole + 0.028, zh - 0.004), (0.035, 0.008, 0.022), 'skibinding_body', 0.004)
    lever_c = Vector((xm, y_sole + 0.022, zh - 0.098))
    tilt = math.radians(38)
    block('lever', lever_c, (0.022, 0.005, 0.030), 'skibinding_lever', 0.003, (Vector((1, 0, 0)), Vector((0, math.cos(tilt), math.sin(tilt))), Vector((0, -math.sin(tilt), math.cos(tilt)))))
    block('heel-badge', (xm, y_sole + 0.012, zh - 0.0845), (0.025, 0.012, 0.0015), 'skibinding_accent', 0.001)
    # Brakes: an arm either side, retracted along the ski, with a pad at the end.
    for s in (1, -1):
        bb = g.Builder()
        p0 = Vector((xm + s * 0.036, top_y + 0.012, zh - 0.06))
        p1 = Vector((xm + s * 0.052, top_y + 0.006, zh - 0.0))
        p2 = Vector((xm + s * 0.056, top_y + 0.004, zh + 0.05))
        g.capsule_chain(bb, [p0, p1, p2], [0.0022, 0.0022, 0.0022], sides=6, steps=2)
        arm = bb.object('brake')
        g.recalc_normals(arm)
        g.set_slots(arm, ['skibinding_metal'])
        parts.append(arm)
        block('brake-pad', p2 + Vector((0, 0.0, 0.012)), (0.004, 0.005, 0.014), 'skibinding_lever', 0.0015)
    binding = g.join(parts, 'ski-binding')
    g.shade(binding, 40)
    return g.join([ski, binding], 'ski_' + ('l' if side == 'lead' else 'r'))


# ---------------------------------------------------------------- poles

def build_pole(ref, s):
    gr = ref.data['grips'][s]
    pole = ref.data['pole']
    grip = Vector(gr['grip'])
    shaft = Vector(gr['shaft']).normalized()
    finger = Vector(gr['finger']).normalized()
    top = pole['length'] - pole['gripToTip']
    start = grip - shaft * top
    tip_at = pole['length']
    side = shaft.cross(finger).normalized()

    def ring_at(t, r, n, flat=1.0):
        c = start + shaft * t
        return [c + finger * (math.cos(2 * math.pi * i / n) * r) + side * (math.sin(2 * math.pi * i / n) * r * flat) for i in range(n)]

    parts = []

    def lathe(name, stations, n, mat, cap0=True, cap1=True):
        b = g.Builder()
        rings = [ring_at(t, r, n) for t, r in stations]
        b.loft(rings, cap_start=(start + shaft * stations[0][0]) if cap0 else None, cap_end=(start + shaft * stations[-1][0]) if cap1 else None)
        o = b.object(name)
        g.recalc_normals(o)
        g.set_slots(o, [mat])
        parts.append(o)
        return o

    # Grip: a domed top cap, finger ridges down the front, flaring at the bottom.
    lathe('pole-cap', [(-0.004, 0.0), (-0.003, 0.009), (0.0, 0.0145), (0.006, 0.0165), (0.010, 0.0155)], 16, 'pole_grip_cap')
    ridge = []
    for i in range(14):
        t = 0.010 + 0.075 * i / 13
        r = 0.0148 + 0.0012 * math.cos(i * math.pi * 4 / 13) - 0.001 * math.sin(math.pi * i / 13)
        ridge.append((t, r))
    ridge += [(0.088, 0.017), (0.094, 0.0165), (0.097, 0.0105)]
    lathe('pole-grip', ridge, 16, 'pole_grip', False, True)
    lathe('pole-shaft', [(0.096, 0.0095), (0.30, 0.0092), (tip_at - 0.11, 0.0068), (tip_at - 0.035, 0.006)], 10, 'pole_shaft', False, False)
    # Basket: hub, rim ring and four spokes.
    lathe('pole-hub', [(tip_at - 0.112, 0.0075), (tip_at - 0.104, 0.013), (tip_at - 0.086, 0.012), (tip_at - 0.078, 0.0075)], 12, 'pole_basket')
    rim = g.Builder()
    rings = []
    for t, r in ((tip_at - 0.096, 0.040), (tip_at - 0.096, 0.047), (tip_at - 0.090, 0.047), (tip_at - 0.090, 0.040)):
        rings.append(ring_at(t, r, 28))
    rim.loft(rings)
    ro = rim.object('pole-rim')
    g.recalc_normals(ro)
    g.set_slots(ro, ['pole_basket'])
    parts.append(ro)
    for i in range(4):
        a = 2 * math.pi * i / 4 + math.pi / 4
        d = finger * math.cos(a) + side * math.sin(a)
        c = start + shaft * (tip_at - 0.093) + d * 0.027
        bb = g.Builder()
        bb.box(c, (0.016, 0.0025, 0.003), (d, shaft, d.cross(shaft).normalized()))
        sp = bb.object('pole-spoke')
        g.set_slots(sp, ['pole_basket'])
        parts.append(sp)
    lathe('pole-ferrule', [(tip_at - 0.036, 0.0062), (tip_at - 0.012, 0.0055), (tip_at - 0.004, 0.0035), (tip_at, 0.0008)], 10, 'pole_tip', False, True)
    # Wrist strap: a flat loop hanging from the top of the grip on the back of the hand.
    sb = g.Builder()
    path = []
    for i in range(13):
        a = math.pi * i / 12
        path.append(start + shaft * (0.004 + 0.09 * math.sin(a) * 0.5 + 0.05 * (1 - math.cos(a))) - side * (0.017 + 0.03 * math.sin(a)) - finger * (0.004 * math.cos(a)))
    rings = []
    for p in path:
        rings.append([p - finger * 0.009, p + finger * 0.009, p + finger * 0.009 - side * 0.0015, p - finger * 0.009 - side * 0.0015])
    sb.loft(rings, cap_start='flat', cap_end='flat')
    strap = sb.object('pole-strap')
    g.recalc_normals(strap)
    g.set_slots(strap, ['pole_strap'])
    parts.append(strap)
    o = g.join(parts, 'pole_' + s)
    g.shade(o, 40)
    return o

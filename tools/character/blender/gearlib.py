# Shared helpers for the gear scripts: the fitting reference, axis conversion,
# mesh building (lofts, tubes, ellipsoids), remeshing, materials by region,
# baked ambient occlusion and the glTF export.
#
# Everything is authored in the game's bind space (metres, y up, the T-pose
# faces +z, left hand +x) and converted to Blender's z-up axes only when a mesh
# is made: game (x, y, z) -> Blender (x, -z, y). The glTF exporter's +Y-up
# conversion maps it straight back, so exported vertices are in bind space.
#
# Nothing here is downloaded or installed: it uses Blender's own bpy, bmesh
# and mathutils, and the glTF exporter that ships with Blender.

import json
import math

import bmesh
import bpy
from mathutils import Vector


# ---------------------------------------------------------------- reference

class Reference:
    """The fitting reference written by tools/character/export-gear-reference.ts."""

    def __init__(self, path):
        with open(path) as f:
            self.data = json.load(f)
        self.joints = {k: Vector(v) for k, v in self.data['joints'].items()}
        self.parents = self.data['parents']
        b = self.data['body']
        p = b['positions']
        self.body = [Vector((p[i], p[i + 1], p[i + 2])) for i in range(0, len(p), 3)]
        self.body_index = b['index']

    def joint(self, name):
        if name not in self.joints:
            raise KeyError('reference has no joint ' + name)
        return self.joints[name].copy()

    def garment(self, discipline, name):
        g = self.data['garments'][discipline][name]
        p = g['positions']
        return [Vector((p[i], p[i + 1], p[i + 2])) for i in range(0, len(p), 3)], g['index']

    def sole(self, discipline, side):
        return Vector(self.data['soles'][discipline][side])


# ---------------------------------------------------------------- maths

def g2b(p):
    return Vector((p[0], -p[2], p[1]))


def clamp(x, a, b):
    return max(a, min(b, x))


def smoothstep(a, b, x):
    t = clamp((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def frame_from(forward, up_hint):
    """Orthonormal (forward, side, up) with up as close to up_hint as possible."""
    f = forward.normalized()
    side = f.cross(up_hint).normalized()
    up = side.cross(f).normalized()
    return f, side, up


def superellipse(t, p):
    """Point on a unit superellipse at angle t (exponent p; 2 is an ellipse)."""
    c = math.cos(t)
    s = math.sin(t)
    return (math.copysign(abs(c) ** (2 / p), c), math.copysign(abs(s) ** (2 / p), s))


# ---------------------------------------------------------------- materials

PALETTE = {}  # name -> RGBA viewport colour; the game assigns the real look by material name.


def material(name):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
        rgba = PALETTE.get(name, (0.6, 0.6, 0.6, 1.0))
        mat.diffuse_color = rgba
    return mat


def set_slots(obj, names):
    obj.data.materials.clear()
    for n in names:
        obj.data.materials.append(material(n))


def assign_by_region(obj, fn):
    """Sets each face's material from fn(centre, normal) in game space -> material name."""
    me = obj.data
    names = []
    index = {}
    picks = []
    for poly in me.polygons:
        c = poly.center
        n = poly.normal
        name = fn(Vector((c.x, c.z, -c.y)), Vector((n.x, n.z, -n.y)))
        if name not in index:
            index[name] = len(names)
            names.append(name)
        picks.append(index[name])
    set_slots(obj, names)
    me.polygons.foreach_set('material_index', picks)
    me.update()


# ---------------------------------------------------------------- objects

def collection(name):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def mesh_object(name, verts, faces, col='gear'):
    """A mesh from game-space vertices and faces (lists of indices)."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([g2b(v) for v in verts], [], faces)
    me.validate(clean_customdata=False)
    me.update()
    # Two UV maps on everything, in this order: 'uv' (texture, TEXCOORD_0) and 'part'
    # (TEXCOORD_1: u = baked AO, v = part id / 100, which the game uses to skin).
    me.uv_layers.new(name='uv')
    part = me.uv_layers.new(name='part')
    part.data.foreach_set('uv', [1.0, 0.0] * len(me.loops))
    obj = bpy.data.objects.new(name, me)
    collection(col).objects.link(obj)
    return obj


def tag(obj, part):
    """Sets the part id (TEXCOORD_1.v x 100) on every vertex of obj."""
    layer = obj.data.uv_layers['part']
    values = [0.0] * (len(obj.data.loops) * 2)
    layer.data.foreach_get('uv', values)
    for i in range(1, len(values), 2):
        values[i] = part / 100.0
    layer.data.foreach_set('uv', values)


def activate(obj):
    bpy.context.view_layer.update()
    for o in bpy.context.scene.objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


def apply_all(obj):
    activate(obj)
    for m in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)


def join(objs, name):
    """Joins objects into the first and renames it."""
    activate(objs[0])
    for o in objs[1:]:
        o.select_set(True)
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.data.name = name
    return obj


def remesh(obj, voxel, smooth_iters=0, smooth_factor=0.5):
    """Voxel remesh (a watertight union of overlapping parts), then a light smooth."""
    m = obj.modifiers.new('remesh', 'REMESH')
    m.mode = 'VOXEL'
    m.voxel_size = voxel
    m.adaptivity = 0.0
    if smooth_iters:
        s = obj.modifiers.new('smooth', 'SMOOTH')
        s.factor = smooth_factor
        s.iterations = smooth_iters
    apply_all(obj)


def decimate(obj, faces):
    n = len(obj.data.polygons)
    if n <= faces:
        return
    m = obj.modifiers.new('decimate', 'DECIMATE')
    m.ratio = faces / n
    apply_all(obj)


def boolean(obj, cutter, op='DIFFERENCE'):
    m = obj.modifiers.new('bool', 'BOOLEAN')
    m.operation = op
    m.solver = 'EXACT'
    m.use_self = True
    m.use_hole_tolerant = True
    if hasattr(m, 'material_mode'):
        m.material_mode = 'TRANSFER'
    m.object = cutter
    apply_all(obj)
    bpy.data.objects.remove(cutter, do_unlink=True)
    bpy.context.view_layer.update()


def shade(obj, sharp_deg=None):
    """Smooth shading; with sharp_deg, edges sharper than that stay hard."""
    me = obj.data
    me.shade_smooth()
    if sharp_deg is not None:
        bm = bmesh.new()
        bm.from_mesh(me)
        limit = math.radians(sharp_deg)
        for e in bm.edges:
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > limit:
                e.smooth = False
        bm.to_mesh(me)
        bm.free()
    me.update()


def recalc_normals(obj):
    """Points every face outwards (per connected, closed piece)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def flip_normals(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def cut_loop(obj, co, no):
    """The longest closed or open polyline where a plane (game space) cuts obj, in game space."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    res = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-6, plane_co=g2b(co), plane_no=g2b(no))
    edges = [e for e in res['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
    adj = {}
    for e in edges:
        a, b = e.verts
        adj.setdefault(a, []).append(b)
        adj.setdefault(b, []).append(a)
    seen = set()
    best = []
    for start in adj:
        if start in seen:
            continue
        # Walk from an end if there is one, so open cuts come out whole.
        comp = [start]
        stack = [start]
        seen_c = {start}
        while stack:
            v = stack.pop()
            for w in adj[v]:
                if w not in seen_c:
                    seen_c.add(w)
                    comp.append(w)
                    stack.append(w)
        seen |= seen_c
        ends = [v for v in comp if len(adj[v]) == 1]
        v = ends[0] if ends else comp[0]
        path = [v]
        prev = None
        while True:
            nxt = [w for w in adj[path[-1]] if w is not prev and w not in path[-2:-1]]
            nxt = [w for w in nxt if w is not path[0] or len(path) < 3]
            if not nxt or nxt[0] is path[0]:
                break
            prev = path[-1]
            if nxt[0] in path:
                break
            path.append(nxt[0])
        if len(path) > len(best):
            best = [Vector((p.co.x, p.co.z, -p.co.y)) for p in path]
    bm.free()
    return best


def resample(points, n, closed=False):
    """n points evenly spaced along a polyline."""
    pts = list(points) + ([points[0]] if closed else [])
    lengths = [0.0]
    for a, b in zip(pts, pts[1:]):
        lengths.append(lengths[-1] + (b - a).length)
    total = lengths[-1]
    out = []
    count = n if closed else n - 1
    j = 0
    for k in range(n):
        s = total * k / count
        while j < len(pts) - 2 and lengths[j + 1] < s:
            j += 1
        seg = max(1e-9, lengths[j + 1] - lengths[j])
        out.append(pts[j].lerp(pts[j + 1], (s - lengths[j]) / seg))
    return out


def keyed(keys, x):
    """Smooth (cubic Hermite, finite-difference tangents) interpolation through (x, y) keys."""
    if x <= keys[0][0]:
        return keys[0][1]
    if x >= keys[-1][0]:
        return keys[-1][1]
    n = len(keys)

    def slope(i):
        a = keys[max(0, i - 1)]
        b = keys[min(n - 1, i + 1)]
        return (b[1] - a[1]) / (b[0] - a[0])

    for i in range(n - 1):
        x0, y0 = keys[i]
        x1, y1 = keys[i + 1]
        if x <= x1:
            h = x1 - x0
            t = (x - x0) / h
            m0 = slope(i) * h
            m1 = slope(i + 1) * h
            t2 = t * t
            t3 = t2 * t
            return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1
    return keys[-1][1]


def triangles(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


# ---------------------------------------------------------------- builders

class Builder:
    """Collects game-space vertices and faces, then makes one object."""

    def __init__(self):
        self.v = []
        self.f = []

    def add(self, p):
        self.v.append(Vector(p))
        return len(self.v) - 1

    def ring(self, pts):
        return [self.add(p) for p in pts]

    def bridge(self, a, b, closed=True):
        """Quads between two rings of equal length (a -> b keeps the outward winding)."""
        n = len(a)
        last = n if closed else n - 1
        for i in range(last):
            j = (i + 1) % n
            self.f.append((a[i], a[j], b[j], b[i]))

    def cap(self, ring, centre=None, flip=False):
        if centre is None:
            face = tuple(reversed(ring)) if flip else tuple(ring)
            self.f.append(face)
            return
        c = self.add(centre)
        n = len(ring)
        for i in range(n):
            j = (i + 1) % n
            self.f.append((ring[j], ring[i], c) if flip else (ring[i], ring[j], c))

    def loft(self, rings, closed=True, cap_start=None, cap_end=None):
        """rings: lists of points. cap_*: None, 'flat' or a centre point."""
        ids = [self.ring(r) for r in rings]
        for a, b in zip(ids, ids[1:]):
            self.bridge(a, b, closed)
        if cap_start is not None:
            self.cap(ids[0], None if cap_start == 'flat' else cap_start, flip=True)
        if cap_end is not None:
            self.cap(ids[-1], None if cap_end == 'flat' else cap_end)
        return ids

    def box(self, centre, half, axes=(Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))):
        ax, ay, az = axes
        c = Vector(centre)
        pts = []
        for sz in (-1, 1):
            for sy in (-1, 1):
                for sx in (-1, 1):
                    pts.append(c + ax * (sx * half[0]) + ay * (sy * half[1]) + az * (sz * half[2]))
        i = [self.add(p) for p in pts]
        for q in ((0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)):
            self.f.append(tuple(i[k] for k in q))

    def object(self, name, col='gear'):
        return mesh_object(name, self.v, self.f, col)


def tube_rings(path, radii, sides, up_hint, flat=1.0, phase=0.0):
    """Rings along a polyline (parallel transport), elliptical by `flat` along the up axis."""
    rings = []
    n = len(path)
    up = Vector(up_hint)
    for i in range(n):
        a = path[max(0, i - 1)]
        b = path[min(n - 1, i + 1)]
        f = (b - a).normalized()
        side = f.cross(up).normalized()
        up = side.cross(f).normalized()
        r = radii[i]
        ring = []
        for k in range(sides):
            t = phase + 2 * math.pi * k / sides
            ring.append(path[i] + side * (math.cos(t) * r) + up * (math.sin(t) * r * flat))
        rings.append(ring)
    return rings


def capsule_chain(b, points, radii, sides=16, up_hint=Vector((0, 1, 0)), flat=1.0, end_cap=True, start_cap=True, steps=4):
    """A tube through `points` with a rounded end cap, radii interpolated per point."""
    path = []
    rad = []
    for i in range(len(points) - 1):
        for s in range(steps):
            t = s / steps
            path.append(points[i].lerp(points[i + 1], t))
            rad.append(lerp(radii[i], radii[i + 1], t))
    path.append(points[-1].copy())
    rad.append(radii[-1])
    rings = tube_rings(path, rad, sides, up_hint, flat)
    ids = [b.ring(r) for r in rings]
    for a, c in zip(ids, ids[1:]):
        b.bridge(a, c)
    # Hemispherical caps: shrink rings towards the axis.
    for which, ring_ids, sign in ((end_cap, ids[-1], 1), (start_cap, ids[0], -1)):
        if not which:
            continue
        i0 = len(path) - 1 if sign > 0 else 0
        axis = (path[i0] - path[i0 - sign]).normalized() * sign if sign > 0 else (path[0] - path[1]).normalized()
        r0 = rad[i0]
        prev = ring_ids
        centre = path[i0]
        for k in range(1, 4):
            a = (math.pi / 2) * k / 4
            pts = []
            for vid in ring_ids:
                off = b.v[vid] - centre
                pts.append(centre + off * math.cos(a) + axis * (math.sin(a) * r0))
            cur = b.ring(pts)
            if sign > 0:
                b.bridge(prev, cur)
            else:
                b.bridge(cur, prev)
            prev = cur
        b.cap(prev, centre + axis * r0, flip=sign < 0)
    return ids


def ellipsoid(b, centre, radii, axes=(Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))), seg=24, rings=12):
    ax, ay, az = axes
    c = Vector(centre)
    top = b.add(c + ay * radii[1])
    bottom = b.add(c - ay * radii[1])
    prev = None
    rows = []
    for j in range(1, rings):
        phi = math.pi / 2 - math.pi * j / rings
        row = []
        for i in range(seg):
            th = 2 * math.pi * i / seg
            p = c + ax * (radii[0] * math.cos(phi) * math.cos(th)) + ay * (radii[1] * math.sin(phi)) + az * (radii[2] * math.cos(phi) * math.sin(th))
            row.append(b.add(p))
        rows.append(row)
    for i in range(seg):
        j = (i + 1) % seg
        b.f.append((rows[0][j], rows[0][i], top))
        b.f.append((rows[-1][i], rows[-1][j], bottom))
    for r0, r1 in zip(rows, rows[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            b.f.append((r0[i], r0[j], r1[j], r1[i]))


# ---------------------------------------------------------------- AO and export

def bake_ao(objs, occluders, distance, samples=48):
    """Bakes ambient occlusion per vertex (Cycles, CPU) into a second UV map, u = AO."""
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = samples
    if scene.world is None:
        scene.world = bpy.data.worlds.new('world')
    scene.world.light_settings.distance = distance
    scene.render.bake.target = 'VERTEX_COLORS'
    # Only the targets and their occluders are rendered (gear for the other discipline shares the space).
    shown = set(o.name for o in list(objs) + list(occluders))
    for o in scene.objects:
        o.hide_render = o.name not in shown
    for obj in objs:
        me = obj.data
        attr = me.color_attributes.get('ao') or me.color_attributes.new('ao', 'FLOAT_COLOR', 'POINT')
        me.color_attributes.active_color = attr
        activate(obj)
        bpy.ops.object.bake(type='AO')
        values = [0.0] * (len(me.vertices) * 4)
        attr.data.foreach_get('color', values)
        ao = [values[i * 4] for i in range(len(me.vertices))]
        layer = me.uv_layers['part']
        uv = [0.0] * (len(me.loops) * 2)
        layer.data.foreach_get('uv', uv)
        for loop in me.loops:
            uv[loop.index * 2] = ao[loop.vertex_index]
        layer.data.foreach_set('uv', uv)
        me.color_attributes.remove(attr)


def export(objs, path):
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
        names = [layer.name for layer in o.data.uv_layers]
        if names != ['uv', 'part']:
            raise RuntimeError('%s has UV maps %s, expected uv and part' % (o.name, names))
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials='EXPORT',
        export_vertex_color='NONE',
        export_attributes=False,
        export_skins=False,
        export_morph=False,
        export_animations=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
    )

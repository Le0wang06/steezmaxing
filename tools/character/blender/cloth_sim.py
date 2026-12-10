# Drapes the jacket and pants by cloth simulation in the riding stance, then
# carries the result back to bind space, so the folds the game mesh keeps are
# the ones real cloth makes on a rider in that stance: compression folds in the
# crook of the elbow and behind the knee where the joint closes, the sleeve
# piling up at the cuff, the trouser leg stacking over the boot, fabric
# hanging off the arms and gathering at the hip crease.
#
# How:
#   1. Skin each garment to the base body's bones (the same nearest-vertex
#      transfer as tools/character/build-gear-model.ts) and pose it, and the
#      body, by linear blend skinning into the ride pose the reference carries
#      (export-gear-reference.ts ridePose: the snowboard animator settled on a
#      slope).
#   2. Simulate it with Blender's cloth solver from that posed shape, its
#      springs at their bind-pose lengths (a rest shape key): where skinning
#      squeezed the cloth (inside the elbow, behind the knee, at the hip), the
#      cloth buckles into folds; everywhere, gravity drapes it. The posed body
#      with a hull round each boot and highback (and for the jacket, the draped
#      pants) is the collider; the waistband, the pants hem, the shoulders,
#      collar, hood, cuffs and the jacket's hem band are pinned where the body
#      or a drawcord holds them.
#   3. Smooth the move (the solver's collision chatter), then undo the skinning
#      per vertex (the inverse of its blended bone matrix), so the draped shape
#      is in bind space; the game skins it into every pose.
#
# Only Blender's own API and numpy; nothing downloaded.

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

import gearlib as g

TORSO = ['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'clavicle_r']
HEAD = ['neck_01', 'Head']
FINGERS = [f + '_0' + str(k) for f in ('index', 'middle', 'ring', 'pinky', 'thumb') for k in (1, 2, 3)]


def ARM(s):
    return ['clavicle_' + s, 'upperarm_' + s, 'lowerarm_' + s, 'hand_' + s] + [f + '_' + s for f in FINGERS]


def LEG(s):
    return ['thigh_' + s, 'calf_' + s, 'foot_' + s, 'ball_' + s]


# The garments' skinning rules: build-gear-model.ts TRANSFER (keep the two in step).
ALLOWED = {
    'jacket': {'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'clavicle_l', 'clavicle_r', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'hand_l', 'hand_r'},
    'pants': {'pelvis', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r'},
}
NEAREST = 6
SMOOTH = 6


def jacket_pool(p):
    x, y, z = p
    s = 'l' if x >= 0 else 'r'
    ax = abs(x)
    if y > 1.28 and z < -0.07 and ax < 0.16:
        return TORSO + HEAD
    if ax < 0.2:
        return TORSO + HEAD if y > 1.45 else TORSO
    if ax > 0.3:
        return ARM(s)
    return TORSO + ARM(s)


def pants_pool(p):
    x, y, _ = p
    legs = LEG('l') + LEG('r') if abs(x) < 0.02 else LEG('l' if x > 0 else 'r')
    return legs + TORSO if y > 0.72 else legs


POOL = {'jacket': jacket_pool, 'pants': pants_pool}


# ---------------------------------------------------------------- skinning maths

def quat_matrix(q):
    """3x3 rotation of a three.js quaternion (x, y, z, w)."""
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


class Skin:
    """The ride pose's skinning matrices (bone pose x inverse bind, model space) and the body's weights."""

    def __init__(self, ref):
        data = ref.data
        pose = data.get('ridePose')
        if not pose:
            raise RuntimeError('the reference has no ridePose: re-export it with tools/character/export-gear-reference.ts')
        self.names = list(data['joints'].keys())
        self.index = {n: i for i, n in enumerate(self.names)}
        self.parents = data['parents']
        n = len(self.names)
        self.M = np.zeros((n, 3, 4))
        for i, name in enumerate(self.names):
            bp = np.asarray(data['joints'][name], float)
            rp = pose[name]
            R = quat_matrix(rp['q']) @ quat_matrix(rp['bindQ']).T
            self.M[i, :, :3] = R
            self.M[i, :, 3] = np.asarray(rp['p'], float) - R @ bp
        b = data['body']
        self.body = np.asarray(b['positions'], float).reshape(-1, 3)
        joints = np.asarray(b['joints'], int).reshape(-1, 4)
        weights = np.asarray(b['weights'], float).reshape(-1, 4)
        names = b['boneNames']
        self.body_W = np.zeros((len(self.body), n))
        for k in range(4):
            cols = np.array([self.index[names[j]] for j in joints[:, k]])
            np.add.at(self.body_W, (np.arange(len(self.body)), cols), weights[:, k])
        self.body_W /= self.body_W.sum(1, keepdims=True)
        top = np.argmax(weights, 1)
        self.body_main = [names[joints[v, top[v]]] for v in range(len(self.body))]
        self.body_tris = np.asarray(b['index'], int).reshape(-1, 3)
        self._trees = {}

    def allowed_bone(self, name, allowed):
        b = name
        while b is not None and b not in allowed:
            b = self.parents.get(b)
        return b

    def tree(self, pool):
        key = tuple(sorted(pool))
        if key not in self._trees:
            ids = [v for v, m in enumerate(self.body_main) if m in pool]
            kd = KDTree(len(ids))
            for k, v in enumerate(ids):
                kd.insert(Vector(self.body[v]), v)
            kd.balance()
            self._trees[key] = kd
        return self._trees[key]

    def garment_weights(self, kind, P, edges):
        """Per-vertex bone weights (n x bones) for garment points P, as build-gear-model.ts transfers them."""
        allowed = ALLOWED[kind]
        remap = np.array([self.index[self.allowed_bone(nm, allowed) or 'pelvis'] for nm in self.names])
        W = np.zeros((len(P), len(self.names)))
        for i, p in enumerate(P):
            near = self.tree(POOL[kind](p)).find_n(Vector(p), NEAREST)
            if not near:
                raise RuntimeError('no body vertex to skin %s from' % (p,))
            for co, v, d in near:
                np.add.at(W[i], remap, self.body_W[v] / (d * d + 1e-6))
        W /= W.sum(1, keepdims=True)
        # Diffuse across the garment's own surface, so cloth bends in wider creases than skin.
        a, b = edges[:, 0], edges[:, 1]
        deg = np.bincount(np.concatenate([a, b]), minlength=len(P)).astype(float)
        for _ in range(SMOOTH):
            acc = np.zeros_like(W)
            np.add.at(acc, a, W[b])
            np.add.at(acc, b, W[a])
            have = deg > 0
            W[have] = 0.5 * W[have] + 0.5 * acc[have] / deg[have, None]
        return W

    def blend(self, W):
        """Each vertex's blended skinning matrix (n x 3 x 4)."""
        return np.einsum('nb,bij->nij', W, self.M)

    def pose(self, W, P):
        A = self.blend(W)
        return np.einsum('nij,nj->ni', A[:, :, :3], P) + A[:, :, 3]

    def unpose(self, W, Q):
        A = self.blend(W)
        return np.einsum('nij,nj->ni', np.linalg.inv(A[:, :, :3]), Q - A[:, :, 3])


# ---------------------------------------------------------------- blender plumbing

def game_to_blender(P):
    return np.stack([P[:, 0], -P[:, 2], P[:, 1]], 1)


def blender_to_game(P):
    return np.stack([P[:, 0], P[:, 2], -P[:, 1]], 1)


def coords(obj):
    co = np.zeros(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get('co', co)
    return blender_to_game(co.reshape(-1, 3))


def edges_of(obj):
    e = np.zeros(len(obj.data.edges) * 2, int)
    obj.data.edges.foreach_get('vertices', e)
    return e.reshape(-1, 2)


def static_collider(name, P, tris, thickness):
    obj = bpy.data.meshes.new(name)
    obj.from_pydata([tuple(p) for p in game_to_blender(P)], [], [tuple(int(i) for i in t) for t in tris])
    obj.update()
    o = bpy.data.objects.new(name, obj)
    g.collection('cloth-sim').objects.link(o)
    o.modifiers.new('collision', 'COLLISION')
    o.collision.thickness_outer = thickness
    o.collision.thickness_inner = 0.02
    o.collision.cloth_friction = 8.0
    o.collision.damping = 0.5
    return o


def evaluated_coords(obj):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    co = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    ev.to_mesh_clear()
    return blender_to_game(co.reshape(-1, 3))


class Fabric:
    """Cloth parameters: a lined nylon shell, stiffer to bend than a shirt, so its folds are broad."""

    def __init__(self, mass=0.3, tension=40.0, compression=8.0, shear=20.0, bending=8.0, damping=3.0):
        self.mass = mass
        self.tension = tension
        self.compression = compression
        self.shear = shear
        self.bending = bending
        self.damping = damping


def simulate(obj, rest_game, posed_game, pin, fabric, frames, self_collide=True):
    """Runs the cloth solver on obj from posed_game with spring lengths from rest_game; pin is 0..1 per
    vertex (1 holds it to the posed shape). Returns the draped positions (game space)."""
    me = obj.data
    me.vertices.foreach_set('co', game_to_blender(posed_game).ravel())
    me.update()
    obj.shape_key_add(name='posed', from_mix=False)
    rest = obj.shape_key_add(name='rest', from_mix=False)
    rest.data.foreach_set('co', game_to_blender(rest_game).ravel())
    rest.value = 0.0
    vg = obj.vertex_groups.new(name='pin')
    for i, w in enumerate(pin):
        if w > 0:
            vg.add([i], float(w), 'REPLACE')
    mod = obj.modifiers.new('cloth', 'CLOTH')
    s = mod.settings
    s.quality = 10
    s.mass = fabric.mass
    s.tension_stiffness = fabric.tension
    s.compression_stiffness = fabric.compression
    s.shear_stiffness = fabric.shear
    s.bending_stiffness = fabric.bending
    s.air_damping = fabric.damping
    s.vertex_group_mass = 'pin'
    s.pin_stiffness = 1.0
    s.rest_shape_key = rest
    c = mod.collision_settings
    c.use_collision = True
    c.collision_quality = 4
    c.distance_min = 0.004
    c.use_self_collision = self_collide
    c.self_distance_min = 0.003
    c.self_friction = 5.0
    mod.point_cache.frame_start = 1
    mod.point_cache.frame_end = frames
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = frames
    for f in range(1, frames + 1):
        scene.frame_set(f)
    out = evaluated_coords(obj)
    scene.frame_set(1)
    obj.modifiers.remove(mod)
    obj.shape_key_clear()
    obj.vertex_groups.remove(vg)
    return out


# ---------------------------------------------------------------- the drape

def pins(kind, P):
    """Where the body holds the garment: 1 pinned to the skinned shape, 0 free."""
    x, y, z = P[:, 0], P[:, 1], P[:, 2]
    ax = np.abs(x)
    if kind == 'pants':
        # The waistband (belted), and the hem round the boot cuff.
        waist = np.clip((y - 0.95) / 0.03, 0, 1)
        hem_y = 0.095 + 0.32 * (z + 0.08)
        hem = np.clip(1 - (y - hem_y) / 0.025, 0, 1)
        return np.maximum(waist, hem)
    # Jacket: collar, hood and the yoke over the shoulders (it hangs from them), the cuffs on the
    # glove gauntlets, and the hem band on its drawcord (where the game swings it and tents it over the
    # thighs; free, it rode up the hips and the jacket came out short).
    shoulders = np.clip((y - 1.40) / 0.04, 0, 1) * np.clip(1 - (ax - 0.22) / 0.05, 0, 1)
    cuffs = np.clip((ax - 0.635) / 0.02, 0, 1)
    hem_y = 0.795 + 0.09 * z
    hem = np.clip(1 - (y - hem_y - 0.03) / 0.02, 0, 1) * (ax < 0.3)
    return np.maximum(np.maximum(shoulders, cuffs), hem)


def gather(kind, P):
    """Where a garment is longer than the limb under it, the body holds its end short: the sleeve's cuff
    on the glove gauntlet, the pants' hem on the boot. The drape starts with that end pulled in (bind
    space, metres) while the springs keep their full length, so the spare cloth piles up as it does on
    a rider: rings at the forearm, a stack over the boot."""
    x, y = P[:, 0], P[:, 1]
    ax = np.abs(x)
    d = np.zeros_like(P)
    if kind == 'pants':
        d[:, 1] = PANTS_STACK * (1 - smoothstep(0.12, 0.42, y))
        return d
    sleeve = smoothstep(0.30, 0.60, ax) * smoothstep(1.25, 1.32, y)
    d[:, 0] = -np.sign(x) * SLEEVE_STACK * sleeve
    return d


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# How much shorter than the cloth the body holds each end (m).
SLEEVE_STACK = 0.05
PANTS_STACK = 0.04

FRAMES = 72
PANTS_BENDING = 6.0
SMOOTH_MOVE = 10


def smooth_field(F, edges, iters):
    """Laplacian smoothing of a per-vertex field over the mesh's edges (half own, half neighbours)."""
    a, b = edges[:, 0], edges[:, 1]
    deg = np.bincount(np.concatenate([a, b]), minlength=len(F)).astype(float)
    have = deg > 0
    for _ in range(iters):
        acc = np.zeros_like(F)
        np.add.at(acc, a, F[b])
        np.add.at(acc, b, F[a])
        F = F.copy()
        F[have] = 0.5 * F[have] + 0.5 * acc[have] / deg[have, None]
    return F


def boot_collider(skin, boots):
    """The boots (both disciplines) and the highbacks behind them, as one convex hull per foot posed
    with the leg, pushed out by the highback's stand-off and thickness (foot_gear.py: 4 + 6 mm)."""
    W = skin.garment_weights('pants', boots, np.zeros((0, 2), int))
    posed = skin.pose(W, boots)
    bm = bmesh.new()
    for side in (1, -1):
        part = bmesh.new()
        for p in game_to_blender(posed[boots[:, 0] * side > 0]):
            part.verts.new(p)
        bmesh.ops.convex_hull(part, input=part.verts[:])
        part.normal_update()
        for v in part.verts:
            v.co += v.normal * 0.014
        me = bpy.data.meshes.new('hull')
        part.to_mesh(me)
        part.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    me = bpy.data.meshes.new('sim-boots')
    bm.to_mesh(me)
    bm.free()
    P = blender_to_game(np.array([v.co[:] for v in me.vertices]))
    tris = []
    for poly in me.polygons:
        vs = list(poly.vertices)
        tris += [(vs[0], vs[k], vs[k + 1]) for k in range(1, len(vs) - 1)]
    bpy.data.meshes.remove(me)
    return static_collider('sim-boots', P, np.asarray(tris), 0.003)


def drape(skin, garments, boots, report):
    """Drapes each (kind, object) of `garments` (pants first, then the jacket over them) in the ride pose, in place:
    their vertices end in bind space with the simulated folds. `boots` are the boot surface points (bind
    space) the pants must clear. `report(name, stats)` logs."""
    body_posed = skin.pose(skin.body_W, skin.body)
    colliders = [static_collider('sim-body', body_posed, skin.body_tris, 0.004), boot_collider(skin, boots)]
    scene = bpy.context.scene
    scene.render.fps = 30
    for kind, obj in garments:
        P = coords(obj)
        E = edges_of(obj)
        W = skin.garment_weights(kind, P, E)
        posed = skin.pose(W, P + gather(kind, P))
        fabric = Fabric() if kind == 'jacket' else Fabric(bending=PANTS_BENDING)
        draped = simulate(obj, P, posed, pins(kind, P), fabric, FRAMES)
        # Keep the folds, lose the solver's centimetre crinkle (collision chatter on a 1 cm mesh): smooth
        # the move from the skinned shape over the garment's surface.
        draped = posed + smooth_field(draped - posed, E, SMOOTH_MOVE)
        moved = np.linalg.norm(draped - posed, axis=1)
        bind = skin.unpose(W, draped)
        me = obj.data
        me.vertices.foreach_set('co', game_to_blender(bind).ravel())
        me.update()
        report(kind, {'vertices': len(P), 'moved_mean_mm': 1000 * float(moved.mean()), 'moved_max_mm': 1000 * float(moved.max()), 'shift_mean_mm': 1000 * float(np.linalg.norm(bind - P, axis=1).mean())})
        if kind == 'pants':
            tris = []
            for poly in me.polygons:
                vs = list(poly.vertices)
                tris += [(vs[0], vs[k], vs[k + 1]) for k in range(1, len(vs) - 1)]
            colliders.append(static_collider('sim-pants', draped, np.asarray(tris), 0.003))
    for c in colliders:
        bpy.data.objects.remove(c)

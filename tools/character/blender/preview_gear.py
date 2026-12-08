# Renders quick workbench previews of a raw gear glb, for checking shapes
# before they go into the game:
#
#   Blender -b --factory-startup --python tools/character/blender/preview_gear.py -- <raw.glb> <out-dir>
#
# Each view frames a group of objects from a three-quarter angle; materials
# show as flat colours by finish name.

import math
import os
import sys

import bpy
from mathutils import Vector

COLOURS = {
    'shell': (0.03, 0.035, 0.045), 'helmet_rim': (0.02, 0.02, 0.02), 'liner': (0.05, 0.05, 0.05), 'vent': (0.01, 0.01, 0.01),
    'pad': (0.08, 0.09, 0.1), 'clip': (0.75, 0.4, 0.03), 'goggle_frame': (0.02, 0.02, 0.025), 'foam': (0.05, 0.05, 0.05),
    'strap': (0.75, 0.4, 0.03), 'lens': (0.9, 0.35, 0.05), 'leather': (0.07, 0.055, 0.05), 'glove_shell': (0.012, 0.012, 0.014),
    'cuff': (0.02, 0.02, 0.022), 'lining': (0.01, 0.01, 0.01), 'tab': (0.75, 0.4, 0.03), 'boot_upper': (0.03, 0.022, 0.02),
    'rubber': (0.01, 0.01, 0.01), 'outsole': (0.015, 0.015, 0.015), 'midsole': (0.35, 0.33, 0.3), 'tongue': (0.03, 0.04, 0.05),
    'lace': (0.5, 0.27, 0.09), 'metal': (0.5, 0.5, 0.52), 'boa': (0.01, 0.01, 0.01), 'boa_ring': (0.75, 0.4, 0.03),
    'panel': (0.03, 0.04, 0.05), 'collar': (0.02, 0.02, 0.02), 'skiboot_shell': (0.83, 0.82, 0.79), 'skiboot_cuff': (0.03, 0.04, 0.05),
    'skiboot_sole': (0.01, 0.01, 0.01), 'buckle': (0.75, 0.4, 0.03), 'board_top': (0.01, 0.02, 0.05), 'board_base': (0.01, 0.01, 0.01),
    'edge': (0.5, 0.5, 0.52), 'sidewall': (0.1, 0.1, 0.1), 'binding': (0.015, 0.016, 0.018), 'ratchet': (0.75, 0.4, 0.03),
    'ski_top': (0.03, 0.04, 0.05), 'ski_base': (0.01, 0.01, 0.01), 'skibinding_lever': (0.75, 0.4, 0.03), 'skibinding': (0.04, 0.045, 0.05),
    'pole_grip': (0.01, 0.01, 0.012), 'pole_shaft': (0.55, 0.57, 0.6), 'pole_basket': (0.75, 0.4, 0.03), 'pole_strap': (0.02, 0.02, 0.02),
}

VIEWS = [
    ('head', ('helmet', 'goggles', 'lens'), (60, 15), 0.55),
    ('head-back', ('helmet', 'goggles', 'lens'), (200, 25), 0.55),
    ('glove', ('glove_l',), (30, 35), 0.45),
    ('glove-palm', ('glove_l',), (-20, -40), 0.45),
    ('boot', ('boot_l',), (50, 20), 0.6),
    ('boot-in', ('boot_r',), (-40, 20), 0.6),
    ('skiboot', ('skiboot_l', 'ski_l'), (50, 25), 0.75),
    ('skiboot-back', ('skiboot_l', 'ski_l'), (200, 30), 0.75),
    ('ski', ('ski_l', 'ski_r', 'skiboot_l', 'skiboot_r'), (60, 30), 2.2),
    ('board', ('board', 'binding_lead', 'binding_rear'), (70, 40), 2.0),
    ('binding', ('binding_lead',), (40, 35), 0.65),
    ('pole', ('pole_l', 'glove_l'), (60, 20), 0.6),
]


def colour(name):
    best = None
    for k, c in COLOURS.items():
        if k in name and (best is None or len(k) > len(best[0])):
            best = (k, c)
    return best[1] if best else (0.4, 0.4, 0.4)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    src, out = argv[0], argv[1]
    only = argv[2].split(',') if len(argv) > 2 else None
    os.makedirs(out, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    for m in bpy.data.materials:
        c = colour(m.name)
        m.diffuse_color = (c[0], c[1], c[2], 1)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    scene.display.shading.show_shadows = False
    scene.render.resolution_x = 900
    scene.render.resolution_y = 900
    scene.world = bpy.data.worlds.new('w')
    scene.world.color = (0.55, 0.62, 0.72)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.lens = 50
    objs = {o.name: o for o in scene.objects if o.type == 'MESH'}
    for name, group, (az, el), dist in VIEWS:
        if only and name not in only:
            continue
        shown = [objs[n] for n in group if n in objs]
        if not shown:
            continue
        for o in objs.values():
            o.hide_render = o not in shown
        lo = Vector((1e9, 1e9, 1e9))
        hi = Vector((-1e9, -1e9, -1e9))
        for o in shown:
            for v in o.data.vertices:
                p = o.matrix_world @ v.co
                lo = Vector(map(min, lo, p))
                hi = Vector(map(max, hi, p))
        centre = (lo + hi) / 2
        a = math.radians(az)
        e = math.radians(el)
        # Game +z (front) is Blender -y.
        d = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
        cam.location = centre + d * dist
        cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(out, name + '.png')
        bpy.ops.render.render(write_still=True)


main()

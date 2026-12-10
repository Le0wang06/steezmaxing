# Builds the rider's outfit and gear in Blender, headless, and exports them as
# one raw glb for tools/character/build-gear-model.ts to rig, colour and
# compress. Writes the clothes' fold height map and the face texture next to it.
#
#   node tools/character/export-gear-reference.ts /tmp/gear/reference.json
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
#     --python tools/character/blender/build_gear.py -- /tmp/gear/reference.json /tmp/gear/raw.glb [--no-ao]
#
# Objects (their names are the contract with build-gear-model.ts):
#   jacket, pants, gaiter, beanie    the clothes (garments.py; the beanie from head_gear.py), bind space
#   face                             the uncovered skin, bind space
#   goggles, lens                    bind space, rigid on Head
#   glove_l, glove_r                 bind space, skinned to the hand and fingers
#   boot_l, boot_r                   snowboard boots, bind space
#   highback_lead, highback_rear     the bindings' highbacks, bind space, skinned like the boots
#   skiboot_l, skiboot_r             ski boots, bind space
#   board, binding_lead, binding_rear   board frame
#   ski_l, ski_r                     skis with their bindings, bind space, rigid on the feet
#   pole_l, pole_r                   bind space, rigid on the hands
# Material names are the finishes build-gear-model.ts colours (fabric_* and skin are drawn
# by their own materials).
#
# Next to the raw glb: fabric-height.webp (the clothes' fine folds) and face.webp.
#
# Only Blender's own Python API is used: no add-ons, nothing downloaded.

import os
import sys

sys.dont_write_bytecode = True  # keep tools/character/blender free of __pycache__
import time

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import board_gear  # noqa: E402
import foot_gear  # noqa: E402
import garments  # noqa: E402
import gearlib as g  # noqa: E402
import hand_gear  # noqa: E402
import head_gear  # noqa: E402


# Triangle caps (the game build's own simplify takes little more off a decimated piece) for the
# snowboard boots, modelled finer than the rider's 30k-triangle budget allows; the pants' hem covers
# their upper half. The gloves are not capped: decimating their 10-sided finger tubes left flat facets
# (hand_gear.py spends fewer triangles on the gauntlet instead).
GEAR_TRIS = {'boot_l': 2600, 'boot_r': 2600}
# Each capped piece's hard-edge angle (degrees), as foot_gear.py shades it, re-applied after decimating.
GEAR_SHARP = {'boot_l': 55, 'boot_r': 55}


def decimate_tris(obj, tris):
    have = g.triangles(obj)
    if have <= tris:
        return
    m = obj.modifiers.new('decimate', 'DECIMATE')
    m.ratio = tris / have
    m.use_collapse_triangulate = True
    g.apply_all(obj)
    g.shade(obj, GEAR_SHARP[obj.name])
    print('GEAR %-12s decimated %d -> %d triangles' % (obj.name, have, g.triangles(obj)))


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if len(argv) < 2:
        raise SystemExit('usage: blender -b --python build_gear.py -- <reference.json> <out.glb> [--no-ao]')
    ref_path, out_path = argv[0], argv[1]
    out_dir = os.path.dirname(os.path.abspath(out_path))
    bake = '--no-ao' not in argv
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ref = g.Reference(ref_path)

    # The body, as an occluder for the AO bake only (never exported).
    body = g.mesh_object('ref-body', ref.body, [tuple(ref.body_index[i:i + 3]) for i in range(0, len(ref.body_index), 3)], col='reference')

    G = garments.Garments(ref)
    G.build_pants()
    G.build_jacket()
    G.build_gaiter()
    beanie_shape = head_gear.BeanieShape(ref.body)
    G.build_beanie(beanie_shape)
    clothes = G.finish(os.path.join(out_dir, 'fabric-height.webp'))
    face = garments.build_face(ref, os.path.join(os.path.dirname(os.path.abspath(ref_path)), ref.data['skinTexture']), os.path.join(out_dir, 'face.webp'))
    pants_pts = [Vector(p) for p in garments.object_coords(G.pants)]
    print('GEAR clothes in %.1f s' % (time.time() - t0))

    gear = []
    goggles, lens = head_gear.build_goggles(beanie_shape)
    gear += [goggles, lens]
    for s in ('l', 'r'):
        gear.append(hand_gear.build_glove(ref, s))
    board, board_shape = board_gear.build_board(ref)
    gear.append(board)
    for side in ('lead', 'rear'):
        boot, shape = foot_gear.build_boot(ref, side)
        binding, highback = foot_gear.build_binding(ref, side, boot, shape, pants_pts)
        board_gear.place_binding(binding, ref, side, board_shape)
        binding.name = 'binding_' + side
        highback.name = 'highback_' + side
        ski_boot, ski_shape = foot_gear.build_ski_boot(ref, side)
        ski = board_gear.build_ski(ref, side, ski_shape)
        gear += [boot, binding, highback, ski_boot, ski]
    for s in ('l', 'r'):
        gear.append(board_gear.build_pole(ref, s))

    for o in gear:
        g.activate(o)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        if o.name in GEAR_TRIS:
            decimate_tris(o, GEAR_TRIS[o.name])
    if bake:
        # Gear for the two disciplines shares bind space, so each set is baked with only its own
        # neighbours and the dressed body visible; the board and bindings (board frame) by themselves.
        by = {o.name: o for o in gear}
        common = [by[n] for n in ('goggles', 'lens', 'glove_l', 'glove_r')]
        board_set = [by[n] for n in ('boot_l', 'boot_r', 'highback_lead', 'highback_rear')]
        ski_set = [by[n] for n in ('skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r')]
        dressed = [body] + clothes
        g.bake_ao(clothes, [body] + common + [by['boot_l'], by['boot_r']], 0.08, samples=384)
        g.bake_ao(common + board_set, dressed, 0.06)
        g.bake_ao(ski_set, dressed, 0.06)
        g.bake_ao([by[n] for n in ('board', 'binding_lead', 'binding_rear')], [], 0.05)
    for o in clothes + [face] + gear:
        print('GEAR %-14s %6d triangles' % (o.name, g.triangles(o)))
    g.export(clothes + [face] + gear, out_path)
    print('GEAR exported %s in %.1f s' % (out_path, time.time() - t0))


main()

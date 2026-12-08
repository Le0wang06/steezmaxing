# Builds every piece of the rider's gear in Blender, headless, and exports it
# as one raw glb for tools/character/build-gear-model.ts to rig, colour and compress.
#
#   node tools/character/export-gear-reference.ts /tmp/gear/reference.json
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
#     --python tools/character/blender/build_gear.py -- /tmp/gear/reference.json /tmp/gear/raw.glb [--no-ao]
#
# Objects (their names are the contract with build-gear-model.ts):
#   helmet, goggles, lens            bind space, rigid on Head
#   glove_l, glove_r                 bind space, skinned to the hand and fingers
#   boot_l, boot_r                   snowboard boots, bind space
#   skiboot_l, skiboot_r             ski boots, bind space
#   board, binding_lead, binding_rear   board frame
#   ski_l, ski_r                     skis with their bindings, bind space, rigid on the feet
#   pole_l, pole_r                   bind space, rigid on the hands
# Material names are the finishes build-gear-model.ts colours.
#
# Only Blender's own Python API is used: no add-ons, nothing downloaded.

import os
import sys

sys.dont_write_bytecode = True  # keep tools/character/blender free of __pycache__
import time

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import board_gear  # noqa: E402
import foot_gear  # noqa: E402
import gearlib as g  # noqa: E402
import hand_gear  # noqa: E402
import head_gear  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if len(argv) < 2:
        raise SystemExit('usage: blender -b --python build_gear.py -- <reference.json> <out.glb> [--no-ao]')
    ref_path, out_path = argv[0], argv[1]
    bake = '--no-ao' not in argv
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ref = g.Reference(ref_path)

    # The body and clothes, as occluders for the AO bake only (never exported).
    body = g.mesh_object('ref-body', ref.body, [tuple(ref.body_index[i:i + 3]) for i in range(0, len(ref.body_index), 3)], col='reference')
    occluders = [body]
    for name in ('jacket', 'pants', 'gaiter'):
        pts, idx = ref.garment('snowboard', name)
        occluders.append(g.mesh_object('ref-' + name, pts, [tuple(idx[i:i + 3]) for i in range(0, len(idx), 3)], col='reference'))
    pants_pts, _ = ref.garment('snowboard', 'pants')

    gear = []
    helmet = head_gear.build_helmet()
    goggles, lens = head_gear.build_goggles()
    gear += [helmet, goggles, lens]
    for s in ('l', 'r'):
        gear.append(hand_gear.build_glove(ref, s))
    board, board_shape = board_gear.build_board(ref)
    gear.append(board)
    for side in ('lead', 'rear'):
        boot, shape = foot_gear.build_boot(ref, side)
        binding = foot_gear.build_binding(ref, side, boot, shape, pants_pts)
        board_gear.place_binding(binding, ref, side, board_shape)
        binding.name = 'binding_' + side
        ski_boot, ski_shape = foot_gear.build_ski_boot(ref, side)
        ski = board_gear.build_ski(ref, side, ski_shape)
        gear += [boot, binding, ski_boot, ski]
    for s in ('l', 'r'):
        gear.append(board_gear.build_pole(ref, s))

    for o in gear:
        g.activate(o)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if bake:
        # Gear for the two disciplines shares bind space, so each set is baked with only its own
        # neighbours and the dressed body visible; the board and bindings (board frame) by themselves.
        by = {o.name: o for o in gear}
        common = [by[n] for n in ('helmet', 'goggles', 'lens', 'glove_l', 'glove_r')]
        board_set = [by[n] for n in ('boot_l', 'boot_r')]
        ski_set = [by[n] for n in ('skiboot_l', 'skiboot_r', 'ski_l', 'ski_r', 'pole_l', 'pole_r')]
        g.bake_ao(common + board_set, occluders, 0.06)
        g.bake_ao(ski_set, occluders, 0.06)
        g.bake_ao([by[n] for n in ('board', 'binding_lead', 'binding_rear')], [], 0.05)
    for o in gear:
        print('GEAR %-14s %6d triangles' % (o.name, g.triangles(o)))
    g.export(gear, out_path)
    print('GEAR exported %s in %.1f s' % (out_path, time.time() - t0))


main()

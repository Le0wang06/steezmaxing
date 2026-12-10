// Writes the fitting reference the Blender scripts model against: the slimmed
// base body in bind space (with its UVs and skin weights, which the garments
// and the face take over), the skeleton, the bind-pose joint positions, the
// boot soles, and the board, ski and stance numbers. Next to it, skin.jpg: the
// base body's skin texture, which the Blender build crops to the face.
//
//   node tools/character/export-gear-reference.ts <out.json>
//
// Bind space is the game's: metres, y up, the T-pose faces +z, left hand +x.
// The Blender scripts (tools/character/blender/) convert it to Blender's z-up axes.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { Quaternion, Vector3 } from 'three';
import { RiderAnimator, STANCE } from '../../src/character/animator.ts';
import { BOARD } from '../../src/character/board.ts';
import { exposedBodyIndex } from '../../src/character/outfit.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { gripFrame, POLE, SKI } from '../../src/character/skiAnimator.ts';
import { FACE_OPEN, skinVisible } from '../../src/character/wardrobe.ts';
import { createRider, PHYS, SKI_PHYS } from '../../src/physics/physics.ts';
import { loadRiderFixture } from '../../tests/unit/riderFixture.ts';

const out = process.argv[2];
if (!out) {
  console.error('usage: node tools/character/export-gear-reference.ts <out.json>');
  process.exit(2);
}

const round = (a: ArrayLike<number>, scale = 1e5): number[] => Array.from(a, (v) => Math.round(v * scale) / scale);
const vec = (v: Vector3): number[] => round([v.x, v.y, v.z]);

const RIDER_GLB = join(import.meta.dirname, '..', '..', 'public', 'models', 'rider.glb');
const doc = await new NodeIO().read(RIDER_GLB);
const skin = doc.getRoot().listSkins()[0];
if (!skin) throw new Error('rider.glb has no skin');
// The game rebuilds the skeleton from translations and rotations alone.
for (const j of skin.listJoints()) {
  if (j.getScale().some((s) => Math.abs(s - 1) > 1e-6)) throw new Error(`rider.glb joint ${j.getName()} is scaled`);
}
const prim = doc.getRoot().listMeshes()[0]?.listPrimitives()[0];
const uv = prim?.getAttribute('TEXCOORD_0')?.getArray();
const image = prim?.getMaterial()?.getBaseColorTexture();
if (!uv || !image?.getImage() || image.getMimeType() !== 'image/jpeg') throw new Error('rider.glb has no UVs or JPEG skin texture');
const skinPath = join(dirname(out), 'skin.jpg');
writeFileSync(skinPath, image.getImage() as Uint8Array);

const { body: raw, bones } = await loadRiderFixture();
bones[0]?.updateMatrixWorld(true);
const rig = new Rig(bones);
const body = slimBody(raw, jointPositions(rig.bindP));
const joints: Record<string, number[]> = {};
rig.bones.forEach((b, i) => {
  joints[b.name] = vec(rig.bindP[i] as Vector3);
});

const soles: Record<string, { lead: number[]; rear: number[] }> = {};
for (const d of ['snowboard', 'ski'] as const) {
  const build = buildRider(body, d);
  soles[d] = { lead: vec(build.soles.lead.soleBind), rear: vec(build.soles.rear.soleBind) };
}

const grips: Record<string, { grip: number[]; shaft: number[]; finger: number[] }> = {};
for (const s of ['l', 'r'] as const) {
  const g = gripFrame(rig, s);
  grips[s] = { grip: vec(g.grip), shaft: vec(g.shaft), finger: vec(g.finger) };
}

/**
 * The riding stance the cloth is simulated in (tools/character/blender/cloth_sim.py): the snowboard
 * animator played for 1.5 s on the studio's 0.3 rad slope, rolling straight at 8 m/s, so its springs and
 * blends settle. Each bone's model-space pose (the rider root's frame: world axes, y up) as position
 * and rotation; its bind pose is `joints` and the skeleton's own. The clothes are draped in this pose,
 * where the rider spends most of a run, so the folds they keep are the ones a rider in this stance makes.
 */
function ridePose(): Record<string, { p: number[]; q: number[]; bindQ: number[] }> {
  const poseBones = bones.map((b) => b.clone(false));
  poseBones.forEach((b, i) => {
    const p = rig.parent[i] ?? -1;
    if (p >= 0) poseBones[p]?.add(b);
  });
  const poseRig = new Rig(poseBones);
  const build = buildRider(body, 'snowboard');
  const anim = new RiderAnimator(poseRig, build.soles);
  const slope = 0.3;
  const s = createRider(0, 0, 0, 0, 'snowboard');
  const speed = 8;
  s.vel.x = Math.cos(slope) * speed;
  s.vel.y = -Math.sin(slope) * speed;
  s.normal = { x: Math.sin(slope), y: Math.cos(slope), z: 0 };
  const normal = new Vector3(s.normal.x, s.normal.y, s.normal.z);
  const ground = { heightAt: (x: number) => -Math.tan(slope) * x };
  for (let f = 0; f < 90; f++) {
    anim.tilt.update(s, 1 / 60);
    anim.update(s, normal, 1 / 60, ground, 3);
  }
  const out: Record<string, { p: number[]; q: number[]; bindQ: number[] }> = {};
  poseRig.bones.forEach((b, i) => {
    out[b.name] = { p: vec(poseRig.modelP[i] as Vector3), q: round((poseRig.modelQ[i] as Quaternion).toArray(), 1e7), bindQ: round((poseRig.bindQ[i] as Quaternion).toArray(), 1e7) };
  });
  return out;
}

const reference = {
  note: 'Bind space: metres, y up, facing +z, left hand +x. Built by tools/character/export-gear-reference.ts.',
  joints,
  parents: Object.fromEntries(rig.bones.map((b, i) => [b.name, rig.bones[rig.parent[i] ?? -1]?.name ?? null])),
  // The bones as the game rebuilds them: local translation and rotation, parents first.
  skeleton: rig.bones.map((b, i) => ({ name: b.name, parent: rig.parent[i] ?? -1, t: round(b.position.toArray(), 1e7), q: round(b.quaternion.toArray(), 1e7) })),
  body: {
    positions: round(body.positions),
    index: Array.from(body.index),
    uv: round(uv),
    // Joint indices into boneNames, four per vertex.
    joints: Array.from(body.skinIndex),
    weights: round(body.skinWeight, 1e4),
    boneNames: body.boneNames,
  },
  // The body triangles left uncovered: the face between the gaiter and the goggles.
  face: Array.from(exposedBodyIndex(body, skinVisible)),
  faceOpen: FACE_OPEN,
  skinTexture: 'skin.jpg',
  soles,
  grips,
  stance: STANCE,
  board: { ...BOARD, sidecutRadius: PHYS.sidecutRadius },
  ski: { ...SKI, sidecut: SKI_PHYS.sidecutRadius },
  pole: POLE,
  ridePose: ridePose(),
};
writeFileSync(out, JSON.stringify(reference));
console.log(`wrote ${out}: ${Object.keys(joints).length} joints, ${body.positions.length / 3} body vertices, ${reference.face.length / 3} face triangles; ${skinPath}`);

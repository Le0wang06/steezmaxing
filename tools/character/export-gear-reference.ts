// Writes the fitting reference the Blender gear scripts model against: the
// slimmed base body and the garment shells in bind space, the bind-pose joint
// positions, the boot soles, and the board, ski and stance numbers.
//
//   node tools/character/export-gear-reference.ts <out.json>
//
// Bind space is the game's: metres, y up, the T-pose faces +z, left hand +x.
// The Blender scripts (tools/character/blender/) convert it to Blender's z-up axes.

import { writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { STANCE } from '../../src/character/animator.ts';
import { BOARD } from '../../src/character/board.ts';
import { jointPositions, slimBody } from '../../src/character/physique.ts';
import { Rig } from '../../src/character/rig.ts';
import { buildRider } from '../../src/character/riderBuild.ts';
import { gripFrame, POLE, SKI } from '../../src/character/skiAnimator.ts';
import { PHYS, SKI_PHYS } from '../../src/physics/physics.ts';
import { loadRiderFixture } from '../../tests/unit/riderFixture.ts';

const out = process.argv[2];
if (!out) {
  console.error('usage: node tools/character/export-gear-reference.ts <out.json>');
  process.exit(2);
}

const round = (a: ArrayLike<number>): number[] => Array.from(a, (v) => Math.round(v * 1e5) / 1e5);
const vec = (v: Vector3): number[] => round([v.x, v.y, v.z]);

const { body: raw, bones } = await loadRiderFixture();
bones[0]?.updateMatrixWorld(true);
const rig = new Rig(bones);
const body = slimBody(raw, jointPositions(rig.bindP));
const joints: Record<string, number[]> = {};
rig.bones.forEach((b, i) => {
  joints[b.name] = vec(rig.bindP[i] as Vector3);
});

const garments: Record<string, Record<string, { positions: number[]; index: number[] }>> = {};
const soles: Record<string, { lead: number[]; rear: number[] }> = {};
for (const d of ['snowboard', 'ski'] as const) {
  const build = buildRider(body, d);
  garments[d] = {};
  for (const g of build.garments) garments[d][g.name] = { positions: round(g.positions), index: Array.from(g.index) };
  soles[d] = { lead: vec(build.soles.lead.soleBind), rear: vec(build.soles.rear.soleBind) };
}

const grips: Record<string, { grip: number[]; shaft: number[]; finger: number[] }> = {};
for (const s of ['l', 'r'] as const) {
  const g = gripFrame(rig, s);
  grips[s] = { grip: vec(g.grip), shaft: vec(g.shaft), finger: vec(g.finger) };
}

const reference = {
  note: 'Bind space: metres, y up, facing +z, left hand +x. Built by tools/character/export-gear-reference.ts.',
  joints,
  parents: Object.fromEntries(rig.bones.map((b, i) => [b.name, rig.bones[rig.parent[i] ?? -1]?.name ?? null])),
  body: { positions: round(body.positions), index: Array.from(body.index) },
  garments,
  soles,
  grips,
  stance: STANCE,
  board: { ...BOARD, sidecutRadius: PHYS.sidecutRadius },
  ski: { ...SKI, sidecut: SKI_PHYS.sidecutRadius },
  pole: POLE,
};
writeFileSync(out, JSON.stringify(reference));
console.log(`wrote ${out}: ${Object.keys(joints).length} joints, ${body.positions.length / 3} body vertices`);

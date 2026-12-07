// The base body is a comic-book superhero: barrel chest, huge shoulders and
// arms. This slims it to an athletic but ordinary build before the outfit is
// grown from it, without touching the skeleton or the skin weights.
//
// Each vertex is pulled towards the bone segments that move it (joint to child
// joint), by the share each bone has in its skin weights. Moving vertices in the
// bind pose keeps skinning exact: three.js skins from the bones' bind matrices,
// which do not depend on where the vertices are.

import type { BodyData } from './bodyData.ts';
import { vertexNormals } from './outfit.ts';

/** Radial scale towards each bone's axis (1 = unchanged). Bones not listed keep their shape. */
export const PHYSIQUE: Readonly<Record<string, number>> = {
  clavicle: 0.76,
  upperarm: 0.74,
  lowerarm: 0.86,
  spine_03: 0.82,
  spine_02: 0.87,
  spine_01: 0.94,
  neck_01: 0.9,
  pelvis: 0.97,
  thigh: 0.9,
  calf: 0.93,
};

/** Child joint that ends each slimmed bone's segment. */
const SEGMENT_END: Readonly<Record<string, string>> = {
  clavicle_l: 'upperarm_l',
  clavicle_r: 'upperarm_r',
  upperarm_l: 'lowerarm_l',
  upperarm_r: 'lowerarm_r',
  lowerarm_l: 'hand_l',
  lowerarm_r: 'hand_r',
  spine_01: 'spine_02',
  spine_02: 'spine_03',
  spine_03: 'neck_01',
  neck_01: 'Head',
  pelvis: 'spine_01',
  thigh_l: 'calf_l',
  thigh_r: 'calf_r',
  calf_l: 'foot_l',
  calf_r: 'foot_r',
};

function scaleFor(bone: string): number {
  for (const [prefix, k] of Object.entries(PHYSIQUE)) if (bone === prefix || bone.startsWith(`${prefix}_`)) return k;
  return 1;
}

/**
 * Returns a copy of the body with slimmer torso, shoulders, arms and legs.
 * `joints` holds each joint's bind-pose position (x, y, z per joint, in the
 * body's space), in the same order as `body.boneNames`.
 */
export function slimBody(body: BodyData, joints: ArrayLike<number>): BodyData {
  const names = body.boneNames;
  if (joints.length !== names.length * 3) throw new Error(`slimBody: ${names.length} bones but ${joints.length / 3} joint positions`);
  // Per joint: segment start, end and scale (scale 1 = not slimmed).
  const seg = names.map((name, j) => {
    const endName = SEGMENT_END[name];
    const k = scaleFor(name);
    const e = endName === undefined ? -1 : names.indexOf(endName);
    if (endName !== undefined && e < 0) throw new Error(`slimBody: no joint ${endName}`);
    return { j, e, k: e < 0 ? 1 : k };
  });
  const positions = Float32Array.from(body.positions);
  const count = positions.length / 3;
  for (let v = 0; v < count; v++) {
    const px = positions[v * 3] ?? 0;
    const py = positions[v * 3 + 1] ?? 0;
    const pz = positions[v * 3 + 2] ?? 0;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    for (let k = 0; k < 4; k++) {
      const w = body.skinWeight[v * 4 + k] ?? 0;
      if (w <= 0) continue;
      const s = seg[body.skinIndex[v * 4 + k] ?? 0];
      if (!s || s.k === 1) continue;
      const ax = joints[s.j * 3] ?? 0;
      const ay = joints[s.j * 3 + 1] ?? 0;
      const az = joints[s.j * 3 + 2] ?? 0;
      const bx = (joints[s.e * 3] ?? 0) - ax;
      const by = (joints[s.e * 3 + 1] ?? 0) - ay;
      const bz = (joints[s.e * 3 + 2] ?? 0) - az;
      const len2 = bx * bx + by * by + bz * bz;
      // Closest point on the segment.
      const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / len2)) : 0;
      const cx = ax + bx * t;
      const cy = ay + by * t;
      const cz = az + bz * t;
      dx += w * (1 - s.k) * (cx - px);
      dy += w * (1 - s.k) * (cy - py);
      dz += w * (1 - s.k) * (cz - pz);
    }
    positions[v * 3] = px + dx;
    positions[v * 3 + 1] = py + dy;
    positions[v * 3 + 2] = pz + dz;
  }
  // Normals of the new surface (the outfit offsets along them).
  return { ...body, positions, normals: vertexNormals(positions, body.index) };
}

/** Joint bind positions as a flat array (x, y, z per joint), from a rig's bind pose. */
export function jointPositions(bindP: readonly { x: number; y: number; z: number }[]): Float32Array {
  const out = new Float32Array(bindP.length * 3);
  bindP.forEach((p, i) => out.set([p.x, p.y, p.z], i * 3));
  return out;
}

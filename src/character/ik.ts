// Two-bone inverse kinematics and frame alignment, on three.js vectors.

import { Matrix4, Quaternion, Vector3 } from 'three';

const tmpAxis = new Vector3();
const tmpPerp = new Vector3();
const tmpA = new Vector3();
const tmpB = new Vector3();
const tmpC = new Vector3();
const tmpD = new Vector3();
const tmpE = new Vector3();
const tmpF = new Vector3();
const mFrom = new Matrix4();
const mTo = new Matrix4();

/**
 * Middle joint (knee or elbow) of a chain root -> mid -> end with segment
 * lengths a and b, reaching for `target`, bending towards `pole`. The target is
 * pulled in to just short of full reach, and `reached` gets the end point the
 * chain actually reaches. The joint always lies on the pole side of the
 * root-target line, so a knee cannot bend backwards.
 *
 * `soft` (m) is soft IK (Andy Nicholas, "Soft IK", 2009): within `soft` of
 * full reach the chain stops following the target straight and approaches full
 * reach exponentially instead. A plain solve snaps the last few degrees of a
 * bend straight as the target nears full reach (the bend goes as the square
 * root of the distance left), so an arm reaching out pops; a soft one eases
 * out and never locks. The end then falls a little short of the target.
 */
export function solveTwoBone(root: Vector3, target: Vector3, a: number, b: number, pole: Vector3, mid: Vector3, reached: Vector3, soft = 0): void {
  const axis = tmpAxis.copy(target).sub(root);
  let d = axis.length();
  if (d < 1e-6) {
    axis.set(0, -1, 0);
    d = 1e-6;
  } else {
    axis.divideScalar(d);
  }
  const maxReach = (a + b) * 0.9995;
  const minReach = Math.abs(a - b) + 1e-4;
  const knee = maxReach - soft;
  const ds = soft > 0 && d > knee ? knee + soft * (1 - Math.exp(-(d - knee) / soft)) : d;
  const dc = Math.min(maxReach, Math.max(minReach, ds));
  reached.copy(root).addScaledVector(axis, dc);
  const along = (a * a - b * b + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, a * a - along * along));
  // Pole direction with the chain axis removed.
  const perp = tmpPerp.copy(pole).addScaledVector(axis, -pole.dot(axis));
  if (perp.lengthSq() < 1e-10) {
    // Pole along the chain: pick any perpendicular, deterministically.
    perp.set(axis.y, -axis.x, 0);
    if (perp.lengthSq() < 1e-10) perp.set(0, axis.z, -axis.y);
  }
  perp.normalize();
  mid.copy(root).addScaledVector(axis, along).addScaledVector(perp, h);
}

/**
 * Rotation that takes the frame (dirFrom, upFrom) onto (dirTo, upTo): dir maps
 * exactly, up maps as closely as it can while staying perpendicular to dir.
 */
export function alignFrames(dirFrom: Vector3, upFrom: Vector3, dirTo: Vector3, upTo: Vector3, out: Quaternion): Quaternion {
  const a1 = tmpA.copy(dirFrom).normalize();
  const b1 = tmpB.copy(upFrom).addScaledVector(a1, -upFrom.dot(a1)).normalize();
  const c1 = tmpC.crossVectors(a1, b1);
  const a2 = tmpD.copy(dirTo).normalize();
  const b2 = tmpE.copy(upTo).addScaledVector(a2, -upTo.dot(a2));
  if (b2.lengthSq() < 1e-10) b2.copy(b1).addScaledVector(a2, -b1.dot(a2));
  b2.normalize();
  const c2 = tmpF.crossVectors(a2, b2);
  mFrom.makeBasis(a1, b1, c1);
  mTo.makeBasis(a2, b2, c2);
  mTo.multiply(mFrom.transpose());
  return out.setFromRotationMatrix(mTo);
}

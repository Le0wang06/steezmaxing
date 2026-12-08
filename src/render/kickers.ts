// Draws the race course's kickers as snow: one small mesh per kicker, sampled from the same
// formula the physics ground uses (src/game/kickers.ts) on top of the real terrain, so what the
// rider sees under the board is what it rides on. The terrain's own mesh is too coarse (one
// vertex per 13 to 19 m) to show a 9 m ramp, so the jump is a separate surface that rises out of
// the terrain along its edges (the bump is zero there) and stands a few centimetres above it.

import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshStandardMaterial } from 'three';
import { KickerSet, kickerDelta, type Kicker, type KickerGround } from '../game/kickers.ts';

/** Metres between mesh rows along the ramp and across the top, and along the tail. */
const RAMP_STEP_M = 0.75;
const TAIL_STEP_M = 1.5;
const ACROSS_STEP_M = 0.5;
/** The mesh floats this far above the surface it follows, metres (with a polygon offset on top). */
const LIFT_M = 0.03;
/** The ground's normal is taken over this much each way, like the terrain's own smoothed normal. */
const NORMAL_SPAN_M = 7.5;

export const KICKER_SNOW = new Color('#f1f5fb');

function rows(k: Kicker): number[] {
  const out: number[] = [];
  for (let u = 0; u < k.rampLen - 1e-6; u += RAMP_STEP_M) out.push(u);
  // The lip is two rows a hair apart: the top of the ramp and the top of the step down behind it (the wall between
  // them is the backside), then the long tail.
  out.push(k.rampLen - 1e-3, k.rampLen);
  for (let u = k.rampLen + TAIL_STEP_M; u < k.rampLen + k.tailLen - 1e-6; u += TAIL_STEP_M) out.push(u);
  out.push(k.rampLen + k.tailLen);
  return out;
}

function columns(k: Kicker): number[] {
  const out: number[] = [];
  const n = Math.round((2 * k.halfWidth) / ACROSS_STEP_M);
  for (let i = 0; i <= n; i++) out.push(-k.halfWidth + (i * 2 * k.halfWidth) / n);
  return out;
}

/** The mesh of one kicker: heights of the terrain plus the bump, normals of both. */
export function kickerGeometry(k: Kicker, ground: KickerGround): BufferGeometry {
  const us = rows(k);
  const vs = columns(k);
  const only = new KickerSet([k]);
  const positions = new Float32Array(us.length * vs.length * 3);
  const normals = new Float32Array(us.length * vs.length * 3);
  const n = { x: 0, y: 1, z: 0 };
  let w = 0;
  for (const u of us) {
    for (const v of vs) {
      // u is measured from the ramp's start; the lip is at u = rampLen.
      const t = u - k.rampLen;
      const x = k.x + k.dirX * t - k.dirZ * v;
      const z = k.z + k.dirZ * t + k.dirX * v;
      const base = ground.heightAt(x, z);
      positions[w] = x;
      positions[w + 1] = base + kickerDelta(k, x, z) + LIFT_M;
      positions[w + 2] = z;
      const d = NORMAL_SPAN_M;
      const dhdx = (ground.heightAt(x + d, z) - ground.heightAt(x - d, z)) / (2 * d);
      const dhdz = (ground.heightAt(x, z + d) - ground.heightAt(x, z - d)) / (2 * d);
      const len = Math.hypot(dhdx, 1, dhdz);
      n.x = -dhdx / len;
      n.y = 1 / len;
      n.z = -dhdz / len;
      only.tiltNormal(x, z, n);
      normals[w] = n.x;
      normals[w + 1] = n.y;
      normals[w + 2] = n.z;
      w += 3;
    }
  }
  const cols = vs.length;
  const index: number[] = [];
  for (let i = 0; i + 1 < us.length; i++) {
    for (let j = 0; j + 1 < cols; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = a + cols;
      const e = c + 1;
      // Facing up: with the travel direction towards +x, columns run towards +z (right of travel).
      index.push(a, b, c, b, e, c);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** The kickers of a course in the scene. */
export class KickerView {
  readonly root = new Group();
  private readonly material: MeshStandardMaterial;
  private readonly geometries: BufferGeometry[] = [];

  constructor(kickers: KickerSet, ground: KickerGround) {
    this.root.name = 'kickers';
    this.material = new MeshStandardMaterial({
      color: KICKER_SNOW,
      roughness: 0.92,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    for (const k of kickers.list) {
      const geometry = kickerGeometry(k, ground);
      this.geometries.push(geometry);
      const mesh = new Mesh(geometry, this.material);
      mesh.name = `kicker-${k.index}`;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      this.root.add(mesh);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
  }
}

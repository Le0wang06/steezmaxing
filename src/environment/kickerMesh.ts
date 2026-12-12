// Draws the race course's kickers as snow: one small mesh per kicker, sampled from the same
// formula the physics ground uses (src/environment/kickers.ts) on top of the real terrain, so what the
// rider sees under the board is what it rides on. The terrain's own mesh is too coarse (one
// vertex per 13 to 19 m) to show a 9 m ramp, so the jump is a separate surface that rises out of
// the terrain along its edges (the bump is zero there) and stands a few centimetres above it.

import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshStandardMaterial } from 'three';
import { BIG_AIR } from './bigAir.ts';
import { KickerSet, kickerDelta, type Kicker, type KickerGround } from './kickers.ts';

/** Metres between mesh rows along the ramp and across the top, and along the tail. */
const RAMP_STEP_M = 0.75;
const TAIL_STEP_M = 1.5;
const ACROSS_STEP_M = 0.5;
/** The mesh floats this far above the surface it follows, metres (with a polygon offset on top). */
const LIFT_M = 0.03;
/** The ground's normal is taken over this much each way, like the terrain's own smoothed normal. */
const NORMAL_SPAN_M = 7.5;

export const KICKER_SNOW = new Color('#e8ecf3');
/** Big air: rows along the deck and landing, metres; the dye lines (blue, as parks spray them) and their half width. */
const BIG_STEP_M = 1;
const DYE = new Color('#1f5fd6');
const DYE_HALF_M = 0.22;
/** The mesh fades out where the bump is lower than this, so it melts into the terrain at its edges instead of ending in a seam, metres. */
const FADE_FROM_M = 0.02;
const FADE_TO_M = 0.4;

/**
 * A big air's dye lines, as u (metres from the ramp's start): the lip, the knuckle (where the deck rolls over),
 * and two lines across the landing where flights of 2 s and 3 s come down (or the steepest point, if a 3 s air
 * does not land soft there). Each is drawn as a band DYE_HALF_M either side.
 */
function dyeLines(k: Kicker): number[] {
  const p = k.bigAir;
  if (!p) return [];
  const out = [k.rampLen - DYE_HALF_M, k.rampLen + p.knuckleM];
  out.push(k.rampLen + (Number.isFinite(p.land2sM) ? p.land2sM : p.capM * 0.75));
  out.push(k.rampLen + (Number.isFinite(p.land3sM) ? p.land3sM : p.capM));
  return out;
}

/** The dye colour (as a factor on the snow colour) at (u, v), or null for plain snow. */
function dyeAt(k: Kicker, lines: readonly number[], u: number, v: number): Color | null {
  const p = k.bigAir;
  if (!p) {
    // The same cobalt dye used in the park marks the takeoff edge on small
    // jumps. Two narrow approach stripes converge toward the flat of the lip.
    const toLip = k.rampLen - u;
    if (toLip <= 0) return null;
    if (toLip <= 0.62) return DYE;
    const edge = k.halfWidth * (0.45 + 0.28 * toLip / k.rampLen);
    return Math.abs(Math.abs(v) - edge) <= 0.26 ? DYE : null;
  }
  // The lip band sits on the ramp side of the lip only, so the backside wall stays white.
  if (u >= k.rampLen - 2 * DYE_HALF_M - 1e-6 && u <= k.rampLen - 1e-3) return DYE;
  for (let i = 1; i < lines.length; i++) if (Math.abs(u - (lines[i] ?? 0)) <= DYE_HALF_M + 1e-6) return DYE;
  // Side lines along the edges of the top, from the knuckle to the steepest point of the landing.
  const edge = BIG_AIR.topShare * k.halfWidth;
  if (u >= k.rampLen + p.knuckleM && u <= k.rampLen + p.capM && Math.abs(Math.abs(v) - edge) < 0.26) return DYE;
  return null;
}

function rows(k: Kicker): number[] {
  if (k.bigAir) return bigAirRows(k);
  const out: number[] = [];
  for (let u = 0; u < k.rampLen - 1e-6; u += RAMP_STEP_M) out.push(u);
  // The lip is two rows a hair apart: the top of the ramp and the top of the step down behind it (the wall between
  // them is the backside), then the long tail.
  out.push(k.rampLen - 0.60, k.rampLen - 1e-3, k.rampLen);
  for (let u = k.rampLen + TAIL_STEP_M; u < k.rampLen + k.tailLen - 1e-6; u += TAIL_STEP_M) out.push(u);
  out.push(k.rampLen + k.tailLen);
  return out;
}

function bigAirRows(k: Kicker): number[] {
  const out: number[] = [];
  for (let u = 0; u < k.rampLen - 2 * DYE_HALF_M - 1e-6; u += RAMP_STEP_M) out.push(u);
  out.push(k.rampLen - 2 * DYE_HALF_M, k.rampLen - 1e-3, k.rampLen);
  for (let u = k.rampLen + BIG_STEP_M; u < k.rampLen + k.tailLen - 1e-6; u += BIG_STEP_M) out.push(u);
  out.push(k.rampLen + k.tailLen);
  // Crisp dye bands: a row at each edge of every band (and just outside it, so the colour does not smear into the snow).
  for (const line of dyeLines(k).slice(1)) out.push(line - DYE_HALF_M - 0.02, line - DYE_HALF_M, line + DYE_HALF_M, line + DYE_HALF_M + 0.02);
  return [...new Set(out.filter((u) => u >= 0 && u <= k.rampLen + k.tailLen))].sort((a, b) => a - b);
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
  // The kicker alone: the terrain's snow features are drawn by their own meshes.
  const only = new KickerSet([k], null);
  const positions = new Float32Array(us.length * vs.length * 3);
  const normals = new Float32Array(us.length * vs.length * 3);
  const colors = new Float32Array(us.length * vs.length * 4);
  let c = 0;
  const n = { x: 0, y: 1, z: 0 };
  const lines = dyeLines(k);
  let w = 0;
  for (const u of us) {
    for (const v of vs) {
      // u is measured from the ramp's start; the lip is at u = rampLen.
      const t = u - k.rampLen;
      const x = k.x + k.dirX * t - k.dirZ * v;
      const z = k.z + k.dirZ * t + k.dirX * v;
      const base = ground.heightAt(x, z);
      const delta = kickerDelta(k, x, z);
      const fade = Math.min(1, Math.max(0, (delta - FADE_FROM_M) / (FADE_TO_M - FADE_FROM_M)));
      const dye = dyeAt(k, lines, u, v);
      colors[c] = dye ? dye.r / KICKER_SNOW.r : 1;
      colors[c + 1] = dye ? dye.g / KICKER_SNOW.g : 1;
      colors[c + 2] = dye ? dye.b / KICKER_SNOW.b : 1;
      colors[c + 3] = fade * fade * (3 - 2 * fade);
      c += 4;
      positions[w] = x;
      positions[w + 1] = base + delta + LIFT_M;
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
  geometry.setAttribute('color', new BufferAttribute(colors, 4));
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
      vertexColors: true,
      transparent: true,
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

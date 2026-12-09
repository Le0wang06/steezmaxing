// Snow kickers on a race course: sculpted jumps the rider really launches off.
//
// A kicker is a smooth bump added to the real ground, defined by a formula, not by the
// terrain grid (the grid is 13 to 19 m per pixel, far too coarse for a 9 m ramp). The
// physics ground is the terrain plus `KickerSet.deltaAt`, so heights and normals are exact
// anywhere, and the renderer draws the same formula as a snow mesh on top of the terrain.
//
// Shape along the travel direction (u from the start of the ramp, lip at u = rampLen):
//   ramp   u in [0, rampLen]            rise = height * (u / rampLen)^3   (a ramp that curls up towards the lip)
//   lip    u = rampLen                  the ramp ends at its full height: the take-off
//   tail   u in [rampLen, + tailLen]    first a step down behind the lip (the backside), then a cosine
//                                       back to the ground, which makes the landing steeper than the
//                                       slope above it
// Across, a flat top with cosine sides (half width `halfWidth`, flat for `topShare` of it).
// Every part is non-negative, so the surface only ever stands above the terrain.
//
// Placement is a pure function of the course and the ground (no randomness): it looks along
// the line the autopilot rides for the spots where the real terrain suits a jump.

import { TERRAIN_FEATURES, type FeatureField } from './snowFeatures.ts';
import type { Course } from '../gameplay/course.ts';
import { ridePath } from '../physics/ridePath.ts';
import { BIG_AIR, buildProfile, dragAtAltitude, profileAt, profileLength, rampFor, type BigAirProfile } from './bigAir.ts';

export const KICKER = {
  /** Length of the curved ramp, metres. */
  rampLenM: 9,
  /** Length the bump takes to fall back to the ground after the lip, metres. */
  tailLenM: 38,
  /** Half the width of a kicker, metres. */
  halfWidthM: 5,
  /** Share of the half width that is flat across the top. */
  topShare: 0.6,
  /** Lip heights (m) by kicker number: a size rotation, so one course has small and big ones. */
  heightsM: [0.9, 1.05, 1.2, 1.0],
  /** The ramp's pitch at the lip may fall short of the approach slope by at most this, degrees. */
  leftOverDeg: 8,
  /** The backside: just past the lip the surface falls by this share of the lip height, over dropLenM metres (0: a vertical step). */
  dropShare: 0.45,
  dropLenM: 0,
  /** The landing window after the lip: at least this long, from landingFromM. */
  landingFromM: 10,
  landingLenM: 28,
  /** A rider taking off this far past the lip, or this close inside the footprint, took off from the kicker. */
  takeoffReachM: 10,
  /** How far a spot may be from the course line to count as inside its cleared corridor, metres. */
  corridorM: 19,
  /** Keep clear of every gate by this much along the line before the ramp and after the tail, metres. */
  gateClearBeforeM: 30,
  gateClearAfterM: 15,
  /** Kickers on one course, by its length: one per this many metres, between the min and the max. */
  perMetres: 1100,
  minCount: 2,
  maxCount: 4,
  /** Never closer than this between two lips, along the line, metres. */
  minSpacingM: 300,
  /** The first lip is at least this far down the line (the rider needs speed) and the last this far above the finish. */
  firstLipM: 280,
  lastClearM: 200,
} as const;

/** A kicker, or the course's one big-air jump (src/environment/bigAir.ts). */
export type KickerKind = 'kicker' | 'bigAir';

/** One kicker: the lip centre on the natural ground and the way it faces. */
export interface Kicker {
  readonly index: number;
  /** Lip centre, world metres; y is the natural ground there. */
  readonly x: number;
  readonly z: number;
  readonly y: number;
  /** Unit horizontal direction of travel over the ramp. */
  readonly dirX: number;
  readonly dirZ: number;
  /** Distance along the course line of the lip. */
  readonly s: number;
  readonly rampLen: number;
  readonly height: number;
  readonly tailLen: number;
  readonly halfWidth: number;
  /** Natural slope in the 30 m before the ramp, and the slope over the landing window with the kicker, degrees. */
  readonly approachDeg: number;
  readonly landingDeg: number;
  /** Placement tier (0 = every rule met in full, up to 2 = relaxed). */
  readonly tier: number;
  /** What it is; absent means 'kicker'. Other systems tell the big air apart with `kickerKind`. */
  readonly kind?: KickerKind;
  /** A big air's deck, knuckle, landing and run-out behind the lip (only on kind 'bigAir'). */
  readonly bigAir?: BigAirProfile;
}

/** The kind of a kicker ('kicker' when it does not say). */
export function kickerKind(k: Kicker): KickerKind {
  return k.kind ?? 'kicker';
}

/** Ground the placement may ask about. With `normalAt` (the terrain's smoothed normal, which the physics tilts) a big air's lip is pitched exactly. */
export interface KickerGround {
  heightAt(x: number, z: number): number;
  normalAt?(x: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number };
}

/** Trees the placement must keep out of a footprint. */
export interface KickerSite {
  blocked(x: number, z: number, radius: number): boolean;
}

const smooth = (a: number): number => 0.5 * (1 + Math.cos(Math.PI * a));

/** The ramp's height and slope at u, and the tail's, before the lip is rounded. */
function rampAt(k: Kicker, u: number): { y: number; m: number } {
  // A cubic: the ramp curls up harder the nearer the lip, so the ground stays pressed to a fast rider until the lip itself.
  const t = u / k.rampLen;
  return { y: k.height * t * t * t, m: (3 * k.height * t * t) / k.rampLen };
}

function tailAt(k: Kicker, u: number): { y: number; m: number } {
  const x = u - k.rampLen;
  // Just past the lip the surface drops away in a step (the backside), so any rider carrying the ramp's
  // direction leaves the snow in the very step that crosses the lip, whatever the phase of that step; then it
  // eases down to the ground over the rest of the tail.
  if (x < KICKER.dropLenM) return { y: k.height * (1 - KICKER.dropShare * (x / KICKER.dropLenM)), m: (-k.height * KICKER.dropShare) / KICKER.dropLenM };
  const y0 = k.height * (1 - KICKER.dropShare);
  const len = k.tailLen - KICKER.dropLenM;
  const t = (x - KICKER.dropLenM) / len;
  return { y: y0 * smooth(t), m: (-y0 * Math.PI * Math.sin(Math.PI * t)) / (2 * len) };
}

/** The bump along the travel direction at u metres from the start of the ramp: its height and slope. */
function profile(k: Kicker, u: number): { y: number; m: number } {
  if (u <= 0 || u >= k.rampLen + k.tailLen) return { y: 0, m: 0 };
  if (k.bigAir) {
    // A big air: a parabola up to the lip (constant curvature, the lip pitched at BIG_AIR.takeoffDeg), then the built profile.
    if (u < k.rampLen) {
      const t = u / k.rampLen;
      return { y: k.height * t * t, m: (2 * k.height * t) / k.rampLen };
    }
    const p = profileAt(k.bigAir, u - k.rampLen);
    return { y: p.build, m: p.slope };
  }
  // A sharp lip: the ramp's slope turns into the tail's in one step. The physics decides to leave the snow
  // from the surface under the rider and a few metres ahead, so a rounded lip would hide the edge from it.
  return u < k.rampLen ? rampAt(k, u) : tailAt(k, u);
}

/** Height of the bump along the travel direction, u metres from the start of the ramp. */
export function kickerRise(k: Kicker, u: number): number {
  return profile(k, u).y;
}

/** Slope of the bump along the travel direction (metres per metre). */
export function kickerRiseSlope(k: Kicker, u: number): number {
  return profile(k, u).m;
}

const topShareOf = (k: Kicker): number => (k.bigAir ? BIG_AIR.topShare : KICKER.topShare);

/** Across the kicker: 1 on the top, easing to 0 at the half width. */
export function kickerAcross(k: Kicker, v: number): number {
  const a = Math.abs(v) / k.halfWidth;
  const top = topShareOf(k);
  if (a <= top) return 1;
  if (a >= 1) return 0;
  return smooth((a - top) / (1 - top));
}

function acrossSlope(k: Kicker, v: number): number {
  const a = Math.abs(v) / k.halfWidth;
  const top = topShareOf(k);
  if (a <= top || a >= 1) return 0;
  const w = (a - top) / (1 - top);
  return ((-0.5 * Math.PI * Math.sin(Math.PI * w)) / ((1 - top) * k.halfWidth)) * Math.sign(v);
}

/** Position of a world point in a kicker's frame: u along the travel direction from the ramp's start, v to the right of it. */
export function kickerFrame(k: Kicker, x: number, z: number): { u: number; v: number } {
  const dx = x - k.x;
  const dz = z - k.z;
  return { u: dx * k.dirX + dz * k.dirZ + k.rampLen, v: -dx * k.dirZ + dz * k.dirX };
}

/** Metres the kicker adds to the ground at (x, z). */
export function kickerDelta(k: Kicker, x: number, z: number): number {
  const { u, v } = kickerFrame(k, x, z);
  if (u <= 0 || u >= k.rampLen + k.tailLen || Math.abs(v) >= k.halfWidth) return 0;
  return kickerRise(k, u) * kickerAcross(k, v);
}

/** The kickers of one course, with the queries the physics and the renderer ask. */
export class KickerSet {
  readonly list: readonly Kicker[];
  private readonly reach: number;
  /**
   * The off-piste snow features of the streamed terrain (rollers, lips, cornices, moguls): part of the ground
   * every set rides, so free ride and races alike get them. Not in `list`: the course logic and the autopilot
   * only see the course's kickers. Null for a set that is only its kickers (a kicker's own mesh).
   */
  private readonly terrain: FeatureField | null;

  constructor(list: readonly Kicker[], terrain: FeatureField | null = TERRAIN_FEATURES) {
    this.list = list;
    this.terrain = terrain;
    this.reach = list.reduce((r, k) => Math.max(r, k.rampLen + k.tailLen + k.halfWidth + 2), KICKER.rampLenM + KICKER.tailLenM + KICKER.halfWidthM + 2);
  }

  /** The course's big air, or null. */
  get bigAir(): Kicker | null {
    return this.list.find((k) => k.bigAir) ?? null;
  }

  get count(): number {
    return this.list.length;
  }

  /** Metres of snow the kickers add to the ground at (x, z). */
  deltaAt(x: number, z: number): number {
    let sum = this.terrain ? this.terrain.deltaAt(x, z) : 0;
    for (const k of this.list) {
      if (Math.abs(x - k.x) > this.reach || Math.abs(z - k.z) > this.reach) continue;
      sum += kickerDelta(k, x, z);
    }
    return sum;
  }

  /**
   * True where the ground's normal is read from the exact surface and not the smoothed one: around a kicker
   * (from `reachBefore` metres before its ramp, which is as far ahead as the physics looks, to just past its tail).
   * The smoothed normal is a few degrees off the real surface, and the take-off test at the lip compares the two.
   */
  inZone(x: number, z: number): boolean {
    for (const k of this.list) {
      if (Math.abs(x - k.x) > this.reach + 8 || Math.abs(z - k.z) > this.reach + 8) continue;
      const { u, v } = kickerFrame(k, x, z);
      if (u >= -ZONE_BEFORE_M && u <= k.rampLen + k.tailLen + 4 && Math.abs(v) <= k.halfWidth + 4) return true;
    }
    return false;
  }

  /** Tilts a unit surface normal (y up) by the kickers' slope at (x, z), in place. */
  tiltNormal(x: number, z: number, n: { x: number; y: number; z: number }): void {
    // Snow features never overlap a course's kickers (corridors clear them), so the two tilts simply add.
    this.terrain?.tiltNormal(x, z, n);
    let gx = 0;
    let gz = 0;
    for (const k of this.list) {
      if (Math.abs(x - k.x) > this.reach || Math.abs(z - k.z) > this.reach) continue;
      const { u, v } = kickerFrame(k, x, z);
      if (u <= 0 || u >= k.rampLen + k.tailLen || Math.abs(v) >= k.halfWidth) continue;
      if (k.bigAir && u >= k.rampLen) {
        bigAirNormal(k, k.bigAir, u - k.rampLen, v, n);
        return;
      }
      const f = kickerRise(k, u);
      const g = kickerAcross(k, v);
      const du = kickerRiseSlope(k, u) * g;
      const dv = f * acrossSlope(k, v);
      // u grows along (dirX, dirZ); v along (-dirZ, dirX).
      gx += du * k.dirX - dv * k.dirZ;
      gz += du * k.dirZ + dv * k.dirX;
    }
    if (gx === 0 && gz === 0) return;
    // n = (-dh/dx, 1, -dh/dz) / len: add the bump's gradient to the ground's.
    const ny = Math.max(n.y, 1e-4);
    const hx = -n.x / ny + gx;
    const hz = -n.z / ny + gz;
    const len = Math.hypot(hx, 1, hz);
    n.x = -hx / len;
    n.y = 1 / len;
    n.z = -hz / len;
  }

  /**
   * The kicker a rider at (x, z) took off from, or null: inside the footprint from the ramp's start
   * to `takeoffReachM` past the lip.
   */
  takeoffAt(x: number, z: number): Kicker | null {
    for (const k of this.list) {
      if (Math.abs(x - k.x) > this.reach || Math.abs(z - k.z) > this.reach) continue;
      const { u, v } = kickerFrame(k, x, z);
      if (u >= 0 && u <= k.rampLen + KICKER.takeoffReachM && Math.abs(v) <= k.halfWidth + 1) return k;
    }
    return null;
  }

  /** The next kicker ahead of (x, z) whose ramp starts within `within` metres, or null (kickers already behind are skipped). */
  ahead(x: number, z: number, within: number): { kicker: Kicker; u: number; v: number } | null {
    let best: { kicker: Kicker; u: number; v: number } | null = null;
    for (const k of this.list) {
      const { u, v } = kickerFrame(k, x, z);
      // The rider is "before" the ramp at u < 0, and on it up to the lip plus its reach.
      if (u > k.rampLen + KICKER.takeoffReachM || u < -within) continue;
      if (Math.abs(v) > 30) continue;
      if (!best || u > best.u) best = { kicker: k, u, v };
    }
    return best;
  }
}

/**
 * The normal behind a big air's lip. The built surface is the design (heights relative to the lip), so along the axis
 * its slope is the profile's own, not the terrain's smoothed slope plus a bump: on the top that slope replaces the
 * terrain's along the axis, fading back to the terrain's where the snow thins out to the sides and at the run-out.
 */
function bigAirNormal(k: Kicker, p: BigAirProfile, u: number, v: number, n: { x: number; y: number; z: number }): void {
  const at = profileAt(p, u);
  const a = kickerAcross(k, v);
  const ny = Math.max(n.y, 1e-4);
  const hx = -n.x / ny;
  const hz = -n.z / ny;
  const along = hx * k.dirX + hz * k.dirZ;
  const across = -hx * k.dirZ + hz * k.dirX;
  const w = a * Math.min(1, at.build);
  // Where the snow is thin the terrain's slope plus the bump's; where it is built up, the design's slope.
  const bump = (profileAt(p, u + 0.25).build - profileAt(p, Math.max(0, u - 0.25)).build) / (u >= 0.25 ? 0.5 : 0.25 + u);
  const du = (1 - w) * (along + bump * a) + w * at.slope;
  const dv = across + at.build * acrossSlope(k, v);
  const ex = du * k.dirX - dv * k.dirZ;
  const ez = du * k.dirZ + dv * k.dirX;
  const len = Math.hypot(ex, 1, ez);
  n.x = -ex / len;
  n.y = 1 / len;
  n.z = -ez / len;
}

/** The exact-normal zone starts this far before a kicker's ramp (the physics looks up to about 7 m ahead of the rider), metres. */
const ZONE_BEFORE_M = 10;

export const NO_KICKERS = new KickerSet([]);

// ---------------------------------------------------------------------------------------------
// Placement.

interface Tier {
  readonly approachMin: number;
  readonly approachMax: number;
  /** The landing must be steeper than the approach by at least this (degrees). */
  readonly steeper: number;
  readonly landingMax: number;
  /** The steepest-to-flattest 4 m piece of the landing window must still fall at least this (degrees). */
  readonly minPiece: number;
  readonly crossMaxDeg: number;
  /** Largest deviation of the approach from a straight line, metres. */
  readonly roughM: number;
}

const TIERS: readonly Tier[] = [
  { approachMin: 12, approachMax: 28, steeper: 1.5, landingMax: 38, minPiece: 5, crossMaxDeg: 14, roughM: 1.2 },
  { approachMin: 9, approachMax: 32, steeper: 0.5, landingMax: 40, minPiece: 3, crossMaxDeg: 18, roughM: 2.0 },
  { approachMin: 7, approachMax: 34, steeper: -1, landingMax: 42, minPiece: 1, crossMaxDeg: 22, roughM: 3.0 },
];

const DEG = Math.PI / 180;

interface Candidate {
  readonly kicker: Kicker;
  readonly score: number;
}

/** Position and direction of the ridden path at distance s along the line. */
function pathFrame(course: Course, path: ReadonlyArray<{ x: number; z: number }>, s: number): { x: number; z: number; dx: number; dz: number } | null {
  const line = course.line;
  let lo = 0;
  let hi = line.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((line[mid]?.s ?? 0) <= s) lo = mid;
    else hi = mid;
  }
  const at = (sAt: number): { x: number; z: number } | null => {
    let a = 0;
    let b = line.length - 1;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      if ((line[mid]?.s ?? 0) <= sAt) a = mid;
      else b = mid;
    }
    const pa = path[a];
    const pb = path[b];
    const la = line[a];
    const lb = line[b];
    if (!pa || !pb || !la || !lb) return null;
    const t = lb.s > la.s ? Math.min(1, Math.max(0, (sAt - la.s) / (lb.s - la.s))) : 0;
    return { x: pa.x + (pb.x - pa.x) * t, z: pa.z + (pb.z - pa.z) * t };
  };
  const p = at(s);
  const a = at(s - 14);
  const b = at(s + 14);
  if (!p || !a || !b) return null;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return null;
  return { x: p.x, z: p.z, dx: dx / len, dz: dz / len };
}

/** Distance from (x, z) to the course line, looking only at line points near distance s. */
function distanceToLine(course: Course, s: number, x: number, z: number): number {
  let best = Infinity;
  for (const p of course.line) {
    if (p.s < s - 200) continue;
    if (p.s > s + 200) break;
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < best) best = d;
  }
  return best;
}

/** True when the footprint of a kicker (ramp, lip and tail, with a margin) is free of trees and inside the cleared corridor. */
function footprintClear(course: Course, site: KickerSite | null, k: Kicker): boolean {
  const step = 3;
  const u0 = -k.rampLen - 2;
  const u1 = k.tailLen + 5;
  const w = k.halfWidth + 2;
  for (let t = u0; t <= u1; t += step) {
    for (let v = -w; v <= w + 0.01; v += w / 2) {
      const x = k.x + k.dirX * t - k.dirZ * v;
      const z = k.z + k.dirZ * t + k.dirX * v;
      if (distanceToLine(course, k.s, x, z) > KICKER.corridorM) return false;
      if (site?.blocked(x, z, 1.5)) return false;
    }
  }
  return true;
}

function evaluate(
  course: Course,
  ground: KickerGround,
  site: KickerSite | null,
  s: number,
  frame: { x: number; z: number; dx: number; dz: number },
  index: number,
  tierNo: number,
): Candidate | null {
  const tier = TIERS[tierNo];
  if (!tier) return null;
  const { x, z, dx, dz } = frame;
  const at = (t: number, v = 0): number => ground.heightAt(x + dx * t - dz * v, z + dz * t + dx * v);
  const lipY = at(0);
  if (!(lipY > 2)) return null;
  const rampStart = -KICKER.rampLenM;
  // Approach: the natural slope over the 30 m before the ramp.
  const approach = Math.atan((at(rampStart - 30) - at(rampStart)) / 30) / DEG;
  if (approach < tier.approachMin || approach > tier.approachMax) return null;
  let rough = 0;
  for (let t = rampStart - 30; t <= 0; t += 3) {
    const line = at(rampStart - 30) + ((at(0) - at(rampStart - 30)) * (t - (rampStart - 30))) / (0 - (rampStart - 30));
    rough = Math.max(rough, Math.abs(at(t) - line));
  }
  if (rough > tier.roughM) return null;
  // Across the footprint: no big sideways tilt where the rider takes off and lands.
  let cross = 0;
  for (const t of [-6, 0, 12, 24]) cross = Math.max(cross, Math.abs(Math.atan((at(t, 5) - at(t, -5)) / 10) / DEG));
  if (cross > tier.crossMaxDeg) return null;

  // Flatter ground gets a bigger kicker, steeper ground a smaller one, but never one whose ramp turns the rider up by
  // less than the slope falls (the ramp must lift the line of travel to within a few degrees of level, or the rider
  // just follows the ground over the lip).
  const sizeScale = Math.max(0.85, Math.min(1, 1 - (approach - 20) * 0.025));
  const lifts = (KICKER.rampLenM * Math.tan(Math.max(0, approach - KICKER.leftOverDeg) * DEG)) / 3;
  const height = Math.max((KICKER.heightsM[index % KICKER.heightsM.length] ?? 1.2) * sizeScale, lifts);
  const kicker: Kicker = {
    index,
    x,
    z,
    y: lipY,
    dirX: dx,
    dirZ: dz,
    s,
    rampLen: KICKER.rampLenM,
    height,
    tailLen: KICKER.tailLenM,
    halfWidth: KICKER.halfWidthM,
    approachDeg: approach,
    landingDeg: 0,
    tier: tierNo,
  };
  // Landing window with the kicker in place: steeper than the approach, falling all the way, not too steep.
  const withBump = (t: number): number => at(t) + kickerDelta(kicker, x + dx * t, z + dz * t);
  const l0 = KICKER.landingFromM;
  const l1 = l0 + KICKER.landingLenM;
  const landing = Math.atan((withBump(l0) - withBump(l1)) / KICKER.landingLenM) / DEG;
  if (landing < approach + tier.steeper || landing > tier.landingMax) return null;
  for (let t = l0 - 4; t + 4 <= l1 + 8; t += 4) {
    const piece = Math.atan((withBump(t) - withBump(t + 4)) / 4) / DEG;
    if (piece < tier.minPiece || piece > tier.landingMax + 6) return null;
  }
  if (!footprintClear(course, site, kicker)) return null;
  const score = -Math.abs(approach - 20) * 0.4 - rough * 0.5 - cross * 0.05 + Math.min(landing - approach, 5) * 0.3 - tierNo * 100;
  return { kicker: { ...kicker, landingDeg: landing }, score };
}

/** Natural slope (deg) over the 30 m before a ramp of length `ramp`, how far the approach strays from a straight line, and the worst tilt across. */
function siteShape(at: (t: number, v?: number) => number, ramp: number): { approach: number; rough: number; cross: number } {
  const from = -ramp - 30;
  const approach = Math.atan((at(from) - at(-ramp)) / 30) / DEG;
  let rough = 0;
  for (let t = from; t <= 0; t += 3) {
    const line = at(from) + ((at(0) - at(from)) * (t - from)) / -from;
    rough = Math.max(rough, Math.abs(at(t) - line));
  }
  let cross = 0;
  for (const t of [-6, 0, 12, 24, 40]) cross = Math.max(cross, Math.abs(Math.atan((at(t, 5) - at(t, -5)) / 10) / DEG));
  return { approach, rough, cross };
}

/**
 * A big air with its lip at s, or null where the ground does not allow one. The lip is pitched at
 * BIG_AIR.takeoffDeg over the terrain's own smoothed slope there (what the physics tilts), the designed landing
 * is laid behind it and blended into the real ground, and the flights over what was built must give at least
 * BIG_AIR.minAirS of soft air.
 */
function evaluateBigAir(
  course: Course,
  ground: KickerGround,
  site: KickerSite | null,
  s: number,
  frame: { x: number; z: number; dx: number; dz: number },
): Candidate | null {
  const { x, z, dx, dz } = frame;
  const at = (t: number, v = 0): number => ground.heightAt(x + dx * t - dz * v, z + dz * t + dx * v);
  const lipGround = at(0);
  if (!(lipGround > 2)) return null;
  const shape = siteShape(at, 10);
  if (shape.approach < BIG_AIR.approachMinDeg || shape.approach > BIG_AIR.approachMaxDeg) return null;
  if (shape.rough > BIG_AIR.roughM || shape.cross > BIG_AIR.crossMaxDeg) return null;
  // The terrain's slope along the axis at the lip, as the physics reads it (the smoothed normal), or from the heights.
  let pitch: number;
  if (ground.normalAt) {
    const n = ground.normalAt(x - dx * 0.3, z - dz * 0.3, { x: 0, y: 1, z: 0 });
    pitch = -(n.x * dx + n.z * dz) / Math.max(1e-6, n.y);
  } else {
    pitch = (at(7.5) - at(-7.5)) / 15;
  }
  const ramp = rampFor(pitch);
  if (!ramp) return null;
  const lipY = lipGround + ramp.height;
  const profile = buildProfile(lipY, BIG_AIR.takeoffDeg, (u) => at(u), dragAtAltitude(lipY));
  if (!profile || profile.designAir < BIG_AIR.minAirS || profile.designSpeed > BIG_AIR.maxDesignMps) return null;
  const tailLen = profileLength(profile);
  const span0 = s - ramp.length - BIG_AIR.gateClearBeforeM;
  const span1 = s + tailLen + BIG_AIR.gateClearAfterM;
  if (course.gates.some((g) => g.s >= span0 && g.s <= span1)) return null;
  if (s + tailLen > course.length - 60) return null;
  const kicker: Kicker = {
    index: 0,
    x,
    z,
    y: lipGround,
    dirX: dx,
    dirZ: dz,
    s,
    rampLen: ramp.length,
    height: ramp.height,
    tailLen,
    halfWidth: BIG_AIR.halfWidthM,
    approachDeg: shape.approach,
    landingDeg: BIG_AIR.landingMaxDeg,
    tier: 0,
    kind: 'bigAir',
    bigAir: profile,
  };
  if (!footprintClear(course, site, kicker)) return null;
  // Best: about 2.5 s of air, the least snow to build, a straight approach.
  const score = -Math.abs(profile.designAir - 2.5) * 4 - profile.maxBuild * 0.5 - shape.rough - shape.cross * 0.05;
  return { kicker, score };
}

/** The course's one big air: the best site along the line (a lip every 10 m), or null where none fits. */
export function placeBigAir(course: Course, ground: KickerGround, site: KickerSite | null = null): Kicker | null {
  const path = ridePath(course);
  let best: Candidate | null = null;
  for (let s = KICKER.firstLipM; s <= course.length - KICKER.lastClearM; s += 10) {
    const frame = pathFrame(course, path, s);
    if (!frame) continue;
    const c = evaluateBigAir(course, ground, site, s, frame);
    if (c && (!best || c.score > best.score)) best = c;
  }
  return best?.kicker ?? null;
}

/**
 * Places the kickers of a course: two to four, spread down its length, each on the ridden line
 * between two gates where the real ground allows a jump (a moderate slope, a clear landing at
 * least 25 m long that is steeper than the slope above it, no trees, inside the cleared corridor).
 * Deterministic: the same course and ground always give the same kickers.
 */
export function placeKickers(course: Course, ground: KickerGround, site: KickerSite | null = null): KickerSet {
  const path = ridePath(course);
  const from = KICKER.firstLipM;
  const to = course.length - KICKER.lastClearM;
  if (to - from < 200) return NO_KICKERS;
  const want = Math.max(KICKER.minCount, Math.min(KICKER.maxCount, Math.floor(course.length / KICKER.perMetres)));
  // The big air first (it needs the most of the ground); the kickers keep their spacing from it.
  const big = placeBigAir(course, ground, site);

  // Candidate lips every 10 m that leave every gate clear, each scored at the loosest tier it passes.
  const found: Array<Candidate & { tier: number }> = [];
  for (let s = from; s <= to; s += 10) {
    const span0 = s - KICKER.rampLenM - KICKER.gateClearBeforeM;
    const span1 = s + KICKER.tailLenM + KICKER.gateClearAfterM;
    if (course.gates.some((g) => g.s >= span0 && g.s <= span1)) continue;
    if (big && Math.abs(s - big.s) < KICKER.minSpacingM) continue;
    const frame = pathFrame(course, path, s);
    if (!frame) continue;
    for (let t = 0; t < TIERS.length; t++) {
      const c = evaluate(course, ground, site, s, frame, 0, t);
      if (c) {
        found.push({ ...c, tier: t });
        break;
      }
    }
  }
  if (found.length === 0) return big ? new KickerSet([big]) : NO_KICKERS;

  const chosen: Array<Candidate & { tier: number }> = [];
  const spaced = (c: Candidate): boolean => chosen.every((o) => Math.abs(o.kicker.s - c.kicker.s) >= KICKER.minSpacingM);
  const slotOf = (s: number): number => Math.min(want - 1, Math.floor(((s - from) / (to - from)) * want));
  const best = (list: Array<Candidate & { tier: number }>): (Candidate & { tier: number }) | null =>
    list.reduce<(Candidate & { tier: number }) | null>((a, c) => (!a || c.score > a.score || (c.score === a.score && c.kicker.s < a.kicker.s) ? c : a), null);
  // One per stretch of the course first (the best tier available in it), then the best of what is left.
  for (let slot = 0; slot < want; slot++) {
    const pick = best(found.filter((c) => slotOf(c.kicker.s) === slot && spaced(c)));
    if (pick) chosen.push(pick);
  }
  while (chosen.length < want) {
    const pick = best(found.filter((c) => !chosen.includes(c) && spaced(c)));
    if (!pick) break;
    chosen.push(pick);
  }
  chosen.sort((a, b) => a.kicker.s - b.kicker.s);

  // Give each kicker its size by its number among the kickers; the size changes the ramp height, so
  // the landing is re-checked and a size that no longer fits falls back to the smallest.
  const sized: Kicker[] = [];
  for (const c of chosen) {
    const index = sized.length;
    const frame = pathFrame(course, path, c.kicker.s);
    const again = frame ? evaluate(course, ground, site, c.kicker.s, frame, index, c.kicker.tier) : null;
    sized.push(again?.kicker ?? { ...c.kicker, index, height: c.kicker.height });
  }
  // Then number them all, the big air included, in order along the course.
  const all = big ? [...sized, big] : sized;
  all.sort((a, b) => a.s - b.s);
  return new KickerSet(all.map((k, index) => ({ ...k, index })));
}

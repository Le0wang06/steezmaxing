// Playable trails: groomed routes from the start down to the base, pressed into the real ground.
//
// A trail is laid in three steps, all deterministic and pure (no three.js):
//   1. route: a walker leaves the start and, every 10 m, picks the heading whose next 30 m comes
//      closest to the trail class's target gradient, with a cost for turning, for side hill, for rock
//      and for heading away from the next waypoint (if the plan has any). It turns at most 11 degrees
//      per step (radius about 50 m), so the line flows: too steep and it traverses, too flat and it
//      points down the fall line. It stops at the base (no more fall within reach), at the edge of the
//      loaded ground, or at the class's length limit.
//   2. smooth: the walked line is averaged and resampled every 4 m.
//   3. groom: along the line, the groomed height is the natural profile smoothed along the run (a
//      Gaussian of TRAIL_SMOOTH_M), never cut or filled by more than TRAIL_CUT_M; the cross slope is
//      part of the natural side hill plus a bank into each turn sized for the class's design speed
//      (v^2 / gR, at most TRAIL_MAX_BANK_DEG), so the turns are berms.
// The result is a ShapeLine (src/terrain/shape.ts) the terrain applies to the height samples
// themselves, so the physics, the drawn ground and the bakes all carry the same trail.
//
// The classes' gradient bands come from Whistler's mapped pistes measured on the game's own ground
// (tools/terrain/piste-gradients.ts, 2026-12-09): easy p25-p75 4.9-11.5 degrees (median 7.9),
// intermediate 8.2-16.6 (12.6), advanced 10.6-23.3 (17.5), expert 16.2-29.0 (23.9).

import { SHAPE_STRIDE, type ShapeLine, type TerrainShape } from '../terrain/shape.ts';

export type TrailClass = 'green' | 'blue' | 'black' | 'expert';

export interface TrailClassSpec {
  /** Gradient the route aims for, and the band it is happy in (degrees). */
  readonly targetDeg: number;
  readonly minDeg: number;
  readonly maxDeg: number;
  /** Groomed half width and the blend beyond it (metres). */
  readonly halfWidth: number;
  readonly blendM: number;
  /** Speed the berms are banked for (m/s). */
  readonly designSpeed: number;
  /** Longest route (metres). */
  readonly maxLengthM: number;
}

export const TRAIL_CLASSES: Readonly<Record<TrailClass, TrailClassSpec>> = {
  green: { targetDeg: 8, minDeg: 4.9, maxDeg: 11.5, halfWidth: 16, blendM: 16, designSpeed: 11, maxLengthM: 7000 },
  blue: { targetDeg: 12.5, minDeg: 8.2, maxDeg: 16.6, halfWidth: 14, blendM: 16, designSpeed: 15, maxLengthM: 6500 },
  black: { targetDeg: 17.5, minDeg: 10.6, maxDeg: 23.3, halfWidth: 12, blendM: 14, designSpeed: 20, maxLengthM: 6000 },
  expert: { targetDeg: 24, minDeg: 16.2, maxDeg: 29, halfWidth: 9, blendM: 12, designSpeed: 18, maxLengthM: 5000 },
};

/** Walker step and look-ahead (metres), largest turn per step (degrees). */
const STEP_M = 10;
const LOOK_M = 30;
const MAX_TURN_DEG = 11;
/** Cost per radian of heading away from the next waypoint. */
const VIA_PULL = 2.2;
/** Resampled point spacing (metres). */
export const TRAIL_POINT_M = 4;
/** Groomed profile: smoothing along the run, and the most it cuts or fills (metres). */
export const TRAIL_SMOOTH_M = 22;
export const TRAIL_CUT_M = 2.2;
/** Smooth-and-hold passes for a run with its own cut (plan.cutM), and the last rounding over this (m). */
export const TRAIL_GROOM_PASSES = 4;
const TRAIL_ROUND_M = 10;
/** Steepest side slope where a cut or fill meets the natural ground (degrees), and the widest blend that allows (m). */
const TRAIL_SIDE_DEG = 22;
const TRAIL_MAX_BLEND_M = 48;
/** Most bank in a turn, and the share of the natural side hill the groomer leaves. */
export const TRAIL_MAX_BANK_DEG = 12;
const SIDE_HILL_KEEP = 0.35;
/** The trail fades in between these distances from its start (the rider's start spot is never moved). */
export const TRAIL_FADE_IN_M: readonly [number, number] = [25, 70];
const FADE_OUT_M = 40;
/** Ground steeper than this (normal y below cos 42 degrees) is rock to the walker. */
const ROCK_SLOPE = Math.tan((42 * Math.PI) / 180);
const G = 9.81;

export interface TrailGround {
  heightAt(x: number, z: number): number;
  contains(x: number, z: number, margin: number): boolean;
}

export interface TrailPlan {
  readonly name: string;
  readonly cls: TrailClass;
  /** Waypoints the route steers through in order (x, z metres); none: straight down to the base. */
  readonly via?: ReadonlyArray<readonly [number, number]>;
  /** A glade: a narrow cleared lane through the forest instead of a wide groomed run (left natural). */
  readonly glade?: boolean;
  /** Freeride: marked but left natural (no grooming, no clearing beyond the lane). */
  readonly natural?: boolean;
  /** The terrain park is laid on this run (park.ts). */
  readonly park?: boolean;
  /** Overrides of the class's numbers. */
  readonly halfWidth?: number;
  readonly targetDeg?: number;
  /** First heading (radians, atan2(dz, dx)); defaults to the fall line at the start. */
  readonly heading?: number;
  /** A designed centre line (x, z) used as it is instead of a walked route (the bench course, a mapped run). */
  readonly fixed?: ReadonlyArray<readonly [number, number]>;
  /** Most the groomer cuts or fills on this run (m); default TRAIL_CUT_M, with one smoothing pass. */
  readonly cutM?: number;
  /** Whether a jump line may go down this run (default: every groomed run; park.ts). */
  readonly jumps?: boolean;
  /** The OpenStreetMap ways a mapped run follows (src/terrain/realRuns.ts). */
  readonly osm?: readonly number[];
  /** Metres of the fixed line before the mapped run begins (the lead-in from the rider's start). */
  readonly leadInM?: number;
  /**
   * A spot the trail must not reshape (the rider's start, for a run that does not leave from it): its shape fades
   * out from `m` metres beyond its reach of the spot to nothing within its reach.
   */
  readonly keepClear?: { readonly x: number; readonly z: number; readonly m: number };
}

export interface Trail {
  readonly name: string;
  readonly cls: TrailClass;
  readonly glade: boolean;
  readonly park: boolean;
  /** False for glades and freeride lines: their ground is left as it is. */
  readonly groomed: boolean;
  /** A jump line may go down it (park.ts). */
  readonly jumps: boolean;
  /** The OpenStreetMap ways it follows; empty for a generated line. */
  readonly osm: readonly number[];
  /** Metres from its first point to where the mapped run begins (0 unless it has a lead-in). */
  readonly leadInM: number;
  /** Centre line every TRAIL_POINT_M metres. */
  readonly points: ReadonlyArray<{ x: number; z: number }>;
  /** Natural and groomed height at each point (metres). */
  readonly natural: Float32Array;
  readonly surface: Float32Array;
  /** Groomed cross slope at each point (rise per metre to the right of travel). */
  readonly cross: Float32Array;
  readonly shape: ShapeLine;
  readonly lengthM: number;
  readonly dropM: number;
  /** Groomed gradient along the run over 40 m steps (degrees): median and 90th percentile. */
  readonly medianDeg: number;
  readonly p90Deg: number;
}

const DEG = Math.PI / 180;

function slopeAt(g: TrailGround, x: number, z: number): number {
  const e = 6;
  return Math.hypot(g.heightAt(x + e, z) - g.heightAt(x - e, z), g.heightAt(x, z + e) - g.heightAt(x, z - e)) / (2 * e);
}

/** Heading of steepest descent at (x, z), radians atan2(dz, dx). */
export function fallHeading(g: TrailGround, x: number, z: number): number {
  const e = 15;
  const gx = (g.heightAt(x + e, z) - g.heightAt(x - e, z)) / (2 * e);
  const gz = (g.heightAt(x, z + e) - g.heightAt(x, z - e)) / (2 * e);
  return Math.atan2(-gz, -gx);
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Step 1: the walked route from (x, z), points STEP_M apart. */
export function walkRoute(g: TrailGround, x0: number, z0: number, plan: TrailPlan, edgeMargin = 90): Array<{ x: number; z: number }> {
  const spec = TRAIL_CLASSES[plan.cls];
  const target = Math.tan((plan.targetDeg ?? spec.targetDeg) * DEG);
  const lo = Math.tan(spec.minDeg * DEG);
  const hi = Math.tan(spec.maxDeg * DEG);
  const via = plan.via ?? [];
  let next = 0;
  let x = x0;
  let z = z0;
  let heading = plan.heading ?? fallHeading(g, x, z);
  const out = [{ x, z }];
  let flatSteps = 0;
  let since = 0;
  let budget = -1;
  for (let walked = 0; walked < spec.maxLengthM; walked += STEP_M) {
    // A waypoint is reached within 70 m, passed (behind the rider within 300 m), or given up on once
    // the walk towards it has run well past its straight-line distance (the ground will not lead there).
    while (next < via.length) {
      const w = via[next];
      if (!w) break;
      const d = Math.hypot(w[0] - x, w[1] - z);
      if (budget < 0) budget = 1.6 * d + 200;
      const behind = Math.abs(wrap(Math.atan2(w[1] - z, w[0] - x) - heading)) > 1.75;
      if (d > 70 && !(behind && d < 300) && walked - since < budget) break;
      next++;
      since = walked;
      budget = -1;
    }
    const w = via[next];
    const toward = w ? Math.atan2(w[1] - z, w[0] - x) : null;
    const h0 = g.heightAt(x, z);
    let best = Infinity;
    let bestHeading = heading;
    let bestFall = 0;
    for (let k = -MAX_TURN_DEG; k <= MAX_TURN_DEG; k += 1) {
      const a = heading + k * DEG;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const lx = x + ca * LOOK_M;
      const lz = z + sa * LOOK_M;
      if (!g.contains(lx, lz, edgeMargin)) continue;
      const fall = (h0 - g.heightAt(lx, lz)) / LOOK_M;
      // Gradient band: no cost inside it, rising outside; going up costs most.
      let cost = Math.abs(fall - target) * 4;
      if (fall < lo) cost += (lo - fall) * 30;
      if (fall > hi) cost += (fall - hi) * 20;
      if (fall < 0) cost += 10 - fall * 60;
      // Rock and side hill at the step's middle.
      const mx = x + ca * STEP_M;
      const mz = z + sa * STEP_M;
      const s = slopeAt(g, mx, mz);
      if (s > ROCK_SLOPE) cost += (s - ROCK_SLOPE) * 40 + 2;
      const side = Math.abs((g.heightAt(mx - sa * 8, mz + ca * 8) - g.heightAt(mx + sa * 8, mz - ca * 8)) / 16);
      cost += side * 1.2;
      cost += Math.abs(k) * 0.006;
      // Never back over its own line (no loops): ground already walked, other than the last 80 m, costs.
      for (let q = 0; q + 8 < out.length; q += 2) {
        const o = out[q];
        if (o && Math.abs(o.x - lx) < 45 && Math.abs(o.z - lz) < 45 && Math.hypot(o.x - lx, o.z - lz) < 45) {
          cost += 8;
          break;
        }
      }
      if (toward !== null) cost += Math.abs(wrap(toward - a)) * VIA_PULL;
      if (cost < best) {
        best = cost;
        bestHeading = a;
        bestFall = fall;
      }
    }
    if (best === Infinity) break;
    heading = wrap(bestHeading);
    x += Math.cos(heading) * STEP_M;
    z += Math.sin(heading) * STEP_M;
    out.push({ x, z });
    // The base: no fall worth riding for a while, with no waypoint left to reach.
    flatSteps = bestFall < 0.02 && next >= via.length ? flatSteps + 1 : 0;
    if (flatSteps >= 6) break;
  }
  return out;
}

/** Step 2: averaged and resampled every `step` metres. */
export function smoothLine(line: ReadonlyArray<{ x: number; z: number }>, step = TRAIL_POINT_M, passes = 3): Array<{ x: number; z: number }> {
  let pts = line.map((p) => ({ x: p.x, z: p.z }));
  for (let r = 0; r < passes; r++) {
    const next = pts.map((p) => ({ ...p }));
    for (let i = 1; i + 1 < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const c = pts[i + 1];
      const n = next[i];
      if (!a || !b || !c || !n) continue;
      n.x = 0.25 * a.x + 0.5 * b.x + 0.25 * c.x;
      n.z = 0.25 * a.z + 0.5 * b.z + 0.25 * c.z;
    }
    pts = next;
  }
  const out: Array<{ x: number; z: number }> = [];
  const first = pts[0];
  if (!first) return out;
  out.push({ ...first });
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (!a || !b) continue;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    let along = step - carry;
    while (along <= seg) {
      out.push({ x: a.x + ((b.x - a.x) * along) / seg, z: a.z + ((b.z - a.z) * along) / seg });
      along += step;
    }
    carry = seg - (along - step);
  }
  return out;
}

function gaussian(src: Float32Array, sigmaPts: number): Float32Array {
  const out = new Float32Array(src.length);
  const r = Math.ceil(sigmaPts * 3);
  for (let i = 0; i < src.length; i++) {
    let s = 0;
    let w = 0;
    for (let k = -r; k <= r; k++) {
      const j = Math.min(src.length - 1, Math.max(0, i + k));
      const wk = Math.exp(-(k * k) / (2 * sigmaPts * sigmaPts));
      s += (src[j] ?? 0) * wk;
      w += wk;
    }
    out[i] = s / w;
  }
  return out;
}

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Groomed gradient percentiles over 40 m steps (degrees). */
function gradeStats(points: ReadonlyArray<{ x: number; z: number }>, y: Float32Array): [number, number] {
  const n = Math.round(40 / TRAIL_POINT_M);
  const list: number[] = [];
  for (let i = n; i < points.length; i += n) {
    const a = points[i - n];
    const b = points[i];
    if (!a || !b) continue;
    list.push(Math.atan(Math.abs((y[i - n] ?? 0) - (y[i] ?? 0)) / Math.max(1e-6, Math.hypot(b.x - a.x, b.z - a.z))) / DEG);
  }
  list.sort((p, q) => p - q);
  return [list[Math.floor(list.length * 0.5)] ?? 0, list[Math.floor(list.length * 0.9)] ?? 0];
}

/** Step 3: the groomed surface along a resampled centre line. */
export function groomTrail(g: TrailGround, points: ReadonlyArray<{ x: number; z: number }>, plan: TrailPlan): Trail {
  const spec = TRAIL_CLASSES[plan.cls];
  const n = points.length;
  if (n < 2) throw new Error(`Trail ${plan.name} needs at least two points, got ${n}`);
  const natural = new Float32Array(n);
  const sideNat = new Float32Array(n);
  const kappa = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(n - 1, i + 1)];
    if (!p || !a || !b) continue;
    natural[i] = g.heightAt(p.x, p.z);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1;
    // Right of travel is (-dz, dx); the side hill is the rise that way.
    const rx = -dz / l;
    const rz = dx / l;
    sideNat[i] = (g.heightAt(p.x + rx * 6, p.z + rz * 6) - g.heightAt(p.x - rx * 6, p.z - rz * 6)) / 12;
  }
  // Signed curvature from the heading change over +-3 points (positive turning right).
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(0, i - 3)];
    const p = points[i];
    const b = points[Math.min(n - 1, i + 3)];
    if (!a || !p || !b) continue;
    const h1 = Math.atan2(p.z - a.z, p.x - a.x);
    const h2 = Math.atan2(b.z - p.z, b.x - p.x);
    const ds = Math.hypot(b.x - a.x, b.z - a.z) / 2;
    kappa[i] = ds > 0 ? wrap(h2 - h1) / ds : 0;
  }
  // Smoothed along the run and held within the cut of the natural profile. A mapped run may cut and fill more
  // (plan.cutM: it crosses gullies and steps the elevation tiles show and its real groomers fill); it is then
  // smoothed and held again a few times, so the held stretches do not keep the natural ground's steps.
  const cut = plan.cutM ?? TRAIL_CUT_M;
  const passes = plan.cutM === undefined ? 1 : TRAIL_GROOM_PASSES;
  let groomed: Float32Array = new Float32Array(natural);
  for (let r = 0; r < passes; r++) {
    const smoothY = gaussian(groomed, TRAIL_SMOOTH_M / TRAIL_POINT_M);
    groomed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const y0 = natural[i] ?? 0;
      groomed[i] = Math.min(y0 + cut, Math.max(y0 - cut, smoothY[i] ?? y0));
    }
  }
  // Where the band held it, the profile has a corner: a last short smoothing rounds it (a few decimetres past the band).
  if (plan.cutM !== undefined) groomed = gaussian(groomed, TRAIL_ROUND_M / TRAIL_POINT_M);
  const maxBank = Math.tan(TRAIL_MAX_BANK_DEG * DEG);
  const k2 = gaussian(kappa, 3);
  const rawCross = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const bank = Math.max(-maxBank, Math.min(maxBank, (spec.designSpeed * spec.designSpeed * (k2[i] ?? 0)) / G));
    // A right turn (positive curvature) banks the right side down.
    rawCross[i] = SIDE_HILL_KEEP * (sideNat[i] ?? 0) - bank;
  }
  const cross = gaussian(rawCross, 12 / TRAIL_POINT_M);
  for (let i = 0; i < n; i++) cross[i] = Math.max(-0.25, Math.min(0.25, cross[i] ?? 0));
  const total = (n - 1) * TRAIL_POINT_M;
  const groomedRun = !(plan.glade ?? false) && !(plan.natural ?? false);
  const halfWidth = plan.halfWidth ?? (plan.glade ? 6 : spec.halfWidth);
  const pts = new Float32Array(n * SHAPE_STRIDE);
  const clear = plan.keepClear;
  // The blend back to the natural ground is wide enough that a deep cut or fill meets it at a gentle side slope
  // (a smoothstep over the blend is 1.5 x deeper than wide at its steepest), not a wall one terrain sample wide.
  let deepest = 0;
  if (groomedRun) for (let i = 0; i < n; i++) deepest = Math.max(deepest, Math.abs((groomed[i] ?? 0) - (natural[i] ?? 0)));
  const blendM = Math.min(TRAIL_MAX_BLEND_M, Math.max(spec.blendM, (1.5 * deepest) / Math.tan(TRAIL_SIDE_DEG * DEG)));
  const reach = halfWidth + blendM;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (!p) continue;
    const s = i * TRAIL_POINT_M;
    let fade = smooth01((s - TRAIL_FADE_IN_M[0]) / (TRAIL_FADE_IN_M[1] - TRAIL_FADE_IN_M[0])) * smooth01((total - s) / FADE_OUT_M);
    if (clear) fade *= smooth01((Math.hypot(p.x - clear.x, p.z - clear.z) - reach - 2) / clear.m);
    const o = i * SHAPE_STRIDE;
    pts[o] = p.x;
    pts[o + 1] = p.z;
    pts[o + 2] = groomed[i] ?? 0;
    pts[o + 3] = cross[i] ?? 0;
    // Glades and freeride lines keep the natural ground (pillows and rolls are the point).
    pts[o + 4] = groomedRun ? fade : 0;
  }
  const [medianDeg, p90Deg] = gradeStats(points, groomed);
  return {
    name: plan.name,
    cls: plan.cls,
    glade: plan.glade ?? false,
    park: plan.park ?? false,
    groomed: groomedRun,
    jumps: groomedRun && (plan.jumps ?? true),
    osm: plan.osm ?? [],
    leadInM: plan.leadInM ?? 0,
    points,
    natural,
    surface: groomed,
    cross,
    shape: { pts, halfWidth, blendM },
    lengthM: total,
    dropM: (natural[0] ?? 0) - (natural[n - 1] ?? 0),
    medianDeg,
    p90Deg,
  };
}

/** Lays a planned trail from (x, z): route, smooth, groom. Null when the route is under 200 m. */
export function layTrail(g: TrailGround, x: number, z: number, plan: TrailPlan): Trail | null {
  if (plan.fixed) return groomTrail(g, smoothLine(plan.fixed.map(([px, pz]) => ({ x: px, z: pz })), TRAIL_POINT_M, 0), plan);
  const walked = walkRoute(g, x, z, plan);
  if ((walked.length - 1) * STEP_M < 200) return null;
  return groomTrail(g, smoothLine(walked), plan);
}

/** The shape of a set of trails (glades and freeride lines leave the ground alone and are left out). */
export function trailsShape(trails: readonly Trail[]): TerrainShape {
  return { lines: trails.filter((t) => t.groomed).map((t) => t.shape) };
}

/** The default trail set for any mountain: one route per class from the start, each finding its own way down. */
export function defaultTrailPlans(): TrailPlan[] {
  return [
    { name: 'Green', cls: 'green' },
    { name: 'Blue', cls: 'blue' },
    { name: 'Black', cls: 'black' },
    { name: 'Park', cls: 'black', targetDeg: 19, park: true },
  ];
}

/**
 * How bumpy a trail's groomed surface is along its centre line: the largest height of the surface above or below
 * the chord across 16 m (metres), over the points at full strength. A smooth run stays well under half a metre.
 */
export function surfaceRoughness(t: Trail): number {
  const k = Math.round(8 / TRAIL_POINT_M);
  const strength = (i: number): number => t.shape.pts[i * SHAPE_STRIDE + 4] ?? 0;
  let worst = 0;
  for (let i = k; i + k < t.points.length; i++) {
    if (strength(i - k) < 0.999 || strength(i + k) < 0.999) continue;
    const mid = ((t.surface[i - k] ?? 0) + (t.surface[i + k] ?? 0)) / 2;
    worst = Math.max(worst, Math.abs((t.surface[i] ?? 0) - mid));
  }
  return worst;
}

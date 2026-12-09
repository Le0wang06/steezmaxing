// Where the sun stands for a ride. The sun stays low and warm (SUN_ELEVATION_DEG),
// but its compass direction is chosen per spawn from the start's fall line, so
// the run ahead is lit from the front-side instead of facing away into its own
// shadow. A fixed sun in the south-west left every north-facing start dark.
//
// Candidates sit 40 to 80 degrees either side of the fall line, ahead of the
// rider: the slope ahead faces them, the chase camera never looks straight into
// the sun, and shadows fall across the slope where they show its shape. Each
// candidate is scored on the first ~700 m of the line (and a band either side
// of it): how squarely the sun strikes the ground, and whether a ridge between
// the point and the sun shades it. Pure TypeScript, unit tested in Node.

/**
 * The sun's height above the horizon, degrees: a winter midday in the Alps (about 21 degrees at 46 N in
 * December). It was 15, which grazed most slopes in view: lit snow came out sRGB ~205, a grey, and the
 * frame read dull. At 20 flat ground takes a third more sun and shadows still run 2.7 times an object's
 * height, long enough to show the shape of the snow.
 */
export const SUN_ELEVATION_DEG = 20;

/** The fixed sun used before a spot is loaded (the studio, the menu backdrop): south-west, SUN_ELEVATION_DEG up. */
export const DEFAULT_SUN_AZIMUTH = Math.atan2(0.741, -0.6715);

/** Candidate offsets from the fall line, radians, in the order a tie is settled (the gentler side-light first). */
const OFFSETS_DEG = [60, 50, 70, 40, 80] as const;
/** The offset preferred when scores are close (side-light shows relief best). */
const PREFERRED_OFFSET_DEG = 60;
/** How much of the score an offset away from the preferred one costs, per degree. */
const OFFSET_COST_PER_DEG = 0.0015;
/** The part of the line scored, metres along it. */
const SCORED_LENGTH_M = 700;
/** Points beside the line, metres either side (the course corridor and the chase camera's view of it). */
const BAND_M = 25;
/** Shadow march towards the sun: step and reach, metres. */
const SHADOW_STEP_M = 25;
const SHADOW_REACH_M = 2500;

export interface SunGround {
  heightAt(x: number, z: number): number;
  contains(x: number, z: number, margin?: number): boolean;
}

export interface LinePoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SunPick {
  /** Compass direction of the sun, radians from +x towards +z (the same convention as headings). */
  readonly azimuth: number;
  readonly elevation: number;
  /** Unit vector towards the sun (y up). */
  readonly dir: readonly [number, number, number];
  /** Direction of the fall line the choice was made for, or null when there was none (the default sun). */
  readonly fallLineAzimuth: number | null;
  /** Mean sunlit share of the scored ground for the chosen sun, 0..1 (cosine-weighted, shadowed points count 0). */
  readonly score: number;
}

export function sunDirection(azimuth: number, elevationDeg = SUN_ELEVATION_DEG): [number, number, number] {
  const el = (elevationDeg * Math.PI) / 180;
  return [Math.cos(azimuth) * Math.cos(el), Math.sin(el), Math.sin(azimuth) * Math.cos(el)];
}

function wrapAngle(a: number): number {
  let r = a % (2 * Math.PI);
  if (r <= -Math.PI) r += 2 * Math.PI;
  if (r > Math.PI) r -= 2 * Math.PI;
  return r;
}

/** Unit surface normal from central differences `d` metres apart. */
function normalAt(g: SunGround, x: number, z: number, d: number): [number, number, number] {
  const hx = (g.heightAt(x + d, z) - g.heightAt(x - d, z)) / (2 * d);
  const hz = (g.heightAt(x, z + d) - g.heightAt(x, z - d)) / (2 * d);
  const l = Math.hypot(hx, 1, hz);
  return [-hx / l, 1 / l, -hz / l];
}

/** True when terrain between (x, z) and the sun rises above the ray towards it. */
function shaded(g: SunGround, x: number, y: number, z: number, dir: readonly [number, number, number]): boolean {
  const horiz = Math.hypot(dir[0], dir[2]);
  if (horiz < 1e-6) return false;
  const ux = dir[0] / horiz;
  const uz = dir[2] / horiz;
  const rise = dir[1] / horiz;
  // Start a little above the surface so the point does not shade itself.
  const y0 = y + 1.5;
  for (let s = SHADOW_STEP_M; s <= SHADOW_REACH_M; s += SHADOW_STEP_M) {
    const px = x + ux * s;
    const pz = z + uz * s;
    if (!g.contains(px, pz)) return false;
    if (g.heightAt(px, pz) > y0 + rise * s) return true;
  }
  return false;
}

/** The points scored for a fall line: along its first SCORED_LENGTH_M, and BAND_M either side. */
function scoredPoints(line: readonly LinePoint[], g: SunGround): Array<{ x: number; z: number; w: number }> {
  const out: Array<{ x: number; z: number; w: number }> = [];
  let along = 0;
  for (let i = 0; i < line.length; i++) {
    const p = line[i];
    const q = line[Math.min(line.length - 1, i + 1)] ?? p;
    const prev = line[Math.max(0, i - 1)] ?? p;
    if (!p || !q || !prev) continue;
    if (i > 0) along += Math.hypot(p.x - prev.x, p.z - prev.z);
    if (along > SCORED_LENGTH_M) break;
    // Every third point keeps the march cost down (points are ~10 m apart).
    if (i % 3 !== 0) continue;
    let dx = q.x - prev.x;
    let dz = q.z - prev.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    // The start and the first few hundred metres fill the first frames: they count most.
    const w = 1 / (1 + along / 250);
    for (const side of [-1, 0, 1]) {
      const x = p.x - dz * BAND_M * side;
      const z = p.z + dx * BAND_M * side;
      if (g.contains(x, z, 30)) out.push({ x, z, w: side === 0 ? w : w * 0.5 });
    }
  }
  return out;
}

/** Sunlit share of the scored points for one sun direction. */
function lightScore(points: ReadonlyArray<{ x: number; z: number; w: number }>, g: SunGround, dir: readonly [number, number, number]): number {
  let sum = 0;
  let wSum = 0;
  for (const p of points) {
    // Blend two scales: the slope a rider sees (12 m) and the face it sits on (40 m).
    const a = normalAt(g, p.x, p.z, 12);
    const b = normalAt(g, p.x, p.z, 40);
    const n = [a[0] * 0.6 + b[0] * 0.4, a[1] * 0.6 + b[1] * 0.4, a[2] * 0.6 + b[2] * 0.4];
    const nl = Math.hypot(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0) || 1;
    const lambert = Math.max(0, ((n[0] ?? 0) * dir[0] + (n[1] ?? 0) * dir[1] + (n[2] ?? 0) * dir[2]) / nl);
    const lit = lambert > 0 && !shaded(g, p.x, g.heightAt(p.x, p.z), p.z, dir) ? lambert : 0;
    sum += lit * p.w;
    wSum += p.w;
  }
  return wSum > 0 ? sum / wSum : 0;
}

/** Direction of the first part of a fall line (the run the rider sees at the start), or null if it is too short. */
export function fallLineAzimuth(line: readonly LinePoint[]): number | null {
  const a = line[0];
  if (!a) return null;
  // The point about 150 m down, or the last one.
  let b: LinePoint | undefined;
  for (const p of line) {
    b = p;
    if (Math.hypot(p.x - a.x, p.z - a.z) >= 150) break;
  }
  if (!b || Math.hypot(b.x - a.x, b.z - a.z) < 5) return null;
  return Math.atan2(b.z - a.z, b.x - a.x);
}

/**
 * Chooses the sun for a start: a low sun ahead and to one side of the fall
 * line, on whichever side lights more of the run ahead. Falls back to the
 * fixed default sun when the line has no direction (flat ground).
 */
export function chooseSun(line: readonly LinePoint[], g: SunGround, elevationDeg = SUN_ELEVATION_DEG): SunPick {
  const elevation = (elevationDeg * Math.PI) / 180;
  const fall = fallLineAzimuth(line);
  if (fall === null) {
    return { azimuth: DEFAULT_SUN_AZIMUTH, elevation, dir: sunDirection(DEFAULT_SUN_AZIMUTH, elevationDeg), fallLineAzimuth: null, score: 0 };
  }
  const points = scoredPoints(line, g);
  let best: { azimuth: number; value: number; score: number } | null = null;
  for (const offsetDeg of OFFSETS_DEG) {
    for (const side of [1, -1]) {
      const azimuth = wrapAngle(fall + side * ((offsetDeg * Math.PI) / 180));
      const dir = sunDirection(azimuth, elevationDeg);
      const score = points.length > 0 ? lightScore(points, g, dir) : 0;
      const value = score - OFFSET_COST_PER_DEG * Math.abs(offsetDeg - PREFERRED_OFFSET_DEG);
      // Strictly better only, so ties keep the earlier (preferred) candidate.
      if (!best || value > best.value + 1e-9) best = { azimuth, value, score };
    }
  }
  const azimuth = best?.azimuth ?? wrapAngle(fall + (PREFERRED_OFFSET_DEG * Math.PI) / 180);
  return { azimuth, elevation, dir: sunDirection(azimuth, elevationDeg), fallLineAzimuth: fall, score: best?.score ?? 0 };
}

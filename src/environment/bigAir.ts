// The big-air jump: one tall table-top per race course, built like a slopestyle jump.
//
//   ramp     a take-off ramp that curves the rider up off the slope, on top of the terrain (like a kicker)
//   lip      3 m above the natural ground, pitched 15 degrees above level: the take-off
//   deck     a flat table just below the lip; the rider flies over it
//   knuckle  the deck rolls over into the landing
//   landing  steepens to 38 degrees, then a run-out curves it back into the natural slope
//
// The deck, knuckle and landing are one curve: a constant equivalent-fall-height (EFH) landing. Every lip
// speed lands where the slope meets the flight at the same angle, so the speed into the snow is the same
// (designImpactMps) wherever a rider comes down, from a slow roll onto the deck to the longest flight that
// reaches the 38-degree part. That is the design rule of McNeil, Hubbard and Swedberg (2012, "Designing
// tomorrow's snow park jump", Sports Engineering 15:1-20, https://doi.org/10.1007/s12283-012-0083-x) and
// Levy, Hubbard, McNeil and Swedberg (2015, "A design rationale for safer terrain park jumps that limit
// equivalent fall height", Sports Engineering 18:227-239, https://doi.org/10.1007/s12283-015-0182-6), which
// Petrone, Cognolato, McNeil and Hubbard built and measured on snow (2017, "Designing, building, measuring
// and testing a constant equivalent fall height terrain park jump", Sports Engineering,
// https://arxiv.org/abs/1611.04448). They integrate a differential equation for the landing without air
// drag; here the curve is grown flight by flight with drag included (the same quadratic drag the physics
// applies in the air), which keeps the impact even at 2 to 3 s of air.
//
// The curve is fixed in the lip's frame (it does not depend on the mountain), so it is built once. Each
// site then lays it behind its lip and blends its end into the real ground; where the real ground is
// steeper or flatter than the design, the placement measures the flights over what was built and only
// keeps sites that still give a long, soft air.
//
// No Three.js and no physics imports: this file is pure numbers, shared by the physics ground, the
// placement and the mesh.

export const BIG_AIR = {
  /** Lip height above the natural ground, metres (2.5 to 3.5: a big slopestyle or big-air kicker). */
  lipHeightM: 3,
  minLipHeightM: 2.5,
  maxLipHeightM: 3.5,
  /** Take-off pitch at the lip above level, degrees. */
  takeoffDeg: 15,
  /** The ramp: a parabola (constant curvature) from the slope to the lip, this long at most and at least, metres. */
  minRampM: 7,
  maxRampM: 16,
  /** The backside: the deck starts this far below the lip, metres. */
  deckDropM: 0.75,
  /** Speed into the slope at every landing on the designed curve, m/s (EFH = v^2 / 2g = 1.03 m). */
  designImpactMps: 4.5,
  /** The landing steepens to this and no further, degrees. */
  landingMaxDeg: 38,
  /**
   * Air drag the curve is designed for: rho CdA / 2m per metre, at sea-level air (1.225 kg/m^3), a standing
   * board's CdA (0.62 m^2) and 80 kg. Thinner air or a tuck flies flatter and lands softer on this curve.
   */
  designDragPerM: (1.225 * 0.62) / (2 * 80),
  /** Half the width, metres, and the share of it that is flat across the top. */
  halfWidthM: 9,
  topShare: 0.55,
  /** Samples of the built profile behind the lip, metres apart, and how far they may reach. */
  sampleM: 0.5,
  maxLengthM: 150,
  /** The run-out: the landing blends into the natural ground over about twice this, metres. */
  blendM: 3,
  /** The tallest the snow may stand above the natural ground anywhere along the axis, metres. */
  maxBuildM: 9,
  /** A site must give at least this much air at the fastest lip speed that still lands within softCheckMps. */
  minAirS: 2,
  softCheckMps: 5,
  /** Lip speeds the site check tries, m/s. */
  checkFromMps: 8,
  checkToMps: 34,
  checkStepMps: 0.5,
  /** The lip speed for the longest soft air may not be over this (the race pace is 26 m/s), m/s. */
  maxDesignMps: 26,
  /** Natural slope over the 30 m before the ramp, degrees. */
  approachMinDeg: 15,
  approachMaxDeg: 32,
  roughM: 1.5,
  crossMaxDeg: 14,
  /** Gate clearance before the ramp and after the end of the run-out, metres. */
  gateClearBeforeM: 30,
  gateClearAfterM: 15,
} as const;

const G = 9.81;
const DEG = Math.PI / 180;

/** The designed curve in the lip's frame: height below the lip and slope at x metres past it. */
export interface LandingCurve {
  /** Metres between samples. */
  readonly step: number;
  /** Height relative to the lip (negative below it) at x = i * step. */
  readonly y: Float64Array;
  /** dy/dx at the same points. */
  readonly m: Float64Array;
  /** Where the slope reaches landingMaxDeg: from there on the curve is a straight line, metres. */
  readonly capX: number;
  /** Where the deck ends and the knuckle starts rolling over (slope past 1 degree), metres. */
  readonly knuckleX: number;
}

interface Flight {
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
}

const FLIGHT_DT = 1 / 240;

/**
 * A flight from the lip (0, 0) at `speed` and `pitch` with quadratic drag `drag` (1/m), until it meets the
 * surface `below(x)` past `fromX`. Linear refinement of the crossing. Null if it has not come down in 6 s.
 */
function flyOnto(speed: number, pitch: number, drag: number, below: (x: number) => number, fromX: number): Flight | null {
  let x = 0;
  let y = 0;
  let vx = speed * Math.cos(pitch);
  let vy = speed * Math.sin(pitch);
  let t = 0;
  for (let i = 0; i < 6 / FLIGHT_DT; i++) {
    const v = Math.hypot(vx, vy);
    const nx = x + vx * FLIGHT_DT;
    const ny = y + vy * FLIGHT_DT;
    vx -= drag * v * vx * FLIGHT_DT;
    vy -= (G + drag * v * vy) * FLIGHT_DT;
    if (nx > fromX) {
      const a0 = y - below(x);
      const a1 = ny - below(nx);
      if (a1 <= 0) {
        const f = a0 > 0 ? a0 / (a0 - a1) : 0;
        return { x: x + (nx - x) * f, y: y + (ny - y) * f, vx, vy, t: t + FLIGHT_DT * f };
      }
    }
    x = nx;
    y = ny;
    t += FLIGHT_DT;
  }
  return null;
}

/**
 * Grows the constant-EFH landing flight by flight: each lip speed, a little faster than the last, flies
 * onto the curve so far (extended along its last slope), and the curve gets a new point where it comes
 * down, sloped so the speed into it is `impact`. The slope never flattens again, never tilts uphill and
 * stops steepening at `maxDeg`.
 */
export function designLanding(takeoffDeg: number, deckDrop: number, impact: number, drag: number, maxDeg: number, step = 0.25, speedStep = 0.01): LandingCurve {
  const pitch = takeoffDeg * DEG;
  const maxBeta = maxDeg * DEG;
  const xs: number[] = [0];
  const ys: number[] = [-deckDrop];
  const ms: number[] = [0];
  const below = (x: number): number => {
    const n = xs.length - 1;
    const lx = xs[n] ?? 0;
    if (x >= lx) return (ys[n] ?? 0) + (ms[n] ?? 0) * (x - lx);
    let lo = 0;
    let hi = n;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((xs[mid] ?? 0) <= x) lo = mid;
      else hi = mid;
    }
    const x0 = xs[lo] ?? 0;
    const x1 = xs[hi] ?? 1;
    const y0 = ys[lo] ?? 0;
    const y1 = ys[hi] ?? 0;
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  };
  let capX = Infinity;
  for (let v = 1; v <= 45; v += speedStep) {
    const n = xs.length - 1;
    const hit = flyOnto(v, pitch, drag, below, 0);
    if (!hit || hit.x <= (xs[n] ?? 0) + 1e-4) continue;
    const speed = Math.hypot(hit.vx, hit.vy);
    // The flight comes down at phi below level; a slope of beta takes speed x sin(phi - beta) into the snow.
    const phi = Math.atan2(-hit.vy, hit.vx);
    let beta = phi - Math.asin(Math.min(1, impact / speed));
    beta = Math.max(beta, Math.atan(-(ms[n] ?? 0)), 0);
    if (beta >= maxBeta) beta = maxBeta;
    xs.push(hit.x);
    ys.push(hit.y);
    ms.push(-Math.tan(beta));
    if (beta >= maxBeta) {
      capX = hit.x;
      break;
    }
  }
  if (!Number.isFinite(capX)) capX = xs[xs.length - 1] ?? 0;
  // Resample on an even grid out to the cap; past it the curve is the straight line along the cap's slope.
  const count = Math.ceil(capX / step) + 1;
  const y = new Float64Array(count);
  const m = new Float64Array(count);
  let j = 0;
  let knuckleX = capX;
  for (let i = 0; i < count; i++) {
    const x = Math.min(capX, i * step);
    while (j + 1 < xs.length && (xs[j + 1] ?? Infinity) <= x) j++;
    y[i] = below(x);
    m[i] = ms[Math.min(j + 1, ms.length - 1)] ?? 0;
    if (i > 0 && knuckleX === capX && (m[i] ?? 0) < -Math.tan(DEG)) knuckleX = x;
  }
  m[0] = 0;
  return { step, y, m, capX, knuckleX };
}

let designed: LandingCurve | null = null;

/** The one landing curve every big air uses (BIG_AIR's take-off, drop, impact, drag and steepest slope). */
export function bigAirCurve(): LandingCurve {
  designed ??= designLanding(BIG_AIR.takeoffDeg, BIG_AIR.deckDropM, BIG_AIR.designImpactMps, BIG_AIR.designDragPerM, BIG_AIR.landingMaxDeg);
  return designed;
}

/** Height (relative to the lip) and slope of a curve at x metres past the lip; past the cap a straight line. */
export function curveAt(c: LandingCurve, x: number): { y: number; m: number } {
  const last = c.y.length - 1;
  const capY = c.y[last] ?? 0;
  const capM = c.m[last] ?? 0;
  if (x >= c.capX) return { y: capY + capM * (x - c.capX), m: capM };
  const f = Math.max(0, x) / c.step;
  const i = Math.min(last - 1, Math.floor(f));
  const t = f - i;
  const y0 = c.y[i] ?? 0;
  const y1 = c.y[i + 1] ?? 0;
  return { y: y0 + (y1 - y0) * t, m: (c.m[i] ?? 0) + ((c.m[i + 1] ?? 0) - (c.m[i] ?? 0)) * t };
}

/**
 * A big air as built at one site: the snow above the natural ground behind the lip, sampled along the
 * axis, and the slope of the ridden surface there.
 */
export interface BigAirProfile {
  /** Metres between samples; sample 0 is just behind the lip. */
  readonly step: number;
  /** Metres of snow above the natural ground on the axis (the deck, knuckle, landing and run-out). */
  readonly build: Float32Array;
  /** Slope (dy/du, negative downhill) of the ridden surface on the axis. */
  readonly slope: Float32Array;
  /** Absolute height of the lip, metres. */
  readonly lipY: number;
  /** Take-off pitch at the lip, degrees (above level). */
  readonly takeoffDeg: number;
  /** Where the deck rolls into the knuckle, and where the landing reaches its steepest, metres past the lip. */
  readonly knuckleM: number;
  readonly capM: number;
  /** The site check: the fastest lip speed (m/s) that still lands within BIG_AIR.softCheckMps, its air (s) and impact (m/s). */
  readonly designSpeed: number;
  readonly designAir: number;
  readonly designImpact: number;
  /** Lip speeds giving 2 s and 3 s of air, where they land (metres past the lip), or NaN. */
  readonly land2sM: number;
  readonly land3sM: number;
  /** The tallest the snow stands above the natural ground on the axis, metres. */
  readonly maxBuild: number;
}

/** Snow (m) behind the lip at u metres past it, on the axis, and the ridden slope there. */
export function profileAt(p: BigAirProfile, u: number): { build: number; slope: number } {
  const last = p.build.length - 1;
  if (u < 0 || last < 1) return { build: 0, slope: 0 };
  const f = u / p.step;
  if (f >= last) return { build: 0, slope: p.slope[last] ?? 0 };
  const i = Math.floor(f);
  const t = f - i;
  const b0 = p.build[i] ?? 0;
  const b1 = p.build[i + 1] ?? 0;
  const s0 = p.slope[i] ?? 0;
  const s1 = p.slope[i + 1] ?? 0;
  return { build: b0 + (b1 - b0) * t, slope: s0 + (s1 - s0) * t };
}

/** Length of the built profile behind the lip, metres. */
export function profileLength(p: BigAirProfile): number {
  return (p.build.length - 1) * p.step;
}

/** Smooth max of a and 0 over +-k: 0 below -k, a above k, a quadratic between (continuous slope). */
function softPlus(a: number, k: number): number {
  if (a >= k) return a;
  if (a <= -k) return 0;
  return ((a + k) * (a + k)) / (4 * k);
}

/**
 * Lays the designed curve behind a lip at absolute height `lipY`, over the natural ground `groundAt(u)`
 * (u metres past the lip along the axis), and measures the flights off it. Null if the snow would have
 * to stand taller than maxBuildM, or the profile would run past maxLengthM.
 */
export function buildProfile(lipY: number, takeoffDeg: number, groundAt: (u: number) => number, dragPerM: number): BigAirProfile | null {
  const c = bigAirCurve();
  const step = BIG_AIR.sampleM;
  const build: number[] = [];
  const ground: number[] = [];
  let maxBuild = 0;
  let ended = false;
  for (let i = 0; i * step <= BIG_AIR.maxLengthM; i++) {
    const u = i * step;
    const g = groundAt(u);
    const top = lipY + curveAt(c, u).y;
    // The run-out: the straight landing blends into the ground with a continuous slope. Wherever the design stands
    // well above the ground (the whole deck and landing) the blend leaves it exactly as designed.
    const b = softPlus(top - g, BIG_AIR.blendM);
    ground.push(g);
    build.push(b);
    if (b > maxBuild) maxBuild = b;
    if (maxBuild > BIG_AIR.maxBuildM) return null;
    if (i > 0 && b <= 0) {
      ended = true;
      break;
    }
  }
  if (!ended || build.length < 8) return null;
  const n = build.length;
  const slope = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    slope[i] = ((ground[b] ?? 0) + (build[b] ?? 0) - (ground[a] ?? 0) - (build[a] ?? 0)) / ((b - a) * step);
  }
  // Just behind the lip the deck is flat (the step down is a wall, not a slope).
  slope[0] = slope[1] ?? 0;
  const profileBase = {
    step,
    build: Float32Array.from(build),
    slope,
    lipY,
    takeoffDeg,
    knuckleM: c.knuckleX,
    capM: c.capX,
  };
  const surfaceAt = (u: number): { y: number; m: number } => {
    const f = u / step;
    if (f >= n - 1) {
      const gl = ground[n - 1] ?? 0;
      return { y: gl - lipY, m: slope[n - 1] ?? 0 };
    }
    const i = Math.max(0, Math.floor(f));
    const t = f - i;
    const y0 = (ground[i] ?? 0) + (build[i] ?? 0);
    const y1 = (ground[i + 1] ?? 0) + (build[i + 1] ?? 0);
    return { y: y0 + (y1 - y0) * t - lipY, m: (slope[i] ?? 0) + ((slope[i + 1] ?? 0) - (slope[i] ?? 0)) * t };
  };
  const check = measureFlights(takeoffDeg, surfaceAt, dragPerM);
  return { ...profileBase, ...check, maxBuild };
}

/** One flight off the lip over a surface (relative to the lip): where it lands, its air and its impact. */
export function flightOver(speed: number, takeoffDeg: number, surfaceAt: (u: number) => { y: number; m: number }, dragPerM: number): { x: number; air: number; impact: number } | null {
  const hit = flyOnto(speed, takeoffDeg * DEG, dragPerM, (x) => surfaceAt(x).y, 0.05);
  if (!hit) return null;
  const m = surfaceAt(hit.x).m;
  const len = Math.hypot(1, m);
  // Speed into the slope: minus the velocity along the surface's up normal (-m, 1) / len.
  return { x: hit.x, air: hit.t, impact: Math.max(0, -(hit.vx * -m + hit.vy) / len) };
}

function measureFlights(
  takeoffDeg: number,
  surfaceAt: (u: number) => { y: number; m: number },
  dragPerM: number,
): { designSpeed: number; designAir: number; designImpact: number; land2sM: number; land3sM: number } {
  let designSpeed = 0;
  let designAir = 0;
  let designImpact = 0;
  let land2sM = Number.NaN;
  let land3sM = Number.NaN;
  for (let v = BIG_AIR.checkFromMps; v <= BIG_AIR.checkToMps + 1e-9; v += BIG_AIR.checkStepMps) {
    const f = flightOver(v, takeoffDeg, surfaceAt, dragPerM);
    if (!f || f.impact > BIG_AIR.softCheckMps) break;
    designSpeed = v;
    designAir = f.air;
    designImpact = f.impact;
    if (Number.isNaN(land2sM) && f.air >= 2) land2sM = f.x;
    if (Number.isNaN(land3sM) && f.air >= 3) land3sM = f.x;
  }
  return { designSpeed, designAir, designImpact, land2sM, land3sM };
}

/** Air drag in flight (1/m) at an altitude: the standard troposphere's density, a standing board, 80 kg. */
export function dragAtAltitude(altitudeM: number): number {
  const rho = 1.225 * Math.pow(Math.max(0, 1 - 2.25577e-5 * Math.max(0, altitudeM)), 4.25588);
  return (rho * 0.62) / (2 * 80);
}

/** Ramp height and length that pitch the lip at `takeoffDeg` over ground falling at `groundPitch` (rise per metre). */
export function rampFor(groundPitch: number): { height: number; length: number } | null {
  // A parabola h (u / L)^2 adds a slope of 2h / L at the lip.
  const need = Math.tan(BIG_AIR.takeoffDeg * DEG) - groundPitch;
  if (!(need > 0)) return null;
  let height: number = BIG_AIR.lipHeightM;
  let length = (2 * height) / need;
  if (length < BIG_AIR.minRampM) length = BIG_AIR.minRampM;
  if (length > BIG_AIR.maxRampM) length = BIG_AIR.maxRampM;
  height = (need * length) / 2;
  if (height < BIG_AIR.minLipHeightM - 1e-9 || height > BIG_AIR.maxLipHeightM + 1e-9) return null;
  return { height, length };
}

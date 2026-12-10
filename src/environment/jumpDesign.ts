// Park jumps designed and accepted by trajectory, not by eye.
//
// A tabletop (snowFeatures.ts, kind 'table') is a ramp to a lip, then a deck, knuckle and landing built behind
// it, back down to the slope. Whether it is a good jump depends on the slope it sits on and the speed it is hit
// at, so each one is checked by flying it: the game's own gravity and air drag (physics.ts: PHYS.gravity, an
// upright snowboarder's CdA, air density at the lip's altitude, PHYS.mass), launched from the lip along the
// built surface at each of three approach speeds, over the real ground under it.
//
// The targets (a Riders Republic study for the director: its park kickers give 2.4 to 2.9 s of air at 44 to
// 58 km/h with ordinary gravity, so the hang time comes from big, well-shaped jumps):
//   - lips 1.6 to 2.4 m high, test speeds between 50 and 65 km/h;
//   - every test flight in the air AIRTIME_BAND (2.2 to 2.8 s), the design speed's in DESIGN_AIRTIME;
//   - every test flight comes down on the landing (past the knuckle, before the run-out) at most
//     MAX_IMPACT_MPS into it: the physics grades a landing hard past Tuning.softImpact (6.95 m/s at the
//     default realism), so 7 is the edge of soft;
//   - it leaves the lip at least MIN_TAKEOFF_DEG above level.
//
// The landing is a constant equivalent-fall-height curve (bigAir.ts designLanding, after McNeil, Hubbard and
// Swedberg 2012 and Levy et al. 2015): in the lip's frame, every lip speed comes down where the curve meets its
// flight at the same speed into the snow, TABLE_LANDING.impactMps, until the curve reaches its steepest. A
// straight landing cannot do that for long air: a 2.5 s flight comes down at about 45 degrees, and 1 m/s more
// or less moves it 4 m along the landing at a different angle, so a straight landing that suits one speed
// slams the next. The curve is laid behind the lip at each site and blended into the real ground; where the
// slope is too flat the curve would sit under the snow (no landing), where it is too steep the snow would
// stand too tall: the site check rejects both.
//
// designTable tries each lip height and take-off angle of the size, lays the table and flies it; the best
// design that passes (impact margin, airtime nearest the middle of the band, the widest range of speeds that
// still land soft, the least snow built) is returned, or null when none does.

import { PHYS, BOARD_PHYS, airDensity } from '../physics/physics.ts';
import { curveAt, designLanding, type LandingCurve } from './bigAir.ts';
import { tableProfile, type TableDesign } from './snowFeatures.ts';

export type JumpSize = 'small' | 'medium' | 'large';

export interface JumpSizeSpec {
  /** Speeds at the lip it must work for: slow, mid (the design speed), fast (m/s). */
  readonly speeds: readonly [number, number, number];
  /** Lip heights tried (m). */
  readonly heights: readonly number[];
  /**
   * Take-off angles above level tried (degrees): the slower the size, the steeper it must send the rider up to
   * hang as long, so each size has its own range, finely stepped (airtime moves about 0.07 s a degree).
   */
  readonly takeoffs: readonly number[];
  /** Tallest the snow may be built above the slope anywhere behind the lip (m). */
  readonly maxBuildM: number;
  /** Half width of the table (m). */
  readonly halfWidth: number;
}

const KMH = 1 / 3.6;

/** from, from + by, ... up to `to`. */
function steps(from: number, to: number, by: number): number[] {
  const out: number[] = [];
  for (let v = from; v <= to + 1e-9; v += by) out.push(v);
  return out;
}

/** Three sizes: lip height, the speed it is built for, its width and how much snow it may take. */
export const JUMP_SIZES: Readonly<Record<JumpSize, JumpSizeSpec>> = {
  small: { speeds: [50 * KMH, 52 * KMH, 54 * KMH], heights: [1.6, 1.7, 1.8], takeoffs: steps(33.5, 42.5, 1.5), maxBuildM: 8, halfWidth: 8 },
  medium: { speeds: [55 * KMH, 57 * KMH, 59 * KMH], heights: [1.9, 2, 2.1], takeoffs: steps(29, 38, 1.5), maxBuildM: 8, halfWidth: 8.5 },
  large: { speeds: [61 * KMH, 63 * KMH, 65 * KMH], heights: [2.2, 2.3, 2.4], takeoffs: steps(26, 35, 1.5), maxBuildM: 8, halfWidth: 9 },
};

/** The landing every table lays behind its lip. */
export const TABLE_LANDING = {
  /**
   * Speeds into the snow the curves are designed for (m/s; equivalent fall height v^2 / 2g of 1.3 to 2.2 m):
   * a softer curve lies lower, so it gives more air but needs a steeper slope under it.
   */
  impacts: [5.5, 6, 6.5] as readonly number[],
  /** The curve steepens to this and no further (degrees). */
  maxDeg: 42,
  /** The deck starts this far below the lip (m): the lip is an edge the rider leaves, and it casts a shadow. */
  deckDropM: 0.4,
  /** Air drag the curves are designed for (1/m): air at 1000 m, an upright board. Flights are checked at the site's own altitude. */
  designDragPerM: (1.11 * 0.5) / (2 * 80),
  /** The run-out blends into the ground over about twice this (m). */
  blendM: 2.5,
  /** Samples of the built snow behind the lip (m apart), and the longest a table may run behind its lip (m). */
  stepM: 0.25,
  maxBehindM: 95,
} as const;

/** Every test flight of every size stays in the air this long (s). */
export const AIRTIME_BAND: readonly [number, number] = [2.2, 2.8];
/** The design speed's airtime (s). */
export const DESIGN_AIRTIME: readonly [number, number] = [2.35, 2.65];
/** Largest accepted speed into the landing at touchdown (m/s): soft, at the default realism. */
export const MAX_IMPACT_MPS = 7;
/** Least takeoff angle above horizontal (degrees): a jump sends the rider up, not off a drop. */
export const MIN_TAKEOFF_DEG = 8;
/** Flight integration step (s): the physics' own 120 Hz. */
const DT = 1 / 120;
/** Longest flight followed (s): far past every band. */
const MAX_AIR_S = 4;
/** Speeds scanned for a design's soft-landing window (m/s). */
const WINDOW_STEP = 0.5;
/** The window's edges are found to within this (m/s). */
const WINDOW_EDGE = 0.05;
const WINDOW_MIN = 6;
const WINDOW_MAX = 30;

const DEG = Math.PI / 180;

/** The natural ground under a jump, along its centre line: height at u metres from the ramp's start. */
export type GroundAlong = (u: number) => number;

export interface Flight {
  readonly speed: number;
  readonly airtime: number;
  /** Where it touched down (m from the ramp start), and the zone it had to land in. */
  readonly landU: number;
  readonly zone: readonly [number, number];
  /** Flight path and surface angle at touchdown (degrees below horizontal), and the difference. */
  readonly pathDeg: number;
  readonly surfaceDeg: number;
  readonly diffDeg: number;
  /** Speed into the landing surface at touchdown (m/s): what the physics grades soft or hard. */
  readonly impact: number;
  /** Takeoff angle above horizontal (degrees). */
  readonly takeoffDeg: number;
  /** In the zone, under MAX_IMPACT_MPS, off the lip upward (airtime is judged per size: see JumpCheck.ok). */
  readonly ok: boolean;
}

export interface JumpCheck {
  readonly size: JumpSize;
  readonly design: TableDesign;
  readonly flights: readonly Flight[];
  readonly ok: boolean;
}

/** A design with the speeds it still lands soft at. */
export interface JumpDesign extends JumpCheck {
  /** Slowest and fastest approach (m/s) that lands in the zone under MAX_IMPACT_MPS. */
  readonly window: readonly [number, number];
}

/** Total length of a design (m). */
export function tableLength(d: TableDesign): number {
  return d.rampM + d.deckM + d.landM;
}

/** Lip angle relative to the ground that sends a rider off at `takeoffDeg` above level from ground falling `groundSlope` (m/m). */
export function lipAngleFor(takeoffDeg: number, groundSlope: number): number {
  return Math.atan(Math.tan(takeoffDeg * DEG) + groundSlope) / DEG;
}

/**
 * A design from its numbers, with the classic straight landing (no curve laid): the ramp sized for the lip
 * angle (an arc, tan(lip / 2) = height / ramp), a deck from the lip height to the knuckle height, a landing
 * falling from the knuckle to the ground. For tests and hand-made tables; the park lays designTable's.
 */
export function tableFor(heightM: number, lipRelDeg: number, deckM: number, landM: number, knuckleM = heightM): TableDesign {
  const rampM = heightM / Math.tan((lipRelDeg * DEG) / 2);
  return { lipRelDeg, heightM, rampM, deckM, landM, knuckleM };
}

/** Surface height (ground plus table) along the centre line. */
function surface(d: TableDesign, ground: GroundAlong, u: number): number {
  return ground(u) + tableProfile(d, u);
}

/** The takeoff direction: the surface just before the lip. */
function takeoffAngle(d: TableDesign, ground: GroundAlong): number {
  const lipU = d.rampM;
  const e = 0.05;
  const slope = (surface(d, ground, lipU - e) - surface(d, ground, lipU - 2 * e - 0.1)) / (e + 0.1);
  return Math.atan(slope);
}

/** The landing zone: from the knuckle to where the landing blends into the run-out. */
function landingZone(d: TableDesign): [number, number] {
  const knuckle = d.rampM + d.deckM;
  const runOut = d.build ? 2 * TABLE_LANDING.blendM : Math.min(2, 0.25 * d.landM);
  return [knuckle, tableLength(d) - runOut];
}

/** Flies a table at `speed` from its lip until it touches the built surface (or the ground past it). */
export function flyTable(d: TableDesign, ground: GroundAlong, speed: number): Flight {
  const takeoff = takeoffAngle(d, ground);
  let u = d.rampM;
  let y = surface(d, ground, u) + 0.01;
  let vu = speed * Math.cos(takeoff);
  let vy = speed * Math.sin(takeoff);
  // Air density at the lip: the 20 m or so a flight falls change it by well under one per cent.
  const drag = (airDensity(y) * BOARD_PHYS.cdaUpright) / (2 * PHYS.mass);
  let t = 0;
  let above = 0.01;
  while (t < MAX_AIR_S) {
    const v = Math.hypot(vu, vy);
    const k = drag * v * DT;
    vy -= PHYS.gravity * DT;
    vu -= vu * k;
    vy -= vy * k;
    const nu = u + vu * DT;
    const ny = y + vy * DT;
    t += DT;
    const below = ny - surface(d, ground, nu);
    if (below <= 0) {
      // Interpolate the crossing within the step.
      const f = above / Math.max(1e-9, above - below);
      u += (nu - u) * f;
      t -= DT * (1 - f);
      break;
    }
    above = below;
    u = nu;
    y = ny;
  }
  const s0 = surface(d, ground, u - 0.25);
  const s1 = surface(d, ground, u + 0.25);
  const surfaceDeg = (Math.atan((s0 - s1) / 0.5) * 180) / Math.PI;
  const pathDeg = (Math.atan2(-vy, vu) * 180) / Math.PI;
  const diffDeg = Math.abs(pathDeg - surfaceDeg);
  // The surface's upward normal is (sin s, cos s) in (u, y) for a surface falling at s; the impact is the speed into it.
  const sr = surfaceDeg * DEG;
  const impact = Math.max(0, -(vu * Math.sin(sr) + vy * Math.cos(sr)));
  const zone = landingZone(d);
  const takeoffDeg = (takeoff * 180) / Math.PI;
  const ok = u >= zone[0] && u <= zone[1] && impact <= MAX_IMPACT_MPS && takeoffDeg >= MIN_TAKEOFF_DEG;
  return { speed, airtime: t, landU: u, zone, pathDeg, surfaceDeg, diffDeg, impact, takeoffDeg, ok };
}

/** Flies a design at its size's three speeds: every flight soft, every airtime in AIRTIME_BAND, the design speed's in DESIGN_AIRTIME. */
export function checkTable(d: TableDesign, ground: GroundAlong, size: JumpSize): JumpCheck {
  const flights = JUMP_SIZES[size].speeds.map((v) => flyTable(d, ground, v));
  const air = (f: Flight | undefined, band: readonly [number, number]): boolean => f !== undefined && f.airtime >= band[0] && f.airtime <= band[1];
  const ok = flights.every((f) => f.ok && air(f, AIRTIME_BAND)) && air(flights[1], DESIGN_AIRTIME);
  return { size, design: d, flights, ok };
}

/**
 * The approach speeds (m/s, every WINDOW_STEP) around the design speed that still land soft on a design: in
 * the zone, under MAX_IMPACT_MPS. Slower comes down on the deck, faster past the run-out.
 */
export function speedWindow(d: TableDesign, ground: GroundAlong, designSpeed: number): [number, number] {
  const soft = (v: number): boolean => flyTable(d, ground, v).ok;
  if (!soft(designSpeed)) return [designSpeed, designSpeed];
  let lo = designSpeed;
  let hi = designSpeed;
  while (lo - WINDOW_STEP >= WINDOW_MIN && soft(lo - WINDOW_STEP)) lo -= WINDOW_STEP;
  while (hi + WINDOW_STEP <= WINDOW_MAX && soft(hi + WINDOW_STEP)) hi += WINDOW_STEP;
  // Each edge to within WINDOW_EDGE by bisection between the last soft speed and the next step out.
  const edge = (inside: number, outside: number): number => {
    let a = inside;
    let b = outside;
    while (Math.abs(b - a) > WINDOW_EDGE) {
      const m = 0.5 * (a + b);
      if (soft(m)) a = m;
      else b = m;
    }
    return a;
  };
  if (lo - WINDOW_STEP >= WINDOW_MIN) lo = edge(lo, lo - WINDOW_STEP);
  if (hi + WINDOW_STEP <= WINDOW_MAX) hi = edge(hi, hi + WINDOW_STEP);
  return [lo, hi];
}

const curves = new Map<string, LandingCurve>();

/** The landing curve for a take-off angle and design impact (built once, then shared). */
export function landingCurve(takeoffDeg: number, impactMps: number): LandingCurve {
  const key = `${takeoffDeg}/${impactMps}`;
  let c = curves.get(key);
  if (!c) {
    c = designLanding(takeoffDeg, TABLE_LANDING.deckDropM, impactMps, TABLE_LANDING.designDragPerM, TABLE_LANDING.maxDeg, TABLE_LANDING.stepM, CURVE_SPEED_STEP);
    curves.set(key, c);
  }
  return c;
}

const curveAirtimes = new Map<string, number>();

/**
 * Airtime off a lip at `takeoffDeg` and `speed` onto its landing curve in the lip's own frame, at the design
 * drag: where a laid table's landing is that curve (the snow built above the ground), it is the table's airtime
 * at that speed whatever the site, give or take the site's altitude. Lets the search skip curves that cannot
 * give the size's airtime before laying any table.
 */
function curveAirtime(takeoffDeg: number, impactMps: number, speed: number): number {
  const key = `${takeoffDeg}/${impactMps}/${speed}`;
  const known = curveAirtimes.get(key);
  if (known !== undefined) return known;
  const c = landingCurve(takeoffDeg, impactMps);
  const drag = TABLE_LANDING.designDragPerM;
  let x = 0;
  let y = 0;
  let vx = speed * Math.cos(takeoffDeg * DEG);
  let vy = speed * Math.sin(takeoffDeg * DEG);
  let t = 0;
  while (t < MAX_AIR_S) {
    const v = Math.hypot(vx, vy);
    vx -= drag * v * vx * DT;
    vy -= (PHYS.gravity + drag * v * vy) * DT;
    x += vx * DT;
    y += vy * DT;
    t += DT;
    if (y <= curveAt(c, x).y) break;
  }
  curveAirtimes.set(key, t);
  return t;
}

/** How far a curve's own airtime may sit outside DESIGN_AIRTIME and still be laid (s): altitude moves it about 0.03 s a kilometre. */
const CURVE_AIRTIME_SLACK_S = 0.2;

/** Lip speeds the curves are grown from, this far apart (m/s): fine enough for a smooth curve, four times quicker than the big air's. */
const CURVE_SPEED_STEP = 0.08;

/** Smooth max of a and 0 over +-k: 0 below -k, a above k, a quadratic between (continuous slope). */
function softPlus(a: number, k: number): number {
  if (a >= k) return a;
  if (a <= -k) return 0;
  return ((a + k) * (a + k)) / (4 * k);
}

/**
 * A table laid at one site: on mellow ground first a raised run-in, `inrunM` of snow built up smoothly over
 * the inrun length so the rider stays on a downhill (INRUN.minDeg at the least), then the arc ramp `heightM`
 * above that run-in, pitched to leave at `takeoffDeg` above level, and the landing curve for that angle behind
 * the lip, blended into the ground. Null where the snow would stand taller than `maxBuildM` or the run-out
 * would not come back to the ground.
 */
export function layTable(ground: GroundAlong, heightM: number, takeoffDeg: number, impactMps: number, inrunM: number, maxBuildM: number): TableDesign | null {
  // The raised run-in: eased in and out (smoothstep, steepest 1.5 inrunM / its length), long enough to keep falling.
  let inrunLenM = 0;
  if (inrunM > 0) {
    const fall = (ground(0) - ground(INRUN.probeM)) / INRUN.probeM;
    const spare = fall - Math.tan(INRUN.minDeg * DEG);
    if (!(spare > 0)) return null;
    inrunLenM = Math.max(INRUN.minLenM, (1.5 * inrunM) / spare);
    if (inrunLenM > INRUN.maxLenM) return null;
  }
  // The lip angle to the ground depends on the slope at the lip, which depends on the ramp's length: settle it.
  let arcM = 6;
  let lipRelDeg = 0;
  for (let k = 0; k < 3; k++) {
    const at = inrunLenM + arcM;
    const slope = (ground(at + 0.5) - ground(at - 0.5)) / 1;
    lipRelDeg = lipAngleFor(takeoffDeg, -slope);
    if (!(lipRelDeg > 5 && lipRelDeg < 80)) return null;
    arcM = heightM / Math.tan((lipRelDeg * DEG) / 2);
  }
  const rampM = inrunLenM + arcM;
  const c = landingCurve(takeoffDeg, impactMps);
  const lipY = ground(rampM) + inrunM + heightM;
  const step = TABLE_LANDING.stepM;
  const build: number[] = [];
  let end = -1;
  for (let i = 0; i * step <= TABLE_LANDING.maxBehindM; i++) {
    const x = i * step;
    const b = softPlus(lipY + curveAt(c, x).y - ground(rampM + x), TABLE_LANDING.blendM);
    if (b > maxBuildM) return null;
    build.push(b);
    if (i > 4 && b <= 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const behind = end * step;
  // The deck ends where the curve starts to roll over (its knuckle), never past the run-out.
  const deckM = Math.min(c.knuckleX, behind - 2 * TABLE_LANDING.blendM - 1);
  if (deckM < 1) return null;
  let knuckleM = 0;
  for (let i = 0; i < build.length; i++) knuckleM = Math.max(knuckleM, build[i] ?? 0);
  const d: TableDesign = { lipRelDeg, heightM, rampM, deckM, landM: behind - deckM, knuckleM, build: Float32Array.from(build), buildStepM: step };
  return inrunM > 0 ? { ...d, inrunM, inrunLenM } : d;
}

/** The raised run-in some sites need: how much is tried (m), and its shape. */
export const INRUN = {
  /** Snow under the ramp's foot (m), tried in turn: none first, so a run-in is built only where the slope needs one. */
  heights: [0, 1.5, 3] as readonly number[],
  /** It keeps the run-in falling at least this steeply (degrees). */
  minDeg: 6,
  /** Its length (m): at least, at most, and the stretch of ground its slope is read over. */
  minLenM: 18,
  maxLenM: 45,
  probeM: 30,
} as const;

/**
 * Ranks a passing design: impact margin, airtime nearest the band's middle, then room for a rider who comes in
 * faster than the design (an overshoot past the run-out lands on the bare slope, the hard way), a little for
 * room below it, and the least snow built. Only the two leaders on the cheap score get their window measured.
 */
function scoreOf(c: JumpCheck, window: readonly [number, number] | null): number {
  let margin = Infinity;
  for (const f of c.flights) margin = Math.min(margin, MAX_IMPACT_MPS - f.impact);
  const mid = 0.5 * (DESIGN_AIRTIME[0] + DESIGN_AIRTIME[1]);
  const off = Math.abs((c.flights[1]?.airtime ?? 0) - mid);
  const fast = c.flights[2]?.speed ?? 0;
  const slow = c.flights[0]?.speed ?? 0;
  const above = window ? Math.min(3, window[1] - fast) : 0;
  const below = window ? Math.min(6, slow - window[0]) : 0;
  return 2 * Math.min(margin, 2) - 25 * off + above + 0.2 * below - 0.25 * (c.design.knuckleM ?? 0);
}

/** The ground along a site is read this far apart while designs are searched (m), over this length. */
const SEARCH_GROUND_STEP_M = 0.25;
const SEARCH_GROUND_M = 240;

/**
 * The ground along a site, sampled every SEARCH_GROUND_STEP_M as it is first read and linear between samples:
 * the design search reads it tens of thousands of times. Within a millimetre of the real ground on any
 * heightmap the game makes; the chosen design is checked again on the real ground before it is accepted.
 */
function sampledGround(ground: GroundAlong): GroundAlong {
  const step = SEARCH_GROUND_STEP_M;
  const n = Math.ceil(SEARCH_GROUND_M / step) + 2;
  const h = new Float64Array(n).fill(Number.NaN);
  const at = (i: number): number => {
    let v = h[i] ?? Number.NaN;
    if (Number.isNaN(v)) {
      v = ground(i * step);
      h[i] = v;
    }
    return v;
  };
  return (u) => {
    const x = u / step;
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= n) return ground(u);
    const f = x - i;
    return at(i) * (1 - f) + at(i + 1) * f;
  };
}

/** The best accepted design for a site (a lip at `ground`'s u from 0), with its soft-landing window, or null. */
export function designTable(ground: GroundAlong, size: JumpSize): JumpDesign | null {
  const spec = JUMP_SIZES[size];
  const g = sampledGround(ground);
  const passing: JumpCheck[] = [];
  for (const inrun of INRUN.heights) {
    for (const h of spec.heights) {
      for (const takeoff of spec.takeoffs) {
        for (const impact of TABLE_LANDING.impacts) {
          const air = curveAirtime(takeoff, impact, spec.speeds[1]);
          if (air < DESIGN_AIRTIME[0] - CURVE_AIRTIME_SLACK_S || air > DESIGN_AIRTIME[1] + CURVE_AIRTIME_SLACK_S) continue;
          const d = layTable(g, h, takeoff, impact, inrun, spec.maxBuildM);
          if (!d) continue;
          // The design speed first: most designs fail there, and the other two are not flown.
          const m = flyTable(d, g, spec.speeds[1]);
          if (!m.ok || m.airtime < DESIGN_AIRTIME[0] || m.airtime > DESIGN_AIRTIME[1]) continue;
          const c = checkTable(d, g, size);
          if (c.ok) passing.push(c);
        }
      }
    }
    // Least snow first: a site that takes a table without a raised run-in (or with a lower one) keeps it.
    if (passing.length > 0) break;
  }
  if (passing.length === 0) return null;
  // The leaders on the cheap score are checked again on the real ground, and get their speed window measured.
  passing.sort((a, b) => scoreOf(b, null) - scoreOf(a, null));
  let best: JumpDesign | null = null;
  let bestScore = -Infinity;
  let measured = 0;
  for (const p of passing) {
    if (measured >= 2) break;
    const c = checkTable(p.design, ground, size);
    if (!c.ok) continue;
    measured++;
    const design: TableDesign = { ...c.design, sweetM: c.flights[1]?.landU ?? 0 };
    const window = speedWindow(design, ground, spec.speeds[1]);
    const score = scoreOf(c, window);
    if (score > bestScore) {
      bestScore = score;
      best = { ...c, design, window };
    }
  }
  return best;
}

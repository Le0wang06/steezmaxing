// Park jumps designed and accepted by trajectory, not by eye.
//
// A tabletop (snowFeatures.ts, kind 'table') is a ramp to a lip, a deck at lip height and a landing that
// eases back to the natural slope. Whether it is a good jump depends on the slope it sits on and the speed
// it is hit at, so each one is checked by flying it: the game's own gravity and air drag (physics.ts:
// PHYS.gravity, an upright snowboarder's CdA, air density at the lip's altitude, PHYS.mass), launched from
// the lip along the built surface at each of three approach speeds, over the real ground under it.
//
// A flight is accepted when
//   - it comes down on the landing (past the knuckle at the end of the deck, before the landing ends),
//   - the landing surface where it touches down lines up with the flight path within MAX_LANDING_DEG,
// A jump is accepted when all three of its approach speeds are, and the airtime at its middle (design)
// speed is inside the size's band (small 0.6-0.9 s, medium 1.2-2.0 s, large 2.0-3.0 s). designTable searches lip angle, height,
// deck and landing length for the design with the most landing-angle margin that passes; null when none
// does (the site is skipped).

import { PHYS, BOARD_PHYS, airDensity } from '../physics/physics.ts';
import { tableProfile, tableRound, type TableDesign } from './snowFeatures.ts';

export type JumpSize = 'small' | 'medium' | 'large';

export interface JumpSizeSpec {
  /** Speeds at the lip it must work for: slow, mid, fast (m/s). */
  readonly speeds: readonly [number, number, number];
  /** Accepted airtime (s). */
  readonly airtime: readonly [number, number];
  /** Search ranges: lip height (m), deck length (m), landing length (m), lip angle to the ground (deg). */
  readonly heights: readonly number[];
  readonly decks: readonly number[];
  readonly lands: readonly number[];
  readonly lips: readonly number[];
  /** Half width of the table (m). */
  readonly halfWidth: number;
}

export const JUMP_SIZES: Readonly<Record<JumpSize, JumpSizeSpec>> = {
  small: { speeds: [8.5, 9.5, 10.5], airtime: [0.6, 0.9], heights: [0.8, 1, 1.2, 1.4], decks: [1, 2, 3, 4, 5], lands: [5, 7, 9, 11], lips: [16, 20, 24, 28, 32], halfWidth: 6 },
  medium: { speeds: [12, 13, 14], airtime: [1.2, 2.0], heights: [1.5, 2, 2.5, 3], decks: [4, 6, 8, 10, 12], lands: [9, 12, 15, 18, 22], lips: [20, 23, 26, 30, 34], halfWidth: 8 },
  large: { speeds: [16, 17, 18], airtime: [2.0, 3.0], heights: [2.5, 3.25, 4, 4.75, 6, 7.5], decks: [8, 11, 14, 17, 20], lands: [18, 23, 28, 33, 38], lips: [24, 28, 32, 36, 40], halfWidth: 10 },
};

/** Largest accepted angle between the flight path and the landing surface at touchdown (degrees). */
export const MAX_LANDING_DEG = 15;
/** Least takeoff angle above horizontal (degrees): a jump sends the rider up, not off a drop. */
export const MIN_TAKEOFF_DEG = 3;
/** Flight integration step (s): the physics' own 120 Hz. */
const DT = 1 / 120;
/** Ramp length for a lip height and angle: the transition is this many times the straight ramp it replaces. */
const RAMP_STRETCH = 1.8;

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
  /** Takeoff angle above horizontal (degrees). */
  readonly takeoffDeg: number;
  readonly ok: boolean;
}

export interface JumpCheck {
  readonly size: JumpSize;
  readonly design: TableDesign;
  readonly flights: readonly Flight[];
  readonly ok: boolean;
}

/** A design from its numbers, the ramp sized for the lip angle. */
export function tableFor(heightM: number, lipRelDeg: number, deckM: number, landM: number): TableDesign {
  const rampM = (RAMP_STRETCH * heightM) / Math.tan((lipRelDeg * Math.PI) / 180);
  return { lipRelDeg, heightM, rampM, deckM, landM };
}

/** Surface height (ground plus table) along the centre line. */
function surface(d: TableDesign, ground: GroundAlong, u: number): number {
  return ground(u) + tableProfile(d, u);
}

/** Flies a table at `speed` from its lip; the landing zone is from the knuckle to the end of the landing. */
export function flyTable(d: TableDesign, ground: GroundAlong, speed: number): Flight {
  const lipU = d.rampM;
  const e = 0.05;
  // The surface direction just before the lip.
  const slope = (surface(d, ground, lipU - e) - surface(d, ground, lipU - 2 * e - 0.1)) / (e + 0.1);
  const takeoff = Math.atan(slope);
  let u = lipU;
  let y = surface(d, ground, lipU) + 0.01;
  let vu = speed * Math.cos(takeoff);
  let vy = speed * Math.sin(takeoff);
  const cda = BOARD_PHYS.cdaUpright;
  const end = d.rampM + d.deckM + d.landM;
  let t = 0;
  // At most 6 s of air (a jump that flies longer is far outside every band).
  while (t < 6) {
    const v = Math.hypot(vu, vy);
    const k = v > 1e-6 ? ((airDensity(y) * cda * v * v) / (2 * PHYS.mass) / v) * DT : 0;
    vy -= PHYS.gravity * DT;
    vu -= vu * k;
    vy -= vy * k;
    const nu = u + vu * DT;
    const ny = y + vy * DT;
    t += DT;
    const below = ny - surface(d, ground, nu);
    if (below <= 0) {
      // Interpolate the crossing within the step.
      const above = y - surface(d, ground, u);
      const f = above / Math.max(1e-9, above - below);
      u += (nu - u) * f;
      t -= DT * (1 - f);
      break;
    }
    u = nu;
    y = ny;
  }
  const s0 = surface(d, ground, u - 0.25);
  const s1 = surface(d, ground, u + 0.25);
  const surfaceDeg = (Math.atan((s0 - s1) / 0.5) * 180) / Math.PI;
  const pathDeg = (Math.atan2(-vy, vu) * 180) / Math.PI;
  const diffDeg = Math.abs(pathDeg - surfaceDeg);
  // From the knuckle's middle to where the landing's foot starts to round off.
  const k = tableRound(d.landM);
  const zone: [number, number] = [d.rampM + d.deckM + 0.5 * k, end - k];
  const inZone = u >= zone[0] && u <= zone[1];
  const takeoffDeg = (takeoff * 180) / Math.PI;
  const ok = inZone && diffDeg <= MAX_LANDING_DEG && takeoffDeg >= MIN_TAKEOFF_DEG;
  return { speed, airtime: t, landU: u, zone, pathDeg, surfaceDeg, diffDeg, takeoffDeg, ok };
}

/** Flies a design at its size's three speeds. */
export function checkTable(d: TableDesign, ground: GroundAlong, size: JumpSize): JumpCheck {
  const spec = JUMP_SIZES[size];
  const flights = spec.speeds.map((v) => flyTable(d, ground, v));
  const design = flights[1];
  const inBand = design !== undefined && design.airtime >= spec.airtime[0] && design.airtime <= spec.airtime[1];
  return { size, design: d, flights, ok: inBand && flights.every((f) => f.ok) };
}

/**
 * The best accepted design for a site (most landing-angle margin at the worst of the three speeds, then the
 * airtime nearest the band's middle), or null when no design in the search passes at all three speeds.
 */
export function designTable(ground: GroundAlong, size: JumpSize): JumpCheck | null {
  const spec = JUMP_SIZES[size];
  const mid = 0.5 * (spec.airtime[0] + spec.airtime[1]);
  let best: JumpCheck | null = null;
  let bestScore = -Infinity;
  for (const h of spec.heights) {
    for (const lip of spec.lips) {
      for (const deck of spec.decks) {
        for (const land of spec.lands) {
          const d = tableFor(h, lip, deck, land);
          // The design speed first: most designs fail there, and the other two are not flown.
          const m = flyTable(d, ground, spec.speeds[1]);
          if (!m.ok || m.airtime < spec.airtime[0] || m.airtime > spec.airtime[1]) continue;
          const c = checkTable(d, ground, size);
          if (!c.ok) continue;
          let margin = Infinity;
          for (const f of c.flights) margin = Math.min(margin, MAX_LANDING_DEG - f.diffDeg);
          const off = Math.abs((c.flights[1]?.airtime ?? 0) - mid);
          const score = margin - 4 * off;
          if (score > bestScore) {
            bestScore = score;
            best = c;
          }
        }
      }
    }
  }
  return best;
}

/** Total length of a design (m). */
export function tableLength(d: TableDesign): number {
  return d.rampM + d.deckM + d.landM;
}

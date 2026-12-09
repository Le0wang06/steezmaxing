// Where a resort's props stand: lift towers, stations, cables and the chairs and cabins on them, piste
// marker poles and safety nets, worked out from a mountain's OpenStreetMap package (public/mountains/<id>.json,
// © OpenStreetMap contributors, ODbL) and the ground. Pure: no three.js, no I/O; resortProps.ts draws it.
//
// The package's lift lines hold only their stations and the points where a line bends (OSM pylons are points
// and are left out of it), so towers are placed here: at every bend, then evenly at the lift type's usual
// spacing, then more wherever the sagging cable would pass too close over a rise in the ground.
// Piste poles stand along both edges of every piste line, coloured by difficulty in the local convention
// (North America: green, blue, black; elsewhere: blue, red, black), and orange nets guard the outside of
// sharp bends.

import type { PackageLift, PackagePiste, PisteDifficulty, LiftType } from '../geospatial/mountainPackage.ts';

export interface PropGround {
  heightAt(x: number, z: number): number;
}

/** What one lift type looks like. */
export interface LiftLook {
  /** Tower height above the ground and the most metres between towers (0: no towers). */
  readonly towerM: number;
  readonly spanM: number;
  /** Least clearance of the cable over the ground between towers, metres. */
  readonly clearM: number;
  /** Metres between the up and the down cable (0: one cable). */
  readonly gaugeM: number;
  /** Station box: length along the line, height, width; the cable leaves it at cableM. */
  readonly station: readonly [number, number, number];
  readonly cableM: number;
  /** Carriers (0 none, 1 chair, 2 cabin, 3 big cabin) and metres between them along each cable. */
  readonly carrier: 0 | 1 | 2 | 3;
  readonly carrierEveryM: number;
}

const CHAIR: LiftLook = { towerM: 11, spanM: 140, clearM: 6, gaugeM: 5, station: [12, 5, 9], cableM: 5.5, carrier: 1, carrierEveryM: 24 };
const GONDOLA: LiftLook = { towerM: 15, spanM: 220, clearM: 8, gaugeM: 6, station: [22, 8, 14], cableM: 6.5, carrier: 2, carrierEveryM: 70 };
const CABLE_CAR: LiftLook = { towerM: 32, spanM: 900, clearM: 15, gaugeM: 10, station: [18, 11, 14], cableM: 9, carrier: 3, carrierEveryM: 0 };
const DRAG: LiftLook = { towerM: 7, spanM: 90, clearM: 2.5, gaugeM: 0, station: [5, 3.2, 4], cableM: 3, carrier: 0, carrierEveryM: 0 };
const ROPE: LiftLook = { towerM: 2.2, spanM: 50, clearM: 0.8, gaugeM: 0, station: [3, 2.4, 3], cableM: 1.2, carrier: 0, carrierEveryM: 0 };
const GOODS: LiftLook = { towerM: 12, spanM: 260, clearM: 6, gaugeM: 0, station: [6, 4, 5], cableM: 3.5, carrier: 0, carrierEveryM: 0 };
const NONE: LiftLook = { towerM: 0, spanM: 0, clearM: 0, gaugeM: 0, station: [3, 2.4, 3], cableM: 0, carrier: 0, carrierEveryM: 0 };

export const LIFT_LOOKS: Readonly<Record<LiftType, LiftLook>> = {
  cable_car: CABLE_CAR,
  gondola: GONDOLA,
  mixed_lift: GONDOLA,
  chair_lift: CHAIR,
  drag_lift: DRAG,
  't-bar': DRAG,
  'j-bar': DRAG,
  platter: DRAG,
  rope_tow: ROPE,
  magic_carpet: NONE,
  zip_line: NONE,
  goods: GOODS,
};

export const RESORT = {
  /** The cable sags this share of the span at its middle. */
  sag: 0.012,
  /** Ground samples along a span for the clearance check, metres apart. */
  sampleM: 10,
  /** A span shorter than this is never split again, metres. */
  minSpanM: 30,
  /** Piste poles: metres from the piste line to each edge, and between poles along it. */
  pisteHalfWidthM: 14,
  poleEveryM: 40,
  /** A piste bend sharper than this (degrees over poleEveryM) gets a net on its outside. */
  netTurnDeg: 32,
  netLenM: 14,
  netPanelM: 3.5,
  /** Cable pieces per span (it sags, so it is not one straight segment). */
  cablePieces: 8,
  /** Upper bounds, so one huge package cannot run away with memory. */
  maxTowers: 4000,
  maxPoles: 30_000,
  maxCarriers: 6000,
} as const;

/** Pole colour codes, in the order resortProps.ts gives colours. */
export const POLE_COLOURS = ['green', 'blue', 'red', 'black', 'orange'] as const;
export type PoleColour = (typeof POLE_COLOURS)[number];

/** The marker colour of a piste of this difficulty, by the mountain's country (ISO code). */
export function poleColour(difficulty: PisteDifficulty | undefined, country: string): PoleColour {
  const northAmerica = country === 'US' || country === 'CA';
  switch (difficulty) {
    case 'novice':
      return 'green';
    case 'easy':
      return northAmerica ? 'green' : 'blue';
    case 'intermediate':
      return northAmerica ? 'blue' : 'red';
    case 'advanced':
    case 'expert':
      return 'black';
    case 'freeride':
    case undefined:
      return 'orange';
  }
}

/** A placed prop: position (ground height at its foot), heading of its x axis (radians, from +x towards +z). */
export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

export interface Tower extends Placed {
  readonly heightM: number;
  /** Crossarm length (the gauge plus a little), metres. */
  readonly armM: number;
}

export interface Station extends Placed {
  readonly size: readonly [number, number, number];
}

export interface Carrier extends Placed {
  readonly kind: 1 | 2 | 3;
}

export interface Pole extends Placed {
  readonly colour: number;
}

export interface Net extends Placed {
  readonly lenM: number;
}

export interface ResortLayout {
  readonly towers: Tower[];
  readonly stations: Station[];
  /** Line segments (x, y, z pairs) of every cable. */
  readonly cables: Float32Array;
  readonly carriers: Carrier[];
  readonly poles: Pole[];
  readonly nets: Net[];
}

/** A lift or piste line in world metres (x, z pairs), with the package entry it came from. */
export interface LiftLine {
  readonly type: LiftType;
  readonly xz: readonly number[];
}

export interface PisteLine {
  readonly difficulty?: PisteDifficulty;
  readonly area?: true;
  readonly xz: readonly number[];
}

/** Package lift and piste lines in world metres: `toWorld` maps a package point (x, z) to the world. */
export function packageLines(
  lifts: readonly PackageLift[],
  pistes: readonly PackagePiste[],
  toWorld: (x: number, z: number) => { x: number; z: number },
): { lifts: LiftLine[]; pistes: PisteLine[] } {
  const conv = (pts: readonly number[]): number[] => {
    const out: number[] = [];
    for (let k = 0; k + 2 < pts.length; k += 3) {
      const w = toWorld(pts[k] ?? 0, pts[k + 1] ?? 0);
      out.push(w.x, w.z);
    }
    return out;
  };
  return {
    lifts: lifts.map((l) => ({ type: l.type, xz: conv(l.pts) })),
    pistes: pistes.map((p) => ({ ...(p.difficulty ? { difficulty: p.difficulty } : {}), ...(p.area ? { area: true as const } : {}), xz: conv(p.pts) })),
  };
}

/** A point of a line as a tower or station: position on the line, and the ground under it. */
interface LinePoint {
  readonly x: number;
  readonly z: number;
  /** Cable height here (world y). */
  readonly top: number;
}

function cableY(a: LinePoint, b: LinePoint, t: number, span: number): number {
  return a.top + (b.top - a.top) * t - RESORT.sag * span * 4 * t * (1 - t);
}

/**
 * Towers between two cable points: the span is split at its worst point while the cable would pass under
 * `clearM` over the ground, so a tower stands on every rise the cable would otherwise touch.
 */
function splitSpan(ground: PropGround, look: LiftLook, a: LinePoint, b: LinePoint, out: LinePoint[], depth: number): void {
  const span = Math.hypot(b.x - a.x, b.z - a.z);
  if (span < RESORT.minSpanM * 2 || depth > 12) return;
  const n = Math.max(2, Math.ceil(span / RESORT.sampleM));
  let worst = 0;
  let worstT = -1;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const lack = ground.heightAt(x, z) + look.clearM - cableY(a, b, t, span);
    if (lack > worst) {
      worst = lack;
      worstT = t;
    }
  }
  if (worstT < 0) return;
  // Keep the new tower off the ends of the span.
  const t = Math.min(1 - RESORT.minSpanM / span, Math.max(RESORT.minSpanM / span, worstT));
  const x = a.x + (b.x - a.x) * t;
  const z = a.z + (b.z - a.z) * t;
  const mid: LinePoint = { x, z, top: ground.heightAt(x, z) + look.towerM };
  splitSpan(ground, look, a, mid, out, depth + 1);
  out.push(mid);
  splitSpan(ground, look, mid, b, out, depth + 1);
}

/** The cable points of one lift, from the bottom station to the top: stations, then towers in between. */
function liftPoints(ground: PropGround, line: LiftLine, look: LiftLook): LinePoint[] {
  const xz = line.xz;
  const n = Math.floor(xz.length / 2);
  const at = (k: number, top: number): LinePoint => {
    const x = xz[k * 2] ?? 0;
    const z = xz[k * 2 + 1] ?? 0;
    return { x, z, top: ground.heightAt(x, z) + top };
  };
  // Stations, bends, and evenly spaced towers between them.
  const even: LinePoint[] = [at(0, look.cableM)];
  for (let k = 1; k < n; k++) {
    const a = even[even.length - 1] as LinePoint;
    const last = k === n - 1;
    const bx = xz[k * 2] ?? 0;
    const bz = xz[k * 2 + 1] ?? 0;
    const span = Math.hypot(bx - a.x, bz - a.z);
    const parts = Math.max(1, Math.ceil(span / look.spanM));
    for (let i = 1; i < parts; i++) {
      const x = a.x + ((bx - a.x) * i) / parts;
      const z = a.z + ((bz - a.z) * i) / parts;
      even.push({ x, z, top: ground.heightAt(x, z) + look.towerM });
    }
    even.push(at(k, last ? look.cableM : look.towerM));
  }
  // More towers wherever the cable would scrape a rise.
  const out: LinePoint[] = [even[0] as LinePoint];
  for (let k = 1; k < even.length; k++) {
    const a = out[out.length - 1] as LinePoint;
    const b = even[k] as LinePoint;
    splitSpan(ground, look, a, b, out, 0);
    out.push(b);
  }
  return out;
}

function headingOf(ax: number, az: number, bx: number, bz: number): number {
  return Math.atan2(bz - az, bx - ax);
}

/** Lays out every prop of a resort. Deterministic: the same lines and ground give the same layout. */
export function layoutResort(ground: PropGround, lifts: readonly LiftLine[], pistes: readonly PisteLine[], country: string, keep: (x: number, z: number) => boolean): ResortLayout {
  const towers: Tower[] = [];
  const stations: Station[] = [];
  const cables: number[] = [];
  const carriers: Carrier[] = [];
  for (const line of lifts) {
    if (line.xz.length < 4) continue;
    const look = LIFT_LOOKS[line.type];
    const pts = look.towerM > 0 ? liftPoints(ground, line, look) : [];
    const n = Math.floor(line.xz.length / 2);
    // Stations at both ends, facing along the line.
    for (const end of [0, n - 1]) {
      const other = end === 0 ? 1 : n - 2;
      const x = line.xz[end * 2] ?? 0;
      const z = line.xz[end * 2 + 1] ?? 0;
      const yaw = headingOf(x, z, line.xz[other * 2] ?? 0, line.xz[other * 2 + 1] ?? 0);
      const [l, , w] = look.station;
      // Stand on the lowest corner, so no corner floats.
      let y = Infinity;
      for (const [su, sv] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const) {
        const cx = x + Math.cos(yaw) * su * l - Math.sin(yaw) * sv * w;
        const cz = z + Math.sin(yaw) * su * l + Math.cos(yaw) * sv * w;
        y = Math.min(y, ground.heightAt(cx, cz));
      }
      stations.push({ x, y, z, yaw, size: look.station });
    }
    if (pts.length < 2) continue;
    for (let k = 1; k + 1 < pts.length && towers.length < RESORT.maxTowers; k++) {
      const p = pts[k] as LinePoint;
      // No tower in a cleared race corridor or on the free-ride line (the cable still spans it).
      if (!keep(p.x, p.z)) continue;
      const prev = pts[k - 1] as LinePoint;
      const next = pts[k + 1] as LinePoint;
      towers.push({ x: p.x, y: p.top - look.towerM, z: p.z, yaw: headingOf(prev.x, prev.z, next.x, next.z), heightM: look.towerM, armM: Math.max(1.2, look.gaugeM + 1) });
    }
    // Cables: the up and the down line (or one), each span in sagging pieces; carriers hung along them.
    const longest = look.carrier === 3 ? longestSpan(pts) : -1;
    const sides = look.gaugeM > 0 ? [-0.5, 0.5] : [0];
    for (const side of sides) {
      let carried = side > 0 ? look.carrierEveryM / 2 : 0;
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k] as LinePoint;
        const b = pts[k + 1] as LinePoint;
        const span = Math.hypot(b.x - a.x, b.z - a.z);
        if (span < 1e-3) continue;
        const yaw = headingOf(a.x, a.z, b.x, b.z);
        const ox = -Math.sin(yaw) * side * look.gaugeM;
        const oz = Math.cos(yaw) * side * look.gaugeM;
        for (let i = 0; i < RESORT.cablePieces; i++) {
          for (const t of [i / RESORT.cablePieces, (i + 1) / RESORT.cablePieces]) {
            cables.push(a.x + (b.x - a.x) * t + ox, cableY(a, b, t, span), a.z + (b.z - a.z) * t + oz);
          }
        }
        if (look.carrier === 0) continue;
        if (look.carrier === 3) {
          // A cable car: one cabin on each cable, partway up the longest span.
          if (k === longest && carriers.length < RESORT.maxCarriers) {
            const t = side > 0 ? 0.3 : 0.62;
            carriers.push({ x: a.x + (b.x - a.x) * t + ox, y: cableY(a, b, t, span), z: a.z + (b.z - a.z) * t + oz, yaw, kind: 3 });
          }
          continue;
        }
        for (; carried < span && carriers.length < RESORT.maxCarriers; carried += look.carrierEveryM) {
          const t = carried / span;
          // Not inside a station.
          if ((k === 0 && carried < look.station[0]) || (k === pts.length - 2 && span - carried < look.station[0])) continue;
          carriers.push({ x: a.x + (b.x - a.x) * t + ox, y: cableY(a, b, t, span), z: a.z + (b.z - a.z) * t + oz, yaw, kind: look.carrier });
        }
        carried -= span;
      }
    }
  }
  const { poles, nets } = markPistes(ground, pistes, country, keep);
  return { towers, stations, cables: new Float32Array(cables), carriers, poles, nets };
}

function longestSpan(pts: readonly LinePoint[]): number {
  let best = 0;
  let bestK = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k] as LinePoint;
    const b = pts[k + 1] as LinePoint;
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (d > best) {
      best = d;
      bestK = k;
    }
  }
  return bestK;
}

/** Poles along both edges of every piste line, and nets on the outside of its sharp bends. */
function markPistes(ground: PropGround, pistes: readonly PisteLine[], country: string, keep: (x: number, z: number) => boolean): { poles: Pole[]; nets: Net[] } {
  const poles: Pole[] = [];
  const nets: Net[] = [];
  const every = RESORT.poleEveryM;
  const hw = RESORT.pisteHalfWidthM;
  for (const p of pistes) {
    // An area piste is a ring around a whole slope; its outline is not a line down it.
    if (p.area || p.xz.length < 4) continue;
    const colour = POLE_COLOURS.indexOf(poleColour(p.difficulty, country));
    const samples = resample(p.xz, every);
    for (let k = 0; k < samples.length; k++) {
      const s = samples[k] as { x: number; z: number; dx: number; dz: number };
      for (const side of [-1, 1]) {
        const x = s.x - s.dz * hw * side;
        const z = s.z + s.dx * hw * side;
        if (poles.length >= RESORT.maxPoles || !keep(x, z)) continue;
        poles.push({ x, y: ground.heightAt(x, z), z, yaw: 0, colour });
      }
      // A sharp bend: a net on its outside, along the line.
      const prev = samples[k - 1];
      const next = samples[k + 1];
      if (!prev || !next) continue;
      const turn = Math.atan2(prev.dx * next.dz - prev.dz * next.dx, prev.dx * next.dx + prev.dz * next.dz);
      if (Math.abs(turn) * (180 / Math.PI) < RESORT.netTurnDeg) continue;
      const side = turn > 0 ? -1 : 1;
      const cx = s.x - s.dz * (hw + 2) * side;
      const cz = s.z + s.dx * (hw + 2) * side;
      // In short panels, each on the ground under it (a net runs down the slope).
      const panels = Math.ceil(RESORT.netLenM / RESORT.netPanelM);
      for (let i = 0; i < panels; i++) {
        const along = (i + 0.5 - panels / 2) * RESORT.netPanelM;
        const x = cx + s.dx * along;
        const z = cz + s.dz * along;
        if (!keep(x, z)) continue;
        nets.push({ x, y: ground.heightAt(x, z), z, yaw: Math.atan2(s.dz, s.dx), lenM: RESORT.netPanelM });
      }
    }
  }
  return { poles, nets };
}

/** Points every `step` metres along a polyline (x, z pairs), with the unit direction there. */
export function resample(xz: readonly number[], step: number): Array<{ x: number; z: number; dx: number; dz: number }> {
  const out: Array<{ x: number; z: number; dx: number; dz: number }> = [];
  const n = Math.floor(xz.length / 2);
  let carry = 0;
  for (let k = 0; k + 1 < n; k++) {
    const ax = xz[k * 2] ?? 0;
    const az = xz[k * 2 + 1] ?? 0;
    const bx = xz[k * 2 + 2] ?? 0;
    const bz = xz[k * 2 + 3] ?? 0;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    for (; carry <= len; carry += step) out.push({ x: ax + dx * carry, z: az + dz * carry, dx, dz });
    carry -= len;
  }
  return out;
}

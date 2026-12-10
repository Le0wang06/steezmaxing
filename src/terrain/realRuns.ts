// The real runs of a mountain as playable trails: the OpenStreetMap pistes baked into public/trails/<id>.json
// (pisteData.ts) become trail plans with fixed centre lines (trails.ts grooms and presses them in, exactly as it
// does a generated line). Pure, no three.js: the game, tools/terrain/trail-map.ts and the unit tests share it.
//
// 1. Runs: the OSM pieces of one named run are chained end to start into one line (a run is often several ways),
//    its class read from `piste:difficulty`, its grooming from `piste:grooming` (classic grooms; mogul, backcountry
//    and none stay natural; untagged expert and freeride runs stay natural), its half width from `width` when
//    mapped, else from the piste area it lies in, else the class's.
// 2. Centre line: the OSM line resampled every TRAIL_POINT_M and lightly smoothed (corners rounded over a few
//    metres), so it stays within a couple of metres of the mapped line.
// 3. Network: from the rider's start, the entry is the best nearby point on a run below it (near, groomed, open,
//    near the run's top), reached by a short lead-in the trail walker finds; from there every run the rider can
//    flow into (a run whose top, or any point, lies within REAL_RUNS.joinM of a run already reached, and not
//    above it) is a candidate, and the longest candidate (open, named, groomed weigh more) is laid next, until the
//    run or length budget is spent.
// 4. Park: the OSM terrain parks nearest the start are laid as park runs, each with the table cycle (small,
//    medium, large); the first few other groomed runs get small and medium tables, the rest none. When no mapped
//    park is long and steep enough for the large tables, the longest groomed run at a slopestyle pitch carries
//    the cycle too.

import { TRAIL_CLASSES, TRAIL_POINT_M, type TrailClass, type TrailGround, type TrailPlan } from '../environment/trails.ts';
import type { PisteRun, RunDifficulty } from './pisteData.ts';

export const REAL_RUNS = {
  /** Most runs laid, and most total length (m): the shape every bake and physics window carries. */
  maxRuns: 18,
  maxTotalM: 32_000,
  /** A run joins another where its top (or any point) comes this close to the other's line (m). */
  joinM: 35,
  /** The entry is looked for this far from the start (m). */
  entryReachM: 2500,
  /** Runs (or what is left of them below a junction) shorter than this are passed through, not laid (m). */
  minRunM: 120,
  /** Groomed runs other than the park run that get a jump line. */
  jumpRuns: 3,
  /** Less groomed mapped run than this (m, lead-in not counted) and the mountain gets the generated lines instead. */
  minGroomedM: 3000,
  /** Long runs (at least landmarkMinM) the network did not reach but that lie below the start: this many are laid too. */
  landmarkRuns: 3,
  landmarkMinM: 1500,
  /** Terrain parks laid, nearest the start first. */
  maxParks: 2,
  /** A run other than the entry fades out within this much beyond its reach of the start (m), so the start never moves. */
  startClearM: 40,
  /** Centre line smoothing: passes of a 1-2-1 average over points TRAIL_POINT_M apart. */
  smoothPasses: 3,
  /**
   * Most the groomer cuts or fills on a mapped run (m): enough to carry it smoothly over the gullies and steps the
   * tiles show under real runs (measured with tools/terrain/runs-report.ts: at 2.2 m a 15 m gully under a cat track
   * leaves a 7 m bump; at 10 m the worst bump on any mapped mountain is 0.35 m, and on all but two under 0.2 m).
   */
  cutM: 10,
  /** A groomed run is cut where its ground falls more than this over 20 m (degrees): no groomer holds it. */
  cliffDeg: 40,
  /** An advanced run with no grooming tag steeper than this (median, degrees) is left natural. */
  groomMaxDeg: 24,
  /** Analysis spacing for joins and the entry search (m). */
  probeM: 10,
} as const;

const CLASS_OF: Readonly<Record<RunDifficulty, TrailClass>> = {
  novice: 'green',
  easy: 'green',
  intermediate: 'blue',
  advanced: 'black',
  expert: 'expert',
  freeride: 'expert',
};
const GROOMED = /^(classic|skating|classic\+skating|classic;skating|scooter)$/;
const NATURAL = /^(mogul|backcountry|no|none)$/;

export interface XZ {
  readonly x: number;
  readonly z: number;
}

/** One named run, its OSM pieces chained into one line running downhill. */
export interface RealRun {
  /** The name as shown (mapper notes such as "(CLOSED FOR 2027)" left out); empty when unnamed. */
  readonly name: string;
  readonly osm: readonly number[];
  readonly cls: TrailClass;
  readonly groomed: boolean;
  readonly park: boolean;
  /** `piste:grooming` says how it is kept (classic, mogul, ...); untagged runs are judged by class and pitch. */
  readonly groomTagged: boolean;
  /** The mapped name says the run is closed: still laid, picked last. */
  readonly closed: boolean;
  readonly halfWidth: number;
  /** The mapped line, downhill, as baked (points a few to tens of metres apart). */
  readonly line: readonly XZ[];
  readonly lengthM: number;
}

/** A mapped name as shown: without the mappers' notes in brackets about closures. */
export function displayName(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/\s*\([^)]*\bclosed\b[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A run's name without the part suffix (" - Upper", " - Lower", ...), so the parts of one run chain into it. */
export function baseName(name: string): string {
  return name.replace(/\s*[-–]\s*(upper|lower|middle|mid|top|bottom)$/i, '').trim();
}

const pointsOf = (xz: readonly number[]): XZ[] => {
  const out: XZ[] = [];
  for (let i = 0; i + 1 < xz.length; i += 2) out.push({ x: xz[i] ?? 0, z: xz[i + 1] ?? 0 });
  return out;
};

export function polylineLength(line: readonly XZ[]): number {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.z - line[i - 1]!.z);
  return s;
}

/** Points `step` metres apart along a polyline, both ends kept. */
export function resample(line: readonly XZ[], step: number): XZ[] {
  const first = line[0];
  if (!first) return [];
  const out: XZ[] = [{ x: first.x, z: first.z }];
  let carry = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (seg === 0) continue;
    let along = step - carry;
    while (along <= seg) {
      out.push({ x: a.x + ((b.x - a.x) * along) / seg, z: a.z + ((b.z - a.z) * along) / seg });
      along += step;
    }
    carry = seg - (along - step);
  }
  const last = line[line.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.z - tail.z) > step * 0.25) out.push({ x: last.x, z: last.z });
  return out;
}

/** The trail's centre line: resampled every TRAIL_POINT_M, then a few 1-2-1 passes round the corners (ends kept). */
export function centreline(line: readonly XZ[], passes: number = REAL_RUNS.smoothPasses): XZ[] {
  let pts = resample(line, TRAIL_POINT_M);
  for (let r = 0; r < passes; r++) {
    pts = pts.map((p, i) => {
      const a = pts[i - 1];
      const c = pts[i + 1];
      return a && c ? { x: 0.25 * a.x + 0.5 * p.x + 0.25 * c.x, z: 0.25 * a.z + 0.5 * p.z + 0.25 * c.z } : p;
    });
  }
  return pts;
}

/** Distance from (x, z) to a polyline. */
export function distanceToLine(line: readonly XZ[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  if (line.length === 1) best = Math.hypot(x - line[0]!.x, z - line[0]!.z);
  return best;
}

function insideRing(ring: readonly XZ[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** Half width from the piste areas a line lies in: the median distance to the area's edge, when most of the line is in one. */
function areaHalfWidth(line: readonly XZ[], areas: readonly (readonly XZ[])[]): number | null {
  if (areas.length === 0) return null;
  const samples = resample(line, 20);
  const d: number[] = [];
  for (const p of samples) {
    const ring = areas.find((r) => insideRing(r, p.x, p.z));
    if (ring) d.push(distanceToLine([...ring, ring[0]!], p.x, p.z));
  }
  if (d.length < Math.max(3, samples.length * 0.6)) return null;
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)] ?? null;
}

const median = (list: readonly number[]): number | undefined => {
  if (list.length === 0) return undefined;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** The file's runs as named runs: pieces chained, class, grooming and width settled. */
export function realRunsFrom(pieces: readonly PisteRun[]): RealRun[] {
  const lines = pieces.filter((p) => !p.area && p.xz.length >= 4);
  const areas = pieces.filter((p) => p.area).map((p) => pointsOf(p.xz));
  const groups = new Map<string, PisteRun[]>();
  for (const p of lines) {
    const name = baseName(displayName(p.name));
    const key = name ? `${name.toLowerCase()}|${p.park ? 'park' : ''}` : `osm:${p.osm}:${p.xz[0]}:${p.xz[1]}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const out: RealRun[] = [];
  const JOIN = 25;
  for (const group of groups.values()) {
    // Chains: start from the unused piece whose top is not another piece's end, and keep adding the piece
    // whose top lies nearest the chain's end (within JOIN metres).
    const left = group.map((p) => ({ p, pts: pointsOf(p.xz) }));
    while (left.length > 0) {
      const endsNear = (q: XZ): boolean => left.some((o) => Math.hypot(o.pts[o.pts.length - 1]!.x - q.x, o.pts[o.pts.length - 1]!.z - q.z) < JOIN);
      let head = left.findIndex((o) => !endsNear(o.pts[0]!));
      if (head < 0) head = 0;
      const chain = left.splice(head, 1);
      for (;;) {
        const end = chain[chain.length - 1]!.pts;
        const tail = end[end.length - 1]!;
        let best = -1;
        let bestD = JOIN;
        left.forEach((o, i) => {
          const d = Math.hypot(o.pts[0]!.x - tail.x, o.pts[0]!.z - tail.z);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        if (best < 0) break;
        chain.push(...left.splice(best, 1));
      }
      const line: XZ[] = [];
      for (const c of chain) for (const q of c.pts) if (!line.length || Math.hypot(q.x - line[line.length - 1]!.x, q.z - line[line.length - 1]!.z) > 0.5) line.push(q);
      const first = chain[0]!.p;
      const diffs = chain.map((c) => c.p.diff).filter((d): d is RunDifficulty => d !== undefined);
      const diff = diffs[0];
      const cls: TrailClass = diff ? CLASS_OF[diff] : 'blue';
      const park = chain.some((c) => c.p.park);
      const grooms = chain.map((c) => c.p.groom ?? '');
      const groomed = park || grooms.some((g) => GROOMED.test(g)) || (!grooms.some((g) => NATURAL.test(g)) && cls !== 'expert');
      const spec = TRAIL_CLASSES[cls];
      const widths = chain.map((c) => c.p.width).filter((w): w is number => w !== undefined);
      const tagged = median(widths);
      const fromArea = tagged === undefined ? areaHalfWidth(line, areas) : null;
      const halfWidth = tagged !== undefined ? Math.max(5, Math.min(35, tagged / 2)) : fromArea !== null ? Math.max(spec.halfWidth * 0.75, Math.min(30, fromArea)) : spec.halfWidth;
      // One part alone keeps its full name; parts chained together take the run's.
      const names = new Set(chain.map((c) => displayName(c.p.name)));
      out.push({
        name: names.size > 1 ? baseName(displayName(first.name)) : displayName(first.name),
        osm: chain.map((c) => c.p.osm),
        cls,
        groomed,
        park,
        groomTagged: grooms.some((g) => g !== ''),
        closed: /\bclosed\b/i.test(first.name ?? ''),
        halfWidth: Math.round(halfWidth * 10) / 10,
        line,
        lengthM: polylineLength(line),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- network

interface Probe {
  readonly run: number;
  readonly i: number;
  readonly x: number;
  readonly z: number;
  readonly y: number;
}

/** Probe points of every run (every REAL_RUNS.probeM, on the loaded ground only), bucketed for neighbour queries. */
class ProbeGrid {
  readonly perRun: Probe[][];
  private readonly cells = new Map<number, Probe[]>();
  private readonly cell: number;

  constructor(runs: readonly RealRun[], g: TrailGround, cell: number) {
    this.cell = cell;
    this.perRun = runs.map((r, run) => {
      const pts = resample(r.line, REAL_RUNS.probeM);
      const out: Probe[] = [];
      for (const [i, p] of pts.entries()) {
        // The run ends where it leaves the loaded ground.
        if (!g.contains(p.x, p.z, 40)) break;
        out.push({ run, i, x: p.x, z: p.z, y: g.heightAt(p.x, p.z) });
      }
      return out;
    });
    for (const list of this.perRun) {
      for (const p of list) {
        const k = this.key(p.x, p.z);
        const c = this.cells.get(k);
        if (c) c.push(p);
        else this.cells.set(k, [p]);
      }
    }
  }

  private key(x: number, z: number): number {
    return (Math.floor(x / this.cell) + 32768) * 65536 + (Math.floor(z / this.cell) + 32768);
  }

  /** Probes within r of (x, z) (r at most the cell size). */
  near(x: number, z: number, r: number): Probe[] {
    const out: Probe[] = [];
    const ci = Math.floor(x / this.cell);
    const cj = Math.floor(z / this.cell);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        for (const p of this.cells.get((ci + di + 32768) * 65536 + (cj + dj + 32768)) ?? []) if (Math.hypot(p.x - x, p.z - z) <= r) out.push(p);
      }
    }
    return out;
  }
}

export interface NetworkRun {
  readonly run: RealRun;
  /** Where the laid part starts on the run's probe line (metres from its top). */
  readonly fromM: number;
  readonly depth: number;
}

export interface RunNetwork {
  /** The run the rider enters from the start, where (m from its top), and how far from the start that is. */
  readonly entry: { readonly run: RealRun; readonly atM: number; readonly distanceM: number; readonly x: number; readonly z: number };
  /** Every run reached, in the order laid (the entry first), within the budget; then the long runs not reached (depth -1). */
  readonly runs: NetworkRun[];
  /** Terrain parks laid beside the network (reached or not). */
  readonly parks: RealRun[];
}

/** The runs a rider at (sx, sz) can reach, from the best entry: null when no run lies below within reach. */
export function runNetwork(g: TrailGround, sx: number, sz: number, runs: readonly RealRun[], notEntry: ReadonlySet<RealRun> = new Set()): RunNetwork | null {
  const grid = new ProbeGrid(runs, g, Math.max(REAL_RUNS.joinM, 40));
  const ys = g.heightAt(sx, sz);
  // The entry.
  let entry: { run: number; i: number; score: number; d: number; x: number; z: number } | null = null;
  runs.forEach((r, k) => {
    if (r.park || notEntry.has(r)) return;
    const probes = grid.perRun[k] ?? [];
    const n = probes.length;
    if ((n - 1) * REAL_RUNS.probeM < REAL_RUNS.minRunM) return;
    for (const p of probes) {
      const d = Math.hypot(p.x - sx, p.z - sz);
      if (d > REAL_RUNS.entryReachM) continue;
      const leftM = (n - 1 - p.i) * REAL_RUNS.probeM;
      if (leftM < REAL_RUNS.minRunM) continue;
      const drop = ys - p.y;
      if (drop < 3) continue;
      // The lead-in from the start has to be rideable: 4 to 35 degrees on average.
      const grade = drop / Math.max(1, d);
      // Near, near the run's top, and a long way to go below.
      let score = d + (p.i / Math.max(1, n - 1)) * 200 - Math.min(leftM, 4000) * 0.08;
      if (grade < Math.tan((4 * Math.PI) / 180)) score += 600;
      if (grade > Math.tan((35 * Math.PI) / 180)) score += 300;
      if (r.closed) score += 400;
      if (!r.groomed) score += 300;
      if (!r.groomTagged) score += 100;
      if (!r.name) score += 150;
      if (!entry || score < entry.score) entry = { run: k, i: p.i, score, d, x: p.x, z: p.z };
    }
  });
  if (!entry) return null;
  const e: { run: number; i: number; d: number; x: number; z: number } = entry;
  // Best first from the entry: of the runs a chosen run flows into, the longest (open, named, groomed) is laid
  // next. A run too short to lay is passed through, so what lies beyond it is still reached.
  const per = (k: number): number => ((grid.perRun[k]?.length ?? 0) - 1) * REAL_RUNS.probeM;
  const value = (k: number, from: number): number => {
    const r = runs[k]!;
    const left = per(k) - from * REAL_RUNS.probeM;
    return Math.min(left, 5000) * (r.closed ? 0.3 : 1) * (r.name ? 1 : 0.5) * (r.groomed ? 1 : 0.6);
  };
  const seen = new Set<number>([e.run]);
  const frontier: Array<{ run: number; from: number; depth: number; value: number }> = [{ run: e.run, from: e.i, depth: 0, value: Infinity }];
  const chosen: NetworkRun[] = [];
  let total = 0;
  while (frontier.length > 0) {
    frontier.sort((a, b) => b.value - a.value);
    const cur = frontier.shift()!;
    const lenM = per(cur.run) - cur.from * REAL_RUNS.probeM;
    const lay = lenM >= REAL_RUNS.minRunM;
    if (lay) {
      if (chosen.length >= REAL_RUNS.maxRuns) break;
      if (total + lenM > REAL_RUNS.maxTotalM && chosen.length > 0) continue;
      chosen.push({ run: runs[cur.run]!, fromM: cur.from * REAL_RUNS.probeM, depth: cur.depth });
      total += lenM;
    }
    // The runs this one flows into: the first place along it that each comes within joinM, not above the rider.
    for (const p of grid.perRun[cur.run] ?? []) {
      if (p.i < cur.from) continue;
      for (const o of grid.near(p.x, p.z, REAL_RUNS.joinM)) {
        if (seen.has(o.run) || runs[o.run]!.park || o.y > p.y + 10) continue;
        seen.add(o.run);
        frontier.push({ run: o.run, from: o.i, depth: cur.depth + 1, value: value(o.run, o.i) });
      }
    }
  }
  // The mountain's longest named groomed runs below the start that the network did not reach (a traverse away
  // over open ground), so its famous runs are there to find.
  const laid = new Set(chosen.map((c) => c.run));
  const landmarks = runs
    .map((r, k) => ({ r, k }))
    .filter(({ r, k }) => !laid.has(r) && !r.park && !r.closed && r.groomed && r.name && per(k) >= REAL_RUNS.landmarkMinM && (grid.perRun[k]?.[0]?.y ?? Infinity) < ys)
    .sort((a, b) => per(b.k) - per(a.k))
    .slice(0, REAL_RUNS.landmarkRuns);
  for (const { r } of landmarks) chosen.push({ run: r, fromM: 0, depth: -1 });
  const parks = runs
    .map((r, k) => ({ r, k }))
    .filter(({ r, k }) => r.park && (grid.perRun[k]?.length ?? 0) * REAL_RUNS.probeM >= 60)
    .sort((a, b) => distanceToLine(a.r.line, sx, sz) - distanceToLine(b.r.line, sx, sz))
    .slice(0, REAL_RUNS.maxParks)
    .map(({ r }) => r);
  const entryRun = runs[e.run]!;
  return { entry: { run: entryRun, atM: e.i * REAL_RUNS.probeM, distanceM: e.d, x: e.x, z: e.z }, runs: chosen, parks };
}

/** The part of a line from `fromM` metres along it (the probe spacing's metres), cut to the loaded ground. */
function partFrom(line: readonly XZ[], fromM: number, g: TrailGround): XZ[] {
  const pts = resample(line, REAL_RUNS.probeM);
  const out: XZ[] = [];
  for (let i = Math.round(fromM / REAL_RUNS.probeM); i < pts.length; i++) {
    const p = pts[i]!;
    if (!g.contains(p.x, p.z, 40)) break;
    out.push(p);
  }
  // Keep the mapped shape where it is finer than the probe spacing: replace with the original vertices in range.
  if (out.length < 2) return out;
  const a = out[0]!;
  const b = out[out.length - 1]!;
  const s0 = fromM;
  const s1 = fromM + (out.length - 1) * REAL_RUNS.probeM;
  const fine: XZ[] = [a];
  let s = 0;
  for (let i = 1; i < line.length; i++) {
    s += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.z - line[i - 1]!.z);
    if (s > s0 + 0.5 && s < s1 - 0.5) fine.push(line[i]!);
  }
  fine.push(b);
  return fine;
}

/** Lead-in search grid (m) and the margin around the start and the entry it may use (m). */
const LEAD_CELL_M = 12;
const LEAD_MARGIN_M = 400;
/** The lead-in's comfortable pitch, the steepest it takes without a heavy cost, and rock (degrees). */
const LEAD_TARGET_DEG = 16;
const LEAD_STEEP_DEG = 32;
const LEAD_ROCK_DEG = 42;

/** Binary min-heap of grid cells by cost. */
class CellHeap {
  private readonly cells: number[] = [];
  private readonly keys: number[] = [];
  get size(): number {
    return this.cells.length;
  }
  push(cell: number, key: number): void {
    let i = this.cells.length;
    this.cells.push(cell);
    this.keys.push(key);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.keys[up]! <= key) break;
      this.cells[i] = this.cells[up]!;
      this.keys[i] = this.keys[up]!;
      i = up;
    }
    this.cells[i] = cell;
    this.keys[i] = key;
  }
  pop(): number {
    const top = this.cells[0]!;
    const lastCell = this.cells.pop()!;
    const lastKey = this.keys.pop()!;
    const n = this.cells.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && this.keys[r]! < this.keys[l]! ? r : l;
        if (this.keys[c]! >= lastKey) break;
        this.cells[i] = this.cells[c]!;
        this.keys[i] = this.keys[c]!;
        i = c;
      }
      this.cells[i] = lastCell;
      this.keys[i] = lastKey;
    }
    return top;
  }
}

/**
 * The lead-in from the start to the entry: the cheapest way down on a 12 m grid (A*), where a step costs its
 * length, more the further its pitch is from a comfortable 16 degrees, much more past 32 degrees, over rock or
 * uphill. Null when the entry cannot be reached that way. Its corners are rounded later with the run's line.
 */
export function leadIn(g: TrailGround, sx: number, sz: number, to: XZ): XZ[] | null {
  if (Math.hypot(to.x - sx, to.z - sz) <= 30) return [{ x: sx, z: sz }];
  const x0 = Math.min(sx, to.x) - LEAD_MARGIN_M;
  const z0 = Math.min(sz, to.z) - LEAD_MARGIN_M;
  const cols = Math.ceil((Math.max(sx, to.x) + LEAD_MARGIN_M - x0) / LEAD_CELL_M) + 1;
  const rows = Math.ceil((Math.max(sz, to.z) + LEAD_MARGIN_M - z0) / LEAD_CELL_M) + 1;
  const n = cols * rows;
  const y = new Float32Array(n).fill(Number.NaN);
  const yAt = (c: number): number => {
    let v = y[c]!;
    if (Number.isNaN(v)) {
      const px = x0 + (c % cols) * LEAD_CELL_M;
      const pz = z0 + Math.floor(c / cols) * LEAD_CELL_M;
      v = g.contains(px, pz, 30) ? g.heightAt(px, pz) : Number.POSITIVE_INFINITY;
      y[c] = v;
    }
    return v;
  };
  const cellOf = (x: number, z: number): number => Math.round((z - z0) / LEAD_CELL_M) * cols + Math.round((x - x0) / LEAD_CELL_M);
  const from = cellOf(sx, sz);
  const goal = cellOf(to.x, to.z);
  const tan = (deg: number): number => Math.tan((deg * Math.PI) / 180);
  const target = tan(LEAD_TARGET_DEG);
  const steep = tan(LEAD_STEEP_DEG);
  const rock = tan(LEAD_ROCK_DEG);
  const cost = new Float32Array(n).fill(Number.POSITIVE_INFINITY);
  const prev = new Int32Array(n).fill(-1);
  const heap = new CellHeap();
  const gx = goal % cols;
  const gz = Math.floor(goal / cols);
  const h = (c: number): number => Math.hypot((c % cols) - gx, Math.floor(c / cols) - gz) * LEAD_CELL_M;
  cost[from] = 0;
  heap.push(from, h(from));
  const steps: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 1], [1, 2], [-2, 1], [-1, 2], [2, -1], [1, -2], [-2, -1], [-1, -2]];
  let found = false;
  const closed = new Uint8Array(n);
  while (heap.size > 0) {
    const c = heap.pop();
    // A cell is settled the first time it comes off the heap (the straight-line heuristic never overestimates).
    if (closed[c]) continue;
    closed[c] = 1;
    if (c === goal) {
      found = true;
      break;
    }
    const ci = c % cols;
    const cj = Math.floor(c / cols);
    const yc = yAt(c);
    for (const [di, dj] of steps) {
      const i = ci + di;
      const j = cj + dj;
      if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
      const k = j * cols + i;
      const yk = yAt(k);
      if (!Number.isFinite(yk)) continue;
      const len = Math.hypot(di, dj) * LEAD_CELL_M;
      const grade = (yc - yk) / len;
      let w = 1 + 2 * Math.abs(grade - target);
      if (grade < 0) w += 40 * -grade + 2;
      if (grade > steep) w += 25 * (grade - steep);
      if (grade > rock) w += 100;
      const next = cost[c]! + len * w;
      if (next < cost[k]!) {
        cost[k] = next;
        prev[k] = c;
        heap.push(k, next + h(k));
      }
    }
  }
  if (!found) return null;
  const path: XZ[] = [];
  for (let c = goal; c >= 0; c = prev[c]!) {
    path.push({ x: x0 + (c % cols) * LEAD_CELL_M, z: z0 + Math.floor(c / cols) * LEAD_CELL_M });
    if (c === from) break;
  }
  path.reverse();
  // Exact ends: the start itself, and the entry itself (the run's line goes on from there).
  path[0] = { x: sx, z: sz };
  path[path.length - 1] = { x: to.x, z: to.z };
  return path;
}

/**
 * The stretches of a centre line (points TRAIL_POINT_M apart) a groomer could hold: cut wherever the ground falls
 * more than REAL_RUNS.cliffDeg over 20 m, stretches shorter than REAL_RUNS.minRunM dropped.
 */
export function groomableStretches(pts: readonly XZ[], g: TrailGround): XZ[][] {
  const k = Math.round(20 / TRAIL_POINT_M);
  const limit = Math.tan((REAL_RUNS.cliffDeg * Math.PI) / 180) * 20;
  const y = pts.map((p) => g.heightAt(p.x, p.z));
  const bad = new Uint8Array(pts.length);
  for (let i = 0; i + k < pts.length; i++) {
    if (Math.abs((y[i] ?? 0) - (y[i + k] ?? 0)) > limit) for (let j = i; j <= i + k; j++) bad[j] = 1;
  }
  const out: XZ[][] = [];
  let cur: XZ[] = [];
  const flush = (): void => {
    if ((cur.length - 1) * TRAIL_POINT_M >= REAL_RUNS.minRunM) out.push(cur);
    cur = [];
  };
  pts.forEach((p, i) => {
    if (bad[i]) flush();
    else cur.push(p);
  });
  flush();
  return out;
}

/** A mapped park shorter than this does not take the whole table cycle (m). */
const PARK_RUN_M = 600;

/** Median gradient (degrees) of a line on the ground over 40 m steps. */
function medianGrade(line: readonly XZ[], g: TrailGround): number {
  const pts = resample(line, 40);
  const list: number[] = [];
  for (let i = 1; i < pts.length; i++) list.push((Math.atan(Math.abs(g.heightAt(pts[i - 1]!.x, pts[i - 1]!.z) - g.heightAt(pts[i]!.x, pts[i]!.z)) / 40) * 180) / Math.PI);
  return median(list) ?? 0;
}

/**
 * The trail plans for a rider starting at (sx, sz) on a mountain with mapped runs: the entry run (with its
 * lead-in from the start) first, then every run reached, then the parks. Null when no run is within reach (the
 * caller then lays the generated lines).
 */
export function realTrailPlans(g: TrailGround, sx: number, sz: number, pieces: readonly PisteRun[]): TrailPlan[] | null {
  // An advanced run with no grooming tag is groomed unless it is too steep for a groomer: then it is moguls.
  const runs = realRunsFrom(pieces).map((r) => (r.groomed && !r.groomTagged && !r.park && r.cls === 'black' && medianGrade(r.line, g) > REAL_RUNS.groomMaxDeg ? { ...r, groomed: false } : r));
  // The best entry the trail walker can lead to from the start (a few tried, best first).
  const notEntry = new Set<RealRun>();
  let net: RunNetwork | null = null;
  let lead: XZ[] | null = null;
  for (let tries = 0; tries < 6 && !lead; tries++) {
    net = runNetwork(g, sx, sz, runs, notEntry);
    if (!net) return null;
    lead = leadIn(g, sx, sz, net.entry);
    if (!lead) notEntry.add(net.entry.run);
  }
  if (!net || !lead) return null;
  const leadLine = lead;
  const plans: TrailPlan[] = [];
  const keepClear = { x: sx, z: sz, m: REAL_RUNS.startClearM };
  /**
   * A run's plans: its centre line, cut where the ground under it is too steep for any groomer (a mapped line and
   * the elevation tiles disagree there: a cliff in the tiles under a groomed run), each stretch its own trail.
   */
  const planFor = (r: RealRun, line: readonly XZ[], extra: Partial<TrailPlan>): TrailPlan[] => {
    const fixed = centreline(line);
    const stretches = r.groomed ? groomableStretches(fixed, g) : [fixed];
    return stretches.map((pts, k) => ({
      name: r.name,
      cls: r.cls,
      fixed: pts.map((p): [number, number] => [p.x, p.z]),
      halfWidth: r.halfWidth,
      osm: r.osm,
      cutM: REAL_RUNS.cutM,
      ...(r.groomed ? {} : { natural: true }),
      ...extra,
      // Only the first stretch of the entry run leaves from the start.
      ...(k > 0 ? { leadInM: 0, keepClear } : {}),
    }));
  };
  let jumpRuns = 0;
  for (const [k, nr] of net.runs.entries()) {
    const part = partFrom(nr.run.line, nr.fromM, g);
    if (part.length < 2) continue;
    const entry = k === 0;
    const line = entry ? [...leadLine, ...part] : part;
    const jumps = nr.run.groomed && jumpRuns < REAL_RUNS.jumpRuns;
    if (jumps) jumpRuns++;
    plans.push(...planFor(nr.run, line, { jumps, ...(entry ? { leadInM: polylineLength(line) - polylineLength(part) } : { keepClear }) }));
  }
  for (const park of net.parks) {
    const line = park.line.length >= 2 ? partFrom(park.line, 0, g) : [];
    if (line.length < 2) continue;
    plans.push(...planFor(park, line, { park: true, jumps: true, keepClear }));
  }
  // Parks mapped only as areas: a line down the area from its highest point to its lowest.
  const areaParks = pieces
    .filter((p) => p.area && p.park && !plans.some((q) => q.park && q.name === displayName(p.name)))
    .map((p) => ({ p, ring: pointsOf(p.xz) }))
    .filter(({ ring }) => ring.every((q) => g.contains(q.x, q.z, 40)))
    .sort((a, b) => distanceToLine(a.ring, sx, sz) - distanceToLine(b.ring, sx, sz));
  for (const { p, ring } of areaParks) {
    if (plans.filter((q) => q.park).length >= REAL_RUNS.maxParks) break;
    let top = ring[0]!;
    let bottom = ring[0]!;
    for (const q of ring) {
      if (g.heightAt(q.x, q.z) > g.heightAt(top.x, top.z)) top = q;
      if (g.heightAt(q.x, q.z) < g.heightAt(bottom.x, bottom.z)) bottom = q;
    }
    const len = Math.hypot(bottom.x - top.x, bottom.z - top.z);
    if (len < 80) continue;
    let area = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area += ring[j]!.x * ring[i]!.z - ring[i]!.x * ring[j]!.z;
    const halfWidth = Math.max(10, Math.min(25, Math.abs(area) / 2 / len / 2));
    plans.push({ name: displayName(p.name) || 'Terrain park', cls: 'blue', fixed: centreline([top, bottom]).map((q): [number, number] => [q.x, q.z]), halfWidth, osm: [p.osm], cutM: REAL_RUNS.cutM, park: true, jumps: true, keepClear });
  }
  // No mapped park big enough for the large tables (at least PARK_RUN_M at a slopestyle pitch): the longest
  // groomed run at that pitch carries the park's table cycle as well.
  const slopestyle = (line: readonly XZ[]): boolean => {
    const deg = medianGrade(line, g);
    return deg >= 11 && deg <= 22;
  };
  const bigPark = plans.some((p) => p.park && p.fixed && polylineLength(p.fixed.map(([x, z]) => ({ x, z }))) >= PARK_RUN_M && slopestyle(p.fixed.map(([x, z]) => ({ x, z }))));
  if (!bigPark) {
    let best = -1;
    let bestLen = 0;
    plans.forEach((p, i) => {
      if (p.natural || p.park || !p.fixed) return;
      const line = p.fixed.map(([x, z]) => ({ x, z }));
      const len = polylineLength(line);
      if (len > bestLen && slopestyle(line)) {
        bestLen = len;
        best = i;
      }
    });
    const p = plans[best];
    if (p) plans[best] = { ...p, park: true, jumps: true };
  }
  // Too little groomed mapped snow (a single ski-mountaineering route, a ravine) rides worse than the generated lines.
  const groomedM = plans.reduce((sum, p) => sum + (p.natural || !p.fixed ? 0 : polylineLength(p.fixed.map(([x, z]) => ({ x, z }))) - (p.leadInM ?? 0)), 0);
  return groomedM >= REAL_RUNS.minGroomedM ? plans : null;
}

// Off-piste snow features: natural rollers, wind lips, cornices (small drops) and mogul fields, placed
// from the shape of the real ground and added to it, so the rider rides, pops and drops off them.
//
// Like a kicker (kickers.ts), a feature is a formula, not part of the terrain grid (13 to 19 m per
// pixel, far too coarse for a 1 m lip). Every feature only ever adds snow (its height is never
// negative), so the drawn feature mesh always stands on or above the terrain it covers, and the
// physics ground is the terrain plus `TERRAIN_FEATURES.deltaAt`, read through the KickerSet the sim
// already adds to its ground.
//
// Frame of one feature: u runs downhill from the feature's uphill edge (0 .. len), v to the right of
// downhill (-halfWidth .. halfWidth). Shapes along u:
//   roller   a smooth hump, sin^2, over the whole length
//   lip      a wind lip: a ramp that curls up (a power curve) to a lip at 38 % of the length, a short
//            steep lee face down to just under half the height, then a cosine back to the ground
//   cornice  wind-loaded snow on a ridge top: a long build-up to a lip at 72 %, a near-vertical lee
//            face that drops 85 % of the height (the drop), then a short run back into the slope
//   moguls   a field of bumps on a staggered grid (about 5 m along, 4.6 m across), fading in at its edges
//   kicker   a built park jump: a ramp of constant curvature to a lip at 62 % of the length (its take-off
//            pitch is 2 * height / ramp above the slope), a short face, then a cosine back to the slope;
//            only `placeStarterFeatures` makes them, on the free-ride line
// The crest of a roller, lip or cornice wanders along the feature (it is not ruled straight across); a
// built kicker's lip is straight.
//
// Placement (`placeFeatures`) looks at the ground along the fall line every 40 m: a ridge top that
// breaks into a steep slope gets a cornice, a convex roll-over a wind lip, an even open slope a roller
// or (rarely) a mogul field. Nothing goes on rock, in dense forest, near a cleared race corridor, or
// over another feature. It is a pure function of the ground, the tile and the seed.
//
// No three.js, no physics imports: the terrain worker, the physics ground and the Node checks import it.

import type { Corridor } from './corridor.ts';
import { FEATHER_WANDER_M } from './corridor.ts';

export type FeatureKind = 'roller' | 'lip' | 'cornice' | 'moguls' | 'kicker' | 'table' | 'box';
/** In packing order: a feature's kind code is its index here (append only). */
export const FEATURE_KINDS: readonly FeatureKind[] = ['roller', 'lip', 'cornice', 'moguls', 'kicker', 'table', 'box'];

/**
 * A park tabletop's profile along its length, heights above the natural ground (designed and checked by
 * jumpDesign.ts): a transition ramp up to the lip, a deck from the lip to the knuckle, and a landing built
 * from the knuckle back down to the ground.
 *
 *   ramp     u in [0, rampM]: a circular arc, tangent to the ground at its foot, rising heightM to the lip,
 *            where it stands lipRelDeg steeper than the ground (tan(lipRelDeg / 2) = heightM / rampM): a
 *            constant-radius transition, like a shaped kicker, not a curve that curls up hard at the lip.
 *   behind   with `build` (every park table): the snow laid behind the lip, sampled every buildStepM from the
 *            lip; the deck starts a little under the lip and the landing curve runs back down to the ground
 *            (jumpDesign.ts layTable). Without it (hand-made and test tables): a straight deck from heightM to
 *            knuckleM and a straight landing from knuckleM to the ground, its knuckle and foot rounded over
 *            tableRound(landM).
 */
export interface TableDesign {
  /** Lip angle relative to the ground under it (degrees). */
  readonly lipRelDeg: number;
  /** Lip height above the ground (m). */
  readonly heightM: number;
  readonly rampM: number;
  /** Lip to knuckle, and knuckle to the end of the run-out (m). */
  readonly deckM: number;
  readonly landM: number;
  /** Knuckle height above the ground (m; the lip height when absent); for a built table, the tallest snow behind the lip. */
  readonly knuckleM?: number;
  /** Where the design speed comes down (m from the ramp's foot): the landing's sweet spot, dyed blue. */
  readonly sweetM?: number;
  /** Snow above the ground behind the lip, every buildStepM metres from it (the last sample is 0). */
  readonly build?: Float32Array;
  readonly buildStepM?: number;
  /** A raised run-in under the ramp: inrunM of snow, eased in over the first inrunLenM of the ramp (the arc stands on it). */
  readonly inrunM?: number;
  readonly inrunLenM?: number;
}

/** A table without its own design: shares of its length and a 28 degree lip. */
export function defaultTable(len: number, height: number): TableDesign {
  return { lipRelDeg: 28, heightM: height, rampM: 0.25 * len, deckM: 0.35 * len, landM: 0.4 * len };
}

/** Knuckle height of a design (m). */
export function tableKnuckle(d: TableDesign): number {
  return d.knuckleM ?? d.heightM;
}

/** Height above the ground of a table at u (m from its uphill edge). */
export function tableProfile(d: TableDesign, u: number): number {
  const end = d.rampM + d.deckM + d.landM;
  if (u <= 0 || u >= end) return 0;
  if (u <= d.rampM) {
    const lw = d.inrunLenM ?? 0;
    const lift = d.inrunM ?? 0;
    if (u <= lw) return lift * smooth01(u / lw);
    // The arc through its foot (tangent there) and the lip: radius R with R sin(a) = arc length, R (1 - cos(a)) = heightM.
    const arc = d.rampM - lw;
    const x = u - lw;
    const r = (arc * arc + d.heightM * d.heightM) / (2 * d.heightM);
    return lift + r - Math.sqrt(Math.max(0, r * r - x * x));
  }
  if (d.build) {
    const f = (u - d.rampM) / (d.buildStepM ?? 0.25);
    const i = Math.floor(f);
    const last = d.build.length - 1;
    if (i >= last) return 0;
    const a = d.build[i] ?? 0;
    return Math.max(0, a + ((d.build[i + 1] ?? 0) - a) * (f - i));
  }
  const hk = tableKnuckle(d);
  const sd = d.deckM > 0 ? (hk - d.heightM) / d.deckM : 0;
  if (u <= d.rampM + d.deckM) return d.heightM + sd * (u - d.rampM);
  // The landing: the knuckle turns from the deck's slope sd to the landing's -r over k, a straight fall, then
  // the foot turns back to the ground over the last k. r is what brings it to the ground at the end.
  const w = u - d.rampM - d.deckM;
  const k = tableRound(d.landM);
  const L = d.landM;
  const r = (hk + (sd * k) / 2) / Math.max(1e-6, L - k);
  if (w < k) return Math.max(0, hk + sd * w - ((sd + r) * w * w) / (2 * k));
  if (w <= L - k) return Math.max(0, hk + ((sd - r) * k) / 2 - r * (w - k));
  return Math.max(0, (r * (L - w) * (L - w)) / (2 * k));
}

/** Length over which a table's knuckle and the foot of its landing are rounded (m). */
export const TABLE_ROUND_M = 2;

export function tableRound(landM: number): number {
  return Math.min(TABLE_ROUND_M, 0.25 * landM);
}

/** A box: a narrow ramp up to a flat deck `height` high (BOX.heightM as placed), ending square (the drawn box sits on the deck). */
export const BOX = { heightM: 0.55, rampM: 2.6, endM: 0.25, halfWidth: 0.5 } as const;

function boxProfile(len: number, height: number, u: number): number {
  if (u <= 0 || u >= len) return 0;
  if (u <= BOX.rampM) return height * smooth01(u / BOX.rampM);
  if (u <= len - BOX.endM) return height;
  return height * (1 - (u - (len - BOX.endM)) / BOX.endM);
}

/** One feature. Built once (at bake or registration time), never per frame. */
export interface SnowFeature {
  readonly kind: FeatureKind;
  /** Centre of the footprint, world metres. */
  readonly x: number;
  readonly z: number;
  /** Unit horizontal downhill direction (u grows along it). */
  readonly dirX: number;
  readonly dirZ: number;
  /** Length along u and half width across, metres. */
  readonly len: number;
  readonly halfWidth: number;
  /** Height of the crest above the natural ground, metres (moguls: their mean height; each is 0.78 to 1.22 of it). */
  readonly height: number;
  /** 0..1, varies the wandering crest and the moguls. */
  readonly seed: number;
  /** A table's design (only park tables built on the main thread carry one; packed ones use defaultTable). */
  readonly table?: TableDesign;
}

/** Floats per feature in a packed array: kind code, x, z, dirX, dirZ, len, halfWidth, height, seed. */
export const FEATURE_STRIDE = 9;

export const FEATURE = {
  /** Lattice spacing of placement candidates, metres. */
  cellM: 40,
  /** Ground probe distances along the fall line for slope above and below, metres. */
  probeM: 22,
  /** A wind lip's ramp ends (its lip) at this share of its length; a cornice's at this one. */
  lipAt: 0.38,
  corniceLipAt: 0.72,
  /** The lee face: metres it takes, and the share of the height it drops. */
  lipFaceM: 0.35,
  lipDrop: 0.55,
  corniceFaceM: 0.5,
  corniceDrop: 0.85,
  /** Share of the half width that is full height (the rest eases down). */
  topShare: { roller: 0.45, lip: 0.5, cornice: 0.7, moguls: 1, kicker: 0.72, table: 0.6, box: 0.9 } as Readonly<Record<FeatureKind, number>>,
  /** A built kicker's lip, as a share of its length; its face drops this share of the height over faceM. */
  kickerLipAt: 0.62,
  kickerFaceM: 0.45,
  kickerDrop: 0.35,
  /** Mogul grid: spacing along and across, bump radius, metres; edge fade of the field, metres. */
  mogulAlongM: 5.2,
  mogulAcrossM: 4.6,
  mogulRadiusM: 2.4,
  mogulFadeM: 4,
  /** Keep this far (m) from every cleared corridor beyond its half width and wander. */
  corridorClearM: 8,
  /** Gaps between features' bounding circles, metres. */
  gapM: 6,
  /** Upper bound per tile (thinned evenly beyond it, so no part of the tile loses out). */
  maxPerTile: 700,
  /** Chance a suitable cell gets one: cornice, lip, mogul field, roller. */
  corniceChance: 0.9,
  lipChance: 0.55,
  mogulChance: 0.05,
  rollerChance: 0.14,
} as const;

const SPATIAL_CELL_M = 64;

function kindCode(k: FeatureKind): number {
  return FEATURE_KINDS.indexOf(k);
}

/** Bounding radius of a feature's footprint, metres. */
export function featureReach(f: SnowFeature): number {
  return Math.hypot(f.len / 2, f.halfWidth) + 1;
}

const smooth01 = (a: number): number => a * a * (3 - 2 * a);
const cosEase = (a: number): number => 0.5 * (1 + Math.cos(Math.PI * a));

function hash3(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** How far the crest is shifted along u at v (the crest wanders across the feature), metres. */
function bend(f: SnowFeature, v: number): number {
  if (f.kind === 'moguls' || f.kind === 'kicker' || f.kind === 'table' || f.kind === 'box') return 0;
  const amp = Math.min(1.6, 0.07 * f.len);
  const ph = f.seed * 6.2832;
  return amp * (0.7 * Math.sin(v * 0.23 + ph) + 0.3 * Math.sin(v * 0.61 + ph * 2.3));
}

/** Height along u (metres from the uphill edge, crest wander applied) of a roller, lip or cornice. */
export function profileAlong(kind: Exclude<FeatureKind, 'moguls' | 'table' | 'box'>, u: number, len: number, height: number): number {
  if (u <= 0 || u >= len) return 0;
  if (kind === 'roller') {
    const s = Math.sin((Math.PI * u) / len);
    return height * s * s;
  }
  if (kind === 'kicker') {
    const ramp = FEATURE.kickerLipAt * len;
    if (u <= ramp) return height * (u / ramp) * (u / ramp);
    const face = FEATURE.kickerFaceM;
    const drop = FEATURE.kickerDrop;
    if (u <= ramp + face) return height * (1 - (drop * (u - ramp)) / face);
    return height * (1 - drop) * cosEase((u - ramp - face) / (len - ramp - face));
  }
  const lipAt = (kind === 'lip' ? FEATURE.lipAt : FEATURE.corniceLipAt) * len;
  const face = kind === 'lip' ? FEATURE.lipFaceM : FEATURE.corniceFaceM;
  const drop = kind === 'lip' ? FEATURE.lipDrop : FEATURE.corniceDrop;
  if (u <= lipAt) return height * Math.pow(u / lipAt, kind === 'lip' ? 2.2 : 1.6);
  if (u <= lipAt + face) return height * (1 - (drop * (u - lipAt)) / face);
  const rest = len - lipAt - face;
  return height * (1 - drop) * cosEase((u - lipAt - face) / rest);
}

/** Across: 1 on the top, easing to 0 at the half width. */
function across(f: SnowFeature, v: number): number {
  const a = Math.abs(v) / f.halfWidth;
  const top = FEATURE.topShare[f.kind];
  if (a <= top) return 1;
  if (a >= 1) return 0;
  return cosEase((a - top) / (1 - top));
}

function mogulField(f: SnowFeature, u: number, v: number): number {
  const fade = FEATURE.mogulFadeM;
  const eu = smooth01(Math.min(1, Math.min(u, f.len - u) / fade));
  const ev = smooth01(Math.min(1, (f.halfWidth - Math.abs(v)) / fade));
  if (eu <= 0 || ev <= 0) return 0;
  const su = FEATURE.mogulAlongM;
  const sv = FEATURE.mogulAcrossM;
  const seedI = Math.floor(f.seed * 100000);
  const row = Math.round(u / su);
  let best = 0;
  for (let i = row - 1; i <= row + 1; i++) {
    const off = (i & 1) === 0 ? 0 : sv / 2;
    const col = Math.round((v - off) / sv);
    for (let j = col - 1; j <= col + 1; j++) {
      const h1 = hash3(i, j, seedI);
      const h2 = hash3(i, j, seedI + 7);
      const cu = i * su + (h1 - 0.5) * 1.2;
      const cv = j * sv + off + (h2 - 0.5) * 1.0;
      const r = FEATURE.mogulRadiusM * (0.88 + 0.24 * h2);
      const d = Math.hypot(u - cu, (v - cv) * 1.15);
      if (d >= r) continue;
      const c = Math.cos((Math.PI * d) / (2 * r));
      const b = f.height * (0.78 + 0.44 * h1) * c * c;
      if (b > best) best = b;
    }
  }
  return best * eu * ev;
}

/** The feature's frame at a world point: u from its uphill edge along the downhill direction, v to the right. */
function frameU(f: SnowFeature, x: number, z: number): number {
  return (x - f.x) * f.dirX + (z - f.z) * f.dirZ + f.len / 2;
}

function frameV(f: SnowFeature, x: number, z: number): number {
  return -(x - f.x) * f.dirZ + (z - f.z) * f.dirX;
}

/** Metres of snow one feature adds at (x, z): never negative, 0 outside its footprint. */
export function featureDelta(f: SnowFeature, x: number, z: number): number {
  const u = frameU(f, x, z);
  const v = frameV(f, x, z);
  if (u <= 0 || u >= f.len || Math.abs(v) >= f.halfWidth) return 0;
  if (f.kind === 'moguls') return mogulField(f, u, v);
  const a = across(f, v);
  if (a <= 0) return 0;
  if (f.kind === 'table') return tableProfile(f.table ?? defaultTable(f.len, f.height), u) * a;
  if (f.kind === 'box') return boxProfile(f.len, f.height, u) * a;
  // The wandering crest shifts the whole profile, eased to nothing at the ends so the footprint keeps its edges.
  const ends = Math.min(1, Math.min(u, f.len - u) / 3);
  return profileAlong(f.kind, u - bend(f, v) * ends, f.len, f.height) * a;
}

/** Packs features into a flat array (FEATURE_STRIDE floats each), for the worker to hand over. */
export function packFeatures(list: readonly SnowFeature[]): Float32Array {
  const out = new Float32Array(list.length * FEATURE_STRIDE);
  list.forEach((f, k) => {
    out.set([kindCode(f.kind), f.x, f.z, f.dirX, f.dirZ, f.len, f.halfWidth, f.height, f.seed], k * FEATURE_STRIDE);
  });
  return out;
}

/** The inverse of packFeatures. */
export function unpackFeatures(a: Float32Array): SnowFeature[] {
  const out: SnowFeature[] = [];
  for (let o = 0; o + FEATURE_STRIDE <= a.length; o += FEATURE_STRIDE) {
    const kind = FEATURE_KINDS[Math.round(a[o] ?? 0)];
    if (!kind) throw new Error(`Bad feature kind code ${a[o]}`);
    out.push({
      kind,
      x: a[o + 1] ?? 0,
      z: a[o + 2] ?? 0,
      dirX: a[o + 3] ?? 1,
      dirZ: a[o + 4] ?? 0,
      len: a[o + 5] ?? 1,
      halfWidth: a[o + 6] ?? 1,
      height: a[o + 7] ?? 0,
      seed: a[o + 8] ?? 0,
    });
  }
  return out;
}

/**
 * Every feature on the streamed world, by tile, with a spatial hash for the physics' per-step questions
 * (no allocation in deltaAt, gradientAt or tiltNormal).
 */
export class FeatureField {
  private readonly cells = new Map<number, SnowFeature[]>();
  private readonly byTile = new Map<number, readonly SnowFeature[]>();
  private total = 0;
  /** Bumped on every change, so views can tell the set changed. */
  version = 0;

  get count(): number {
    return this.total;
  }

  private static key(ix: number, iz: number): number {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  /** Replaces one tile's features (an empty list removes them). */
  setTile(tile: number, features: readonly SnowFeature[]): void {
    this.removeTile(tile);
    if (features.length === 0) return;
    this.byTile.set(tile, features);
    for (const f of features) {
      const r = featureReach(f);
      const ix0 = Math.floor((f.x - r) / SPATIAL_CELL_M);
      const ix1 = Math.floor((f.x + r) / SPATIAL_CELL_M);
      const iz0 = Math.floor((f.z - r) / SPATIAL_CELL_M);
      const iz1 = Math.floor((f.z + r) / SPATIAL_CELL_M);
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const k = FeatureField.key(ix, iz);
          const list = this.cells.get(k);
          if (list) list.push(f);
          else this.cells.set(k, [f]);
        }
      }
    }
    this.total += features.length;
    this.version++;
  }

  removeTile(tile: number): void {
    const old = this.byTile.get(tile);
    if (!old) return;
    this.byTile.delete(tile);
    const gone = new Set(old);
    for (const f of old) {
      const r = featureReach(f);
      const ix0 = Math.floor((f.x - r) / SPATIAL_CELL_M);
      const ix1 = Math.floor((f.x + r) / SPATIAL_CELL_M);
      const iz0 = Math.floor((f.z - r) / SPATIAL_CELL_M);
      const iz1 = Math.floor((f.z + r) / SPATIAL_CELL_M);
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const k = FeatureField.key(ix, iz);
          const list = this.cells.get(k);
          if (!list) continue;
          const kept = list.filter((g) => !gone.has(g));
          if (kept.length) this.cells.set(k, kept);
          else this.cells.delete(k);
        }
      }
    }
    this.total -= old.length;
    this.version++;
  }

  clear(): void {
    this.cells.clear();
    this.byTile.clear();
    this.total = 0;
    this.version++;
  }

  /** The features of one tile (empty if none). */
  tile(tile: number): readonly SnowFeature[] {
    return this.byTile.get(tile) ?? [];
  }

  /** Every feature, for the debug hook and tests. */
  all(): SnowFeature[] {
    const out: SnowFeature[] = [];
    for (const list of this.byTile.values()) out.push(...list);
    return out;
  }

  /** The features whose footprint may cover (x, z), or undefined (no allocation). */
  private at(x: number, z: number): readonly SnowFeature[] | undefined {
    if (this.total === 0) return undefined;
    return this.cells.get(FeatureField.key(Math.floor(x / SPATIAL_CELL_M), Math.floor(z / SPATIAL_CELL_M)));
  }

  /** Metres of snow the features add at (x, z). */
  deltaAt(x: number, z: number): number {
    const list = this.at(x, z);
    if (!list) return 0;
    let sum = 0;
    for (const f of list) sum += featureDelta(f, x, z);
    return sum;
  }

  /** True when (x, z) is inside some feature's footprint. */
  covers(x: number, z: number): boolean {
    const list = this.at(x, z);
    if (!list) return false;
    for (const f of list) {
      const u = frameU(f, x, z);
      if (u > 0 && u < f.len && Math.abs(frameV(f, x, z)) < f.halfWidth) return true;
    }
    return false;
  }

  /**
   * Tilts a unit surface normal (y up) by the features' slope at (x, z), in place. The slope is a central
   * difference 5 cm each way, so a lee face reads as the steep face it is.
   */
  tiltNormal(x: number, z: number, n: { x: number; y: number; z: number }): void {
    const list = this.at(x, z);
    if (!list) return;
    const e = 0.05;
    const gx = (this.deltaAt(x + e, z) - this.deltaAt(x - e, z)) / (2 * e);
    const gz = (this.deltaAt(x, z + e) - this.deltaAt(x, z - e)) / (2 * e);
    if (gx === 0 && gz === 0) return;
    const ny = Math.max(n.y, 1e-4);
    const hx = -n.x / ny + gx;
    const hz = -n.z / ny + gz;
    const len = Math.hypot(hx, 1, hz);
    n.x = -hx / len;
    n.y = 1 / len;
    n.z = -hz / len;
  }
}

/** The features of the streamed world. The terrain streamer fills it; the physics ground reads it through KickerSet. */
export const TERRAIN_FEATURES = new FeatureField();

// ---------------------------------------------------------------------------------------------
// Placement.

export interface FeatureGround {
  heightAt(x: number, z: number): number;
}

export interface FeatureSite {
  /** Expected forest cover 0..1 at a point (features stay out of dense forest). */
  cover(x: number, z: number): number;
  /** Cleared race corridors: no feature within reach of them. */
  readonly corridors: readonly Corridor[];
}

/** A square of ground: its north-west corner and edge, metres. */
export interface FeatureBox {
  readonly x0: number;
  readonly z0: number;
  readonly size: number;
}

const DEG = 180 / Math.PI;

function distToPolyline(c: Corridor, x: number, z: number): number {
  const pts = c.points;
  if (pts.length === 1) {
    const p = pts[0];
    return p ? Math.hypot(x - p.x, z - p.z) : Infinity;
  }
  let best = Infinity;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / l2)) : 0;
    const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
    if (d < best) best = d;
  }
  return best;
}

/** True when the feature keeps clear of every corridor (its whole footprint, plus a margin). */
export function clearOfCorridors(f: SnowFeature, corridors: readonly Corridor[]): boolean {
  const r = featureReach(f);
  for (const c of corridors) {
    if (c.points.length === 0 || !(c.halfWidth > 0)) continue;
    if (distToPolyline(c, f.x, f.z) < c.halfWidth + FEATHER_WANDER_M + FEATURE.corridorClearM + r) return false;
  }
  return true;
}

/**
 * The features of one square of ground (a terrain tile): candidates on a FEATURE.cellM lattice, each
 * classified by the slope above and below it along the fall line. Every random number is drawn up front
 * per cell, so the result never depends on what an earlier cell found.
 */
export function placeFeatures(ground: FeatureGround, box: FeatureBox, seed: number, site: FeatureSite): SnowFeature[] {
  const cell = FEATURE.cellM;
  const cells = Math.floor(box.size / cell);
  const out: SnowFeature[] = [];
  const probe = FEATURE.probeM;
  for (let cj = 0; cj < cells; cj++) {
    for (let ci = 0; ci < cells; ci++) {
      const gx = Math.floor(box.x0 / cell) + ci;
      const gz = Math.floor(box.z0 / cell) + cj;
      const r1 = hash3(gx, gz, seed);
      const r2 = hash3(gx, gz, seed + 1);
      const rPick = hash3(gx, gz, seed + 2);
      const rSize = hash3(gx, gz, seed + 3);
      const rWide = hash3(gx, gz, seed + 4);
      const rSeed = hash3(gx, gz, seed + 5);
      const x = box.x0 + (ci + 0.15 + 0.7 * r1) * cell;
      const z = box.z0 + (cj + 0.15 + 0.7 * r2) * cell;
      // Fall line from the ground's gradient over one terrain sample either side.
      const s = 13;
      const dhdx = (ground.heightAt(x + s, z) - ground.heightAt(x - s, z)) / (2 * s);
      const dhdz = (ground.heightAt(x, z + s) - ground.heightAt(x, z - s)) / (2 * s);
      const g = Math.hypot(dhdx, dhdz);
      if (g < 0.12) continue; // under about 7 degrees: nothing to ride off
      const dirX = -dhdx / g;
      const dirZ = -dhdz / g;
      const h0 = ground.heightAt(x, z);
      const up = (Math.atan((ground.heightAt(x - dirX * probe, z - dirZ * probe) - h0) / probe) * DEG);
      const down = (Math.atan((h0 - ground.heightAt(x + dirX * probe, z + dirZ * probe)) / probe) * DEG);
      const slope = Math.atan(g) * DEG;
      if (slope > 40 || down > 44) continue; // rock
      // Not on a side hill: the ground across the feature must be close to level.
      const side = Math.abs(ground.heightAt(x - dirZ * 15, z + dirX * 15) - ground.heightAt(x + dirZ * 15, z - dirX * 15)) / 30;
      if (Math.atan(side) * DEG > 14) continue;
      if (site.cover(x, z) > 0.35) continue;
      const conv = down - up;
      let f: SnowFeature | null = null;
      if (up < 16 && down > 28 && conv > 16 && rPick < FEATURE.corniceChance) {
        f = { kind: 'cornice', x, z, dirX, dirZ, len: 12 + 6 * rSize, halfWidth: 12 + 16 * rWide, height: 1.6 + 1.6 * rSize, seed: rSeed };
      } else if (conv > 6 && conv < 18 && up > 8 && up < 32 && down > 16 && down < 42 && rPick < FEATURE.lipChance) {
        f = { kind: 'lip', x, z, dirX, dirZ, len: 13 + 5 * rSize, halfWidth: 6 + 6 * rWide, height: 0.8 + 0.8 * rSize, seed: rSeed };
      } else if (slope > 22 && slope < 34 && Math.abs(conv) < 6 && rPick < FEATURE.mogulChance) {
        f = { kind: 'moguls', x, z, dirX, dirZ, len: 28 + 14 * rSize, halfWidth: 9 + 5 * rWide, height: 0.5 + 0.2 * rSize, seed: rSeed };
      } else if (slope > 10 && slope < 30 && Math.abs(conv) < 7 && rPick < FEATURE.rollerChance) {
        f = { kind: 'roller', x, z, dirX, dirZ, len: 14 + 12 * rSize, halfWidth: 8 + 10 * rWide, height: 0.8 + 1.0 * rSize, seed: rSeed };
      }
      if (!f) continue;
      const r = featureReach(f);
      // Wholly inside this tile, so neighbouring tiles' features never overlap.
      if (f.x - r < box.x0 || f.x + r > box.x0 + box.size || f.z - r < box.z0 || f.z + r > box.z0 + box.size) continue;
      if (!clearOfCorridors(f, site.corridors)) continue;
      let overlaps = false;
      for (const o of out) {
        if (Math.hypot(o.x - f.x, o.z - f.z) < r + featureReach(o) + FEATURE.gapM) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) out.push(f);
    }
  }
  if (out.length <= FEATURE.maxPerTile) return out;
  const kept: SnowFeature[] = [];
  for (let k = 0; k < FEATURE.maxPerTile; k++) {
    const f = out[Math.floor((k * out.length) / FEATURE.maxPerTile)];
    if (f) kept.push(f);
  }
  return kept;
}

// ---------------------------------------------------------------------------------------------
// Meshes: the snow surface of each feature, on the ground it was placed on.

/** Vertex and index arrays of the features of one tile, grouped (for culling) by `groups` slots. */
export interface FeatureMeshData {
  /** x, y, z per vertex (the ground plus the feature, lifted FEATURE_MESH_LIFT_M). */
  readonly positions: Float32Array;
  /** The feature's own slope (dy/dx, dy/dz) per vertex, to tilt the ground's normal by. */
  readonly slopes: Float32Array;
  /** Normalised int8 normal of ground plus feature per vertex (for lighting fallbacks and the shadow's normal bias). */
  readonly normals: Int8Array;
  /** 255 on a built kicker's dye line (the blue stripe a park paints along the lip), else 0. */
  readonly marks: Uint8Array;
  /**
   * Four per vertex, for painting a park table (snowFeatureMesh.ts): metres along it from its lip, from its
   * knuckle and from its landing's sweet spot, and metres across it from its centre line. All linear along a
   * row or a column, so the stripes the shader draws from them are as sharp as the screen, not the mesh.
   * NO_PAINT in the first for every other feature.
   */
  readonly park: Float32Array;
  /** 0..255 per vertex: how much the mesh covers the terrain (0 where the feature is thinner than 2 cm). */
  readonly cover: Uint8Array;
  /** Triangle indices, relative to each group's first vertex. */
  readonly index: Uint32Array;
  /** Per group g: vertices vOffsets[g] .. vOffsets[g + 1] - 1, indices iOffsets[g] .. iOffsets[g + 1] - 1. */
  readonly vOffsets: Int32Array;
  readonly iOffsets: Int32Array;
  /** Per feature drawn, 6 ints: its index in the list, its group, first vertex, vertex count, first index, index count. */
  readonly parts: Int32Array;
}

/** The feature mesh floats this far above the surface it follows, metres. */
export const FEATURE_MESH_LIFT_M = 0.03;
/** The `park` value of a vertex that is not on a table. */
export const NO_PAINT = 1e4;
/** Width of a built kicker's dye line, just behind its lip, metres. */
const DYE_LINE_M = 0.3;
/** The mesh covers the terrain fully once the feature is this thick, and not at all under 2 cm. */
const COVER_FROM_M = 0.02;
const COVER_TO_M = 0.35;

function rowsFor(f: SnowFeature): number[] {
  const out: number[] = [];
  if (f.kind === 'moguls') {
    for (let u = 0; u < f.len; u += 0.6) out.push(u);
  } else if (f.kind === 'roller') {
    for (let u = 0; u < f.len; u += 1.25) out.push(u);
  } else if (f.kind === 'table') {
    const d = f.table ?? defaultTable(f.len, f.height);
    // A raised run-in is a long smooth rise; the ramp's arc and the landing's curve bend gently: rows a metre
    // apart there, half a metre on the deck, and the lip, the step under it and the knuckle crisp.
    const inrun = d.inrunLenM ?? 0;
    for (let u = 0; u < inrun; u += 1.5) out.push(u);
    for (let u = inrun; u < d.rampM; u += 0.4) out.push(u);
    for (let u = d.rampM; u < d.rampM + d.deckM; u += 0.5) out.push(u);
    for (let u = d.rampM + d.deckM; u < f.len; u += 1) out.push(u);
    for (let u = d.rampM - 1.2; u <= d.rampM + 0.3; u += 0.1) out.push(u);
    for (let u = d.rampM + d.deckM - 0.5; u <= d.rampM + d.deckM + 1.5; u += 0.25) out.push(u);
    for (let u = f.len - 6; u < f.len; u += 0.5) out.push(u);
  } else if (f.kind === 'box') {
    for (let u = 0; u < f.len; u += 0.25) out.push(u);
    out.push(f.len - BOX.endM);
  } else if (f.kind === 'kicker') {
    const lipAt = FEATURE.kickerLipAt * f.len;
    for (let u = 0; u < f.len; u += 0.4) out.push(u);
    // The lip and its face crisp: they are what the rider leaves from.
    for (let u = lipAt - 0.6; u <= lipAt + FEATURE.kickerFaceM + 0.6; u += 0.1) out.push(u);
  } else {
    const lipAt = (f.kind === 'lip' ? FEATURE.lipAt : FEATURE.corniceLipAt) * f.len;
    const face = f.kind === 'lip' ? FEATURE.lipFaceM : FEATURE.corniceFaceM;
    for (let u = 0; u < f.len; u += 1) out.push(u);
    // Finer around the lip, which wanders by up to bend(): the face must stay crisp wherever it is.
    for (let u = lipAt - 2.4; u <= lipAt + face + 2.4; u += 0.2) out.push(u);
  }
  out.push(f.len);
  return [...new Set(out.filter((u) => u >= 0 && u <= f.len).map((u) => Math.round(u * 1000) / 1000))].sort((a, b) => a - b);
}

function columnsFor(f: SnowFeature): number[] {
  if (f.kind === 'table') {
    // Flat across the top (FEATURE.topShare of the half width) and easing down at the sides: columns a metre
    // apart on the top, close on the sides.
    const top = FEATURE.topShare.table * f.halfWidth;
    const out: number[] = [];
    const side = 7;
    for (let i = 0; i < side; i++) out.push(-f.halfWidth + ((f.halfWidth - top) * i) / side);
    const n = Math.max(2, Math.round((2 * top) / 1));
    for (let i = 0; i <= n; i++) out.push(-top + (2 * top * i) / n);
    for (let i = side - 1; i >= 0; i--) out.push(f.halfWidth - ((f.halfWidth - top) * i) / side);
    return out;
  }
  const step = f.kind === 'moguls' ? 0.6 : f.kind === 'roller' ? 1.25 : f.kind === 'kicker' ? 0.5 : f.kind === 'box' ? 0.1 : 1;
  const n = Math.max(2, Math.round((2 * f.halfWidth) / step));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(-f.halfWidth + (i * 2 * f.halfWidth) / n);
  return out;
}

/**
 * Meshes for a list of features on `ground`, grouped by `groupOf(feature)` (0 .. groups - 1). Each feature
 * is a grid in its own frame; rows where nothing of the feature stands are left out.
 */
export function featureMeshes(list: readonly SnowFeature[], ground: FeatureGround, groups: number, groupOf: (f: SnowFeature) => number): FeatureMeshData {
  const byGroup: Array<Array<{ f: SnowFeature; k: number }>> = Array.from({ length: groups }, () => []);
  list.forEach((f, k) => byGroup[Math.min(groups - 1, Math.max(0, groupOf(f)))]?.push({ f, k }));
  let vTotal = 0;
  let iTotal = 0;
  const plans = byGroup.map((fs) =>
    fs.map(({ f, k }) => {
      const us = rowsFor(f);
      const vs = columnsFor(f);
      vTotal += us.length * vs.length;
      iTotal += (us.length - 1) * (vs.length - 1) * 6;
      return { f, k, us, vs };
    }),
  );
  const parts = new Int32Array(list.length * 6);
  let pk = 0;
  const positions = new Float32Array(vTotal * 3);
  const slopes = new Float32Array(vTotal * 2);
  const normals = new Int8Array(vTotal * 3);
  const marks = new Uint8Array(vTotal);
  const park = new Float32Array(vTotal * 4);
  const cover = new Uint8Array(vTotal);
  const index = new Uint32Array(iTotal);
  const vOffsets = new Int32Array(groups + 1);
  const iOffsets = new Int32Array(groups + 1);
  let v = 0;
  let ii = 0;
  const e = 0.05;
  plans.forEach((plan, g) => {
    vOffsets[g] = v;
    iOffsets[g] = ii;
    const groupStart = v;
    for (const { f, k, us, vs } of plan) {
      const first = v - groupStart;
      const vStart = v;
      const iStart = ii;
      // The ground's slope once per feature (it changes little over one): the normal only sets the shadow bias.
      const gx = (ground.heightAt(f.x + 6.5, f.z) - ground.heightAt(f.x - 6.5, f.z)) / 13;
      const gz = (ground.heightAt(f.x, f.z + 6.5) - ground.heightAt(f.x, f.z - 6.5)) / 13;
      // A table's paint marks: its lip, its knuckle and where the design speed lands.
      const td = f.kind === 'table' ? (f.table ?? defaultTable(f.len, f.height)) : null;
      const lipU = td ? td.rampM : 0;
      const knuckleU = td ? td.rampM + td.deckM : 0;
      const sweetU = td ? (td.sweetM ?? knuckleU + 0.4 * td.landM) : 0;
      for (const u of us) {
        const t = u - f.len / 2;
        for (const w of vs) {
          const x = f.x + f.dirX * t - f.dirZ * w;
          const z = f.z + f.dirZ * t + f.dirX * w;
          const d = featureDelta(f, x, z);
          positions[v * 3] = x;
          positions[v * 3 + 1] = ground.heightAt(x, z) + d + FEATURE_MESH_LIFT_M;
          positions[v * 3 + 2] = z;
          const sx = (featureDelta(f, x + e, z) - featureDelta(f, x - e, z)) / (2 * e);
          const sz = (featureDelta(f, x, z + e) - featureDelta(f, x, z - e)) / (2 * e);
          slopes[v * 2] = sx;
          slopes[v * 2 + 1] = sz;
          const hx = gx + sx;
          const hz = gz + sz;
          const nl = Math.hypot(hx, 1, hz);
          normals[v * 3] = Math.round((-hx / nl) * 127);
          normals[v * 3 + 1] = Math.round((1 / nl) * 127);
          normals[v * 3 + 2] = Math.round((-hz / nl) * 127);
          cover[v] = Math.round(255 * smooth01(Math.min(1, Math.max(0, (d - COVER_FROM_M) / (COVER_TO_M - COVER_FROM_M)))));
          if (f.kind === 'kicker') {
            const lip = FEATURE.kickerLipAt * f.len;
            marks[v] = u >= lip - DYE_LINE_M && u <= lip + 0.01 && Math.abs(w) < f.halfWidth * FEATURE.topShare.kicker ? 255 : 0;
          }
          if (td) park.set([u - lipU, u - knuckleU, u - sweetU, w], v * 4);
          else park[v * 4] = NO_PAINT;
          v++;
        }
      }
      const cols = vs.length;
      for (let i = 0; i + 1 < us.length; i++) {
        for (let j = 0; j + 1 < cols; j++) {
          const a = first + i * cols + j;
          const b = a + 1;
          const c = a + cols;
          const dd = c + 1;
          // Seen from above with downhill towards +u and v to its right, (a, b, c) and (b, dd, c) face up.
          index[ii++] = a;
          index[ii++] = b;
          index[ii++] = c;
          index[ii++] = b;
          index[ii++] = dd;
          index[ii++] = c;
        }
      }
      parts.set([k, g, vStart, v - vStart, iStart, ii - iStart], pk * 6);
      pk++;
    }
  });
  vOffsets[groups] = v;
  iOffsets[groups] = ii;
  return { positions, slopes, normals, marks, park, cover, index, vOffsets, iOffsets, parts };
}

/**
 * The same meshes with only some features left, indices rebased, for removing features a newly cleared
 * corridor reaches without rebuilding the rest. `remap[k]` is feature k's index in the new list, or -1 to
 * drop it. Returns `data` itself when nothing is dropped or renumbered.
 */
export function compactFeatureMeshes(data: FeatureMeshData, remap: Int32Array): FeatureMeshData {
  const n = data.parts.length / 6;
  let vTotal = 0;
  let iTotal = 0;
  let same = true;
  for (let p = 0; p < n; p++) {
    const k = data.parts[p * 6] ?? 0;
    const to = remap[k] ?? -1;
    if (to !== k) same = false;
    if (to < 0) continue;
    vTotal += data.parts[p * 6 + 3] ?? 0;
    iTotal += data.parts[p * 6 + 5] ?? 0;
  }
  if (same) return data;
  const groups = data.vOffsets.length - 1;
  const positions = new Float32Array(vTotal * 3);
  const slopes = new Float32Array(vTotal * 2);
  const normals = new Int8Array(vTotal * 3);
  const marks = new Uint8Array(vTotal);
  const park = new Float32Array(vTotal * 4);
  const cover = new Uint8Array(vTotal);
  const index = new Uint32Array(iTotal);
  const vOffsets = new Int32Array(groups + 1);
  const iOffsets = new Int32Array(groups + 1);
  const parts: number[] = [];
  let v = 0;
  let ii = 0;
  for (let g = 0; g < groups; g++) {
    vOffsets[g] = v;
    iOffsets[g] = ii;
    const oldGroupStart = data.vOffsets[g] ?? 0;
    const newGroupStart = v;
    for (let p = 0; p < n; p++) {
      const o = p * 6;
      const to = remap[data.parts[o] ?? 0] ?? -1;
      if ((data.parts[o + 1] ?? -1) !== g || to < 0) continue;
      const vs = data.parts[o + 2] ?? 0;
      const vc = data.parts[o + 3] ?? 0;
      const is = data.parts[o + 4] ?? 0;
      const ic = data.parts[o + 5] ?? 0;
      positions.set(data.positions.subarray(vs * 3, (vs + vc) * 3), v * 3);
      slopes.set(data.slopes.subarray(vs * 2, (vs + vc) * 2), v * 2);
      normals.set(data.normals.subarray(vs * 3, (vs + vc) * 3), v * 3);
      marks.set(data.marks.subarray(vs, vs + vc), v);
      park.set(data.park.subarray(vs * 4, (vs + vc) * 4), v * 4);
      cover.set(data.cover.subarray(vs, vs + vc), v);
      // Old indices count from the old group's first vertex; new ones from the new group's.
      const shift = v - newGroupStart - (vs - oldGroupStart);
      for (let i = 0; i < ic; i++) index[ii + i] = (data.index[is + i] ?? 0) + shift;
      parts.push(to, g, v, vc, ii, ic);
      v += vc;
      ii += ic;
    }
  }
  vOffsets[groups] = v;
  iOffsets[groups] = ii;
  return { positions, slopes, normals, marks, park, cover, index, vOffsets, iOffsets, parts: new Int32Array(parts) };
}

// ---------------------------------------------------------------------------------------------
// The free-ride starter line: something to hit within the first half minute of riding.

/** Built kickers by size: lip height and ramp length (m), half width (m). */
export const STARTER_KICKERS = [
  { height: 0.8, ramp: 5, halfWidth: 4.5 },
  { height: 1.3, ramp: 7, halfWidth: 5.5 },
  { height: 2, ramp: 9.5, halfWidth: 6.5 },
] as const;

/**
 * What the starter line holds, by distance down the fall line from the start (metres): at 12 to 18 m/s
 * a rider reaches the first in under ten seconds and the large kicker within about thirty.
 */
export const STARTER_PLAN: ReadonlyArray<{ readonly at: number; readonly kind: 'kicker' | 'roller' | 'lip'; readonly size: number }> = [
  { at: 70, kind: 'kicker', size: 0 },
  { at: 140, kind: 'roller', size: 0 },
  { at: 210, kind: 'kicker', size: 1 },
  { at: 285, kind: 'lip', size: 0 },
  { at: 360, kind: 'kicker', size: 2 },
  { at: 440, kind: 'roller', size: 1 },
  { at: 520, kind: 'kicker', size: 1 },
];

/** Metres between the lanes of a kicker slot (centre to centre). */
export const STARTER_LANE_M = 16;

/** Where a starter slot is tried, in order: metres further down the line, metres to its right. */
const STARTER_TRIES: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [10, 0],
  [0, 10],
  [0, -10],
  [20, 0],
  [20, 12],
  [20, -12],
  [35, 0],
  [-10, 0],
];

export interface StarterGround extends FeatureGround {
  /** False where the ground is not loaded (the line stops there). */
  contains(x: number, z: number, margin: number): boolean;
}

export interface StarterSite {
  /** True where a tree trunk stands within `radius` metres of (x, z). */
  treeAt(x: number, z: number, radius: number): boolean;
}

/** Ground slope (degrees) along (dx, dz) from a to b metres past (x, z), as the mean drop. */
function meanSlopeDeg(ground: FeatureGround, x: number, z: number, dx: number, dz: number, a: number, b: number): number {
  const ha = ground.heightAt(x + dx * a, z + dz * a);
  const hb = ground.heightAt(x + dx * b, z + dz * b);
  return Math.atan((ha - hb) / (b - a)) * DEG;
}

/**
 * The line a rider takes who points downhill from (x, z) and does not turn: a point sliding on the ground
 * with snow friction and air drag, starting slowly along `heading` (radians from +x towards +z), so it
 * carries its momentum through small bumps and side slopes the way a rider does. A point every `step`
 * metres of travel; stops at `length` metres, where it comes to a stop, or where the ground is not loaded.
 */
export function fallLineFrom(ground: StarterGround, x: number, z: number, heading: number, length: number, step = 5): Array<{ x: number; z: number; dirX: number; dirZ: number; s: number }> {
  const out: Array<{ x: number; z: number; dirX: number; dirZ: number; s: number }> = [];
  const G = 9.81;
  const MU = 0.06;
  const DRAG = 0.004;
  const dt = 0.05;
  let px = x;
  let pz = z;
  let vx = Math.cos(heading) * 2;
  let vz = Math.sin(heading) * 2;
  let s = 0;
  let next = 0;
  for (let i = 0; i < 40_000 && s <= length; i++) {
    if (!ground.contains(px, pz, 20)) break;
    const e = 6;
    const gx = (ground.heightAt(px + e, pz) - ground.heightAt(px - e, pz)) / (2 * e);
    const gz = (ground.heightAt(px, pz + e) - ground.heightAt(px, pz - e)) / (2 * e);
    const n2 = 1 + gx * gx + gz * gz;
    let ax = (-G * gx) / n2;
    let az = (-G * gz) / n2;
    const v = Math.hypot(vx, vz);
    if (v > 1e-3) {
      const slow = (MU * G) / Math.sqrt(n2) + DRAG * v * v;
      ax -= (slow * vx) / v;
      az -= (slow * vz) / v;
    }
    vx += ax * dt;
    vz += az * dt;
    const speed = Math.hypot(vx, vz);
    if (speed < 0.5 && i > 200) break;
    if (s >= next) {
      out.push({ x: px, z: pz, dirX: vx / speed, dirZ: vz / speed, s });
      next += step;
    }
    px += vx * dt;
    pz += vz * dt;
    s += speed * dt;
  }
  return out;
}

/** Screen the starter kickers against the actual fall line before adding them.
 * A passive launch along the lip tangent, with no ollie or spin. Speeds are
 * along the board. Check for an early knuckle, hard impact or blocked exit. */
export function starterFlightClear(ground: StarterGround, site: StarterSite, f: SnowFeature): boolean {
  const ramp = f.len * FEATURE.kickerLipAt;
  const x = f.x + (ramp - f.len / 2) * f.dirX;
  const z = f.z + (ramp - f.len / 2) * f.dirZ;
  const at = (s: number) => ground.heightAt(x + f.dirX * s, z + f.dirZ * s);
  const lip = at(0) + f.height;
  const grade = at(0.5) - at(-0.5) + 2 * f.height / ramp;
  for (const speed of [14, 20, 26]) {
    const vx = speed / Math.hypot(1, grade);
    let landed = false;
    for (let d = 1; d <= 100; d++) {
      const px = x + f.dirX * d;
      const pz = z + f.dirZ * d;
      if (!ground.contains(px, pz, 3)) return false;
      const t = d / vx;
      const y = lip + grade * d - 4.905 * t * t;
      if (y > at(d) + featureDelta(f, px, pz)) continue;
      const slope = (at(d + 2) - at(d - 2)) / 4;
      const impact = (9.81 * t + vx * (slope - grade)) / Math.hypot(1, slope);
      if (t < 0.45 || slope > -0.07 || slope < -1.15 || impact > 13) return false;
      for (let s = -3; s <= 12; s += 3) {
        if (site.treeAt(px + f.dirX * s, pz + f.dirZ * s, 2.5)) return false;
      }
      landed = true;
      break;
    }
    if (!landed) return false;
  }
  return true;
}

/** The feature of one starter slot at a point on the line, or null where the ground does not suit it. */
function starterAt(ground: StarterGround, site: StarterSite, slot: (typeof STARTER_PLAN)[number], x: number, z: number, dirX: number, dirZ: number, seed: number): SnowFeature | null {
  const before = meanSlopeDeg(ground, x, z, dirX, dirZ, -20, 0);
  const after = meanSlopeDeg(ground, x, z, dirX, dirZ, 6, 30);
  // Not on a side hill: the ground across within a few degrees of level.
  const side = Math.abs(ground.heightAt(x - dirZ * 8, z + dirX * 8) - ground.heightAt(x + dirZ * 8, z - dirX * 8)) / 16;
  if (Math.atan(side) * DEG > 15) return null;
  // Steep faces too (a big-mountain start can be 40 degrees), short of where the shader paints rock.
  if (before < 5 || before > 45 || after > 47) return null;
  let f: SnowFeature;
  if (slot.kind === 'kicker') {
    const k = STARTER_KICKERS[slot.size] ?? STARTER_KICKERS[0];
    // A landing no flatter than the approach less 6 degrees, and not under 8, or the jump lands flat.
    if (after < before - 6 || after < 8) return null;
    const len = k.ramp / FEATURE.kickerLipAt;
    f = { kind: 'kicker', x, z, dirX, dirZ, len, halfWidth: k.halfWidth, height: k.height, seed };
  } else if (slot.kind === 'lip') {
    if (after < before - 4) return null;
    f = { kind: 'lip', x, z, dirX, dirZ, len: 15, halfWidth: 9, height: 1.1, seed };
  } else {
    f = { kind: 'roller', x, z, dirX, dirZ, len: slot.size === 0 ? 16 : 22, halfWidth: slot.size === 0 ? 12 : 15, height: slot.size === 0 ? 1.1 : 1.6, seed };
  }
  if (f.kind === 'kicker' && !starterFlightClear(ground, site, f)) return null;
  // No trunk on it or just beside it.
  const r = featureReach(f);
  for (let a = -r; a <= r; a += 3) {
    for (let b = -f.halfWidth - 2; b <= f.halfWidth + 2; b += 3) {
      if (site.treeAt(x + dirX * a - dirZ * b, z + dirZ * a + dirX * b, 1.5)) return null;
    }
  }
  return f;
}

/**
 * The free-ride starter line: built kickers of three sizes, with rollers and a wind lip between them,
 * down the fall line from the start (STARTER_PLAN). A slot whose ground does not suit it is tried up to
 * 30 m further on, then left out. Deterministic for a start and ground.
 */
export function placeStarterFeatures(ground: StarterGround, site: StarterSite, x: number, z: number, heading: number): SnowFeature[] {
  const last = STARTER_PLAN[STARTER_PLAN.length - 1];
  const line = fallLineFrom(ground, x, z, heading, (last?.at ?? 0) + 60);
  const out: SnowFeature[] = [];
  const fits = (f: SnowFeature): boolean => !overlapsAny(f, out, 4);
  STARTER_PLAN.forEach((slot, n) => {
    for (const [shift, side] of STARTER_TRIES) {
      const q = line.find((pt) => pt.s >= slot.at + shift);
      if (!q) return;
      const px = q.x - q.dirZ * side;
      const pz = q.z + q.dirX * side;
      const f = starterAt(ground, site, slot, px, pz, q.dirX, q.dirZ, hash3(Math.round(x), Math.round(z), n));
      if (!f || !fits(f)) continue;
      out.push(f);
      if (slot.kind === 'kicker') {
        // A park line has lanes: a smaller kicker to the left and a bigger one to the right, so a rider
        // a little off the line still finds one and can pick a size.
        for (const [lane, size] of [
          [-STARTER_LANE_M, Math.max(0, slot.size - 1)],
          [STARTER_LANE_M, Math.min(STARTER_KICKERS.length - 1, slot.size + 1)],
        ] as const) {
          const lx = px - q.dirZ * lane;
          const lz = pz + q.dirX * lane;
          const g = starterAt(ground, site, { ...slot, size }, lx, lz, q.dirX, q.dirZ, hash3(Math.round(lx), Math.round(lz), n));
          // Side by side with the slot's own kickers (their footprints do not overlap at this spacing); clear of the rest.
          if (g && !overlapsAny(g, out.filter((o) => !sameSlot(o, f)), 4)) out.push(g);
        }
      }
      return;
    }
  });
  return out;
}

/** True when `o` stands beside `f` in its lane row: the same direction, level along it, within two lanes across. */
function sameSlot(o: SnowFeature, f: SnowFeature): boolean {
  const along = (o.x - f.x) * f.dirX + (o.z - f.z) * f.dirZ;
  const across = -(o.x - f.x) * f.dirZ + (o.z - f.z) * f.dirX;
  return o.kind === 'kicker' && Math.abs(along) < 1 && Math.abs(across) <= 2 * STARTER_LANE_M + 1;
}

/** True when a feature's footprint (plus `gap` metres) overlaps any of `list`. */
export function overlapsAny(f: SnowFeature, list: readonly SnowFeature[], gap: number): boolean {
  const r = featureReach(f);
  return list.some((o) => Math.hypot(o.x - f.x, o.z - f.z) < r + featureReach(o) + gap);
}

/** True when (x, z) lies within `margin` metres of some feature's footprint (a box test in each feature's frame). */
export function nearAnyFeature(list: readonly SnowFeature[], x: number, z: number, margin: number): boolean {
  for (const f of list) {
    const u = frameU(f, x, z);
    if (u > -margin && u < f.len + margin && Math.abs(frameV(f, x, z)) < f.halfWidth + margin) return true;
  }
  return false;
}

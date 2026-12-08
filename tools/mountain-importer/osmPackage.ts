// Turns an Overpass answer into a mountain data package: every point goes through the same
// longitude/latitude to local metres transform the terrain uses (lonLatToWorld in
// src/geospatial/terrainSpec.ts), is clipped to the near window the game loads, thinned, and draped
// on the near heightmap. Pure (no I/O) so it is unit-tested; overpass.ts fetches, the scripts write.

import {
  LIFT_TYPES,
  OSM_ATTRIBUTION,
  OSM_LICENCE_URL,
  PACKAGE_SCHEMA_VERSION,
  PISTE_DIFFICULTIES,
  frameFor,
  pathLength,
  type LiftType,
  type MountainPackage,
  type PackageArea,
  type PackageLift,
  type PackagePiste,
  type PisteDifficulty,
} from '../../src/geospatial/mountainPackage.ts';
import type { MountainStart } from '../../src/geospatial/mountainTypes.ts';
import { lonLatToWorld, worldToLonLat, type Terrain, type TerrainLayout } from '../../src/geospatial/terrainSpec.ts';
import type { Bbox, OverpassElement, OverpassMember, OverpassNode, OverpassResult } from './overpass.ts';

export interface XZ {
  readonly x: number;
  readonly z: number;
}

export interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Thinning tolerance, metres: well under one terrain sample (13 m), so a drawn line cannot visibly leave the OSM one. */
export const SIMPLIFY_M = 2.5;
/** Pieces shorter than this after clipping are dropped. */
export const MIN_PIECE_M = 15;
/** A line whose points run the wrong way by more than this (uphill piste, downhill lift) is reversed. */
export const FLIP_M = 15;

const r1 = (v: number): number => Math.round(v * 10) / 10;

/** The longitude/latitude box of the near window, for the Overpass query. */
export function windowBbox(layout: TerrainLayout, bounds: Bounds): Bbox {
  const nw = worldToLonLat(layout, bounds.minX, bounds.minZ);
  const se = worldToLonLat(layout, bounds.maxX, bounds.maxZ);
  return { south: se.lat, west: nw.lon, north: nw.lat, east: se.lon };
}

// ---------------------------------------------------------------- geometry

/** The parts of a polyline inside the rectangle, with the crossing points interpolated (Liang-Barsky per segment). */
export function clipPolyline(pts: readonly XZ[], b: Bounds): XZ[][] {
  const out: XZ[][] = [];
  let cur: XZ[] = [];
  const flush = (): void => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const c = pts[i + 1]!;
    const dx = c.x - a.x;
    const dz = c.z - a.z;
    let t0 = 0;
    let t1 = 1;
    const edges: ReadonlyArray<readonly [number, number]> = [
      [-dx, a.x - b.minX],
      [dx, b.maxX - a.x],
      [-dz, a.z - b.minZ],
      [dz, b.maxZ - a.z],
    ];
    let inside = true;
    for (const [p, q] of edges) {
      if (p === 0) {
        if (q < 0) inside = false;
      } else {
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
    }
    if (!inside || t0 > t1) {
      flush();
      continue;
    }
    const p0 = { x: a.x + dx * t0, z: a.z + dz * t0 };
    const p1 = { x: a.x + dx * t1, z: a.z + dz * t1 };
    if (cur.length === 0 || t0 > 0) {
      flush();
      cur.push(p0);
    }
    cur.push(p1);
    if (t1 < 1) flush();
  }
  flush();
  return out;
}

/** Sutherland-Hodgman clip of a ring (first point not repeated) to the rectangle. Empty when it lies outside. */
export function clipPolygon(ring: readonly XZ[], b: Bounds): XZ[] {
  type Edge = { inside: (p: XZ) => boolean; cut: (p: XZ, q: XZ) => XZ };
  const edges: Edge[] = [
    { inside: (p) => p.x >= b.minX, cut: (p, q) => ({ x: b.minX, z: p.z + ((q.z - p.z) * (b.minX - p.x)) / (q.x - p.x) }) },
    { inside: (p) => p.x <= b.maxX, cut: (p, q) => ({ x: b.maxX, z: p.z + ((q.z - p.z) * (b.maxX - p.x)) / (q.x - p.x) }) },
    { inside: (p) => p.z >= b.minZ, cut: (p, q) => ({ x: p.x + ((q.x - p.x) * (b.minZ - p.z)) / (q.z - p.z), z: b.minZ }) },
    { inside: (p) => p.z <= b.maxZ, cut: (p, q) => ({ x: p.x + ((q.x - p.x) * (b.maxZ - p.z)) / (q.z - p.z), z: b.maxZ }) },
  ];
  let poly = [...ring];
  for (const e of edges) {
    if (poly.length === 0) break;
    const next: XZ[] = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i]!;
      const prev = poly[(i + poly.length - 1) % poly.length]!;
      if (e.inside(cur)) {
        if (!e.inside(prev)) next.push(e.cut(prev, cur));
        next.push(cur);
      } else if (e.inside(prev)) {
        next.push(e.cut(prev, cur));
      }
    }
    poly = next;
  }
  return poly.length >= 3 ? poly : [];
}

/** Douglas-Peucker thinning of an open polyline (keeps both ends). */
export function simplify(pts: readonly XZ[], tolM: number): XZ[] {
  if (pts.length <= 2) return [...pts];
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    const a = pts[lo]!;
    const c = pts[hi]!;
    const len = Math.hypot(c.x - a.x, c.z - a.z);
    let worst = -1;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = pts[i]!;
      const d = len === 0 ? Math.hypot(p.x - a.x, p.z - a.z) : Math.abs((c.x - a.x) * (a.z - p.z) - (a.x - p.x) * (c.z - a.z)) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolM && at > 0) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/** Thins a ring: the two points farthest apart anchor it, each half is thinned as a line. */
export function simplifyRing(ring: readonly XZ[], tolM: number): XZ[] {
  if (ring.length <= 4) return [...ring];
  const first = ring[0]!;
  let far = 1;
  let best = -1;
  ring.forEach((p, i) => {
    const d = Math.hypot(p.x - first.x, p.z - first.z);
    if (d > best) {
      best = d;
      far = i;
    }
  });
  const a = simplify(ring.slice(0, far + 1), tolM);
  const b = simplify([...ring.slice(far), first], tolM);
  const out = [...a, ...b.slice(1, -1)];
  return out.length >= 3 ? out : [...ring];
}

/** Joins open way segments end to end into closed rings (the outer rings of a multipolygon). Segments that never close are dropped. */
export function joinRings(segments: ReadonlyArray<readonly OverpassNode[]>): OverpassNode[][] {
  const key = (n: OverpassNode): string => `${n.lat.toFixed(7)},${n.lon.toFixed(7)}`;
  const pool = segments.filter((s) => s.length >= 2).map((s) => [...s]);
  const rings: OverpassNode[][] = [];
  while (pool.length) {
    let ring = pool.shift()!;
    let grew = true;
    while (grew && key(ring[0]!) !== key(ring[ring.length - 1]!)) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i]!;
        const end = key(ring[ring.length - 1]!);
        const start = key(ring[0]!);
        if (key(s[0]!) === end) ring = [...ring, ...s.slice(1)];
        else if (key(s[s.length - 1]!) === end) ring = [...ring, ...[...s].reverse().slice(1)];
        else if (key(s[s.length - 1]!) === start) ring = [...s, ...ring.slice(1)];
        else if (key(s[0]!) === start) ring = [...[...s].reverse(), ...ring.slice(1)];
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4 && key(ring[0]!) === key(ring[ring.length - 1]!)) rings.push(ring.slice(0, -1));
  }
  return rings;
}

// ---------------------------------------------------------------- tags

function pisteDifficulty(tags: Readonly<Record<string, string>>): PisteDifficulty | undefined {
  const raw = tags['piste:difficulty'];
  if (raw === 'extreme') return 'expert';
  return PISTE_DIFFICULTIES.find((d) => d === raw);
}

const text = (v: string | undefined): string | undefined => (v && v.trim() !== '' ? v.trim().slice(0, 80) : undefined);
const num = (v: string | undefined): number | undefined => {
  const n = v === undefined ? NaN : Number.parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

// ---------------------------------------------------------------- conversion

export interface Converted {
  readonly pistes: PackagePiste[];
  readonly lifts: PackageLift[];
  readonly areas: PackageArea[];
}

interface Way {
  readonly id: number;
  readonly tags: Readonly<Record<string, string>>;
  readonly nodes: readonly OverpassNode[];
}

const isClosed = (n: readonly OverpassNode[]): boolean => n.length >= 4 && n[0]!.lat === n[n.length - 1]!.lat && n[0]!.lon === n[n.length - 1]!.lon;

/**
 * Converts the elements of an Overpass answer. `terrain` gives the frame (its layout), the clip
 * rectangle (its near window) and the heights to drape on.
 */
export function convertOsm(elements: readonly OverpassElement[], terrain: Terrain): Converted {
  const { layout, near } = terrain;
  const bounds: Bounds = { minX: near.originX, maxX: near.originX + near.extent, minZ: near.originZ, maxZ: near.originZ + near.extent };
  const toLocal = (nodes: readonly OverpassNode[]): XZ[] => nodes.map((n) => lonLatToWorld(layout, n.lon, n.lat));
  const drape = (pts: readonly XZ[]): number[] => pts.flatMap((p) => [r1(p.x), r1(p.z), r1(near.heightAt(p.x, p.z))]);
  const pistes: PackagePiste[] = [];
  const lifts: PackageLift[] = [];
  const areas: PackageArea[] = [];

  /** The pieces of a line inside the window, thinned and draped, each with the numbers every feature carries. */
  const pieces = (nodes: readonly OverpassNode[]): number[][] =>
    clipPolyline(toLocal(nodes), bounds)
      .map((seg) => simplify(seg, SIMPLIFY_M))
      .map(drape)
      .filter((pts) => pathLength(pts) >= MIN_PIECE_M);
  const ring = (nodes: readonly OverpassNode[]): number[] | null => {
    const poly = clipPolygon(toLocal(nodes), bounds);
    if (poly.length < 3) return null;
    const thin = simplifyRing(poly, SIMPLIFY_M);
    return thin.length >= 3 ? drape(thin) : null;
  };
  const reverse = (pts: readonly number[]): number[] => {
    const out: number[] = [];
    for (let i = pts.length - 3; i >= 0; i -= 3) out.push(pts[i]!, pts[i + 1]!, pts[i + 2]!);
    return out;
  };
  const partOf = (list: readonly unknown[], i: number): { part?: number } => (list.length > 1 ? { part: i + 1 } : {});

  const ways = new Map<number, Way>();
  const rels: OverpassElement[] = [];
  for (const e of elements) {
    if (e.type === 'way' && e.geometry && e.tags) ways.set(e.id, { id: e.id, tags: e.tags, nodes: e.geometry });
    else if (e.type === 'relation' && e.members && e.tags) rels.push(e);
  }
  // A piste relation names pistes whose member ways carry no tags of their own: give those ways the relation's tags.
  for (const rel of rels) {
    const tags = rel.tags!;
    if (tags['piste:type'] !== 'downhill' || tags['type'] === 'multipolygon') continue;
    for (const m of rel.members!) {
      if (m.type !== 'way' || !m.geometry || m.geometry.length < 2 || ways.has(m.ref)) continue;
      ways.set(m.ref, { id: m.ref, tags, nodes: m.geometry });
    }
  }

  for (const w of ways.values()) {
    const t = w.tags;
    const lift = t['aerialway'];
    if (t['piste:type'] === 'downhill') {
      const name = text(t['piste:name'] ?? t['name']);
      const ref = text(t['piste:ref'] ?? t['ref']);
      const difficulty = pisteDifficulty(t);
      const grooming = text(t['piste:grooming']);
      const common = { ...(name ? { name } : {}), ...(ref ? { ref } : {}), ...(difficulty ? { difficulty } : {}), ...(grooming ? { grooming } : {}) };
      if (t['area'] === 'yes' && isClosed(w.nodes)) {
        const pts = ring(w.nodes.slice(0, -1));
        if (pts) pistes.push({ osmId: w.id, ...common, area: true, lengthM: r1(pathLength(pts, true)), dropM: 0, pts });
        continue;
      }
      const parts = pieces(w.nodes);
      parts.forEach((p0, i) => {
        let pts = p0;
        const drop = (pts[2] ?? 0) - (pts[pts.length - 1] ?? 0);
        const flipped = drop < -FLIP_M;
        if (flipped) pts = reverse(pts);
        pistes.push({
          osmId: w.id,
          ...partOf(parts, i),
          ...common,
          ...(flipped ? { flipped: true as const } : {}),
          lengthM: r1(pathLength(pts)),
          dropM: r1((pts[2] ?? 0) - (pts[pts.length - 1] ?? 0)),
          pts,
        });
      });
    } else if (lift && (LIFT_TYPES as readonly string[]).includes(lift)) {
      const name = text(t['name']);
      const capacity = num(t['aerialway:capacity']);
      const occupancy = num(t['aerialway:occupancy']);
      const durationMin = num(t['aerialway:duration']);
      const parts = pieces(w.nodes);
      parts.forEach((p0, i) => {
        let pts = p0;
        const rise = (pts[pts.length - 1] ?? 0) - (pts[2] ?? 0);
        const flipped = lift !== 'zip_line' && rise < -FLIP_M;
        if (flipped) pts = reverse(pts);
        lifts.push({
          osmId: w.id,
          ...partOf(parts, i),
          type: lift as LiftType,
          ...(name ? { name } : {}),
          ...(capacity ? { capacity: Math.round(capacity) } : {}),
          ...(occupancy ? { occupancy: Math.round(occupancy) } : {}),
          ...(durationMin ? { durationMin } : {}),
          ...(flipped ? { flipped: true as const } : {}),
          lengthM: r1(pathLength(pts)),
          riseM: r1((pts[pts.length - 1] ?? 0) - (pts[2] ?? 0)),
          pts,
        });
      });
    } else if (t['landuse'] === 'winter_sports' && isClosed(w.nodes)) {
      const pts = ring(w.nodes.slice(0, -1));
      const name = text(t['name']);
      if (pts) areas.push({ osmId: w.id, ...(name ? { name } : {}), pts });
    }
  }

  // Multipolygons: the outer ways of a winter sports area (or an area piste) joined into rings.
  for (const rel of rels) {
    const t = rel.tags!;
    const isArea = t['landuse'] === 'winter_sports';
    const isAreaPiste = t['piste:type'] === 'downhill' && t['type'] === 'multipolygon';
    if (!isArea && !isAreaPiste) continue;
    const outer = rel.members!.filter((m: OverpassMember) => m.type === 'way' && (m.role === 'outer' || m.role === '') && m.geometry && m.geometry.length >= 2).map((m) => m.geometry!);
    const rings = joinRings(outer).map(ring).filter((r): r is number[] => r !== null);
    const name = text(t['name'] ?? t['piste:name']);
    rings.forEach((pts, i) => {
      if (isArea) areas.push({ osmId: rel.id, ...partOf(rings, i), ...(name ? { name } : {}), pts });
      else {
        const difficulty = pisteDifficulty(t);
        pistes.push({ osmId: rel.id, ...partOf(rings, i), ...(name ? { name } : {}), ...(difficulty ? { difficulty } : {}), area: true, lengthM: r1(pathLength(pts, true)), dropM: 0, pts });
      }
    });
  }

  const byId = <T extends { osmId: number; part?: number }>(a: T, b: T): number => a.osmId - b.osmId || (a.part ?? 0) - (b.part ?? 0);
  return { pistes: pistes.sort(byId), lifts: lifts.sort(byId), areas: areas.sort(byId) };
}

// ---------------------------------------------------------------- package

export interface BuildInput {
  readonly id: string;
  readonly name: string;
  readonly origin: MountainPackage['origin'];
  /** ISO date. */
  readonly generated: string;
  readonly summit: { readonly lat: number; readonly lon: number; readonly elevM: number };
  readonly summitSource: string;
  readonly start: MountainStart;
  readonly center: { readonly lat: number; readonly lon: number };
  /** The terrain window around `center`. */
  readonly terrain: Terrain;
  /** The Overpass answer, or null when OpenStreetMap was not queried. */
  readonly osm: OverpassResult | null;
  readonly osmQuery?: string;
}

export function buildMountainPackage(input: BuildInput): MountainPackage {
  const { terrain } = input;
  const at = (lat: number, lon: number): { lat: number; lon: number; x: number; z: number; y: number } => {
    const w = lonLatToWorld(terrain.layout, lon, lat);
    return { lat, lon, x: r1(w.x), z: r1(w.z), y: r1(terrain.near.heightAt(w.x, w.z)) };
  };
  const converted = input.osm ? convertOsm(input.osm.elements, terrain) : { pistes: [], lifts: [], areas: [] };
  const km = (list: ReadonlyArray<{ lengthM: number }>): number => Math.round(list.reduce((s, f) => s + f.lengthM, 0) / 10) / 100;
  const lines = converted.pistes.filter((p) => !p.area);
  return {
    schema: PACKAGE_SCHEMA_VERSION,
    id: input.id,
    name: input.name,
    origin: input.origin,
    generated: input.generated,
    frame: frameFor(input.center),
    summit: { ...at(input.summit.lat, input.summit.lon), elevM: input.summit.elevM },
    start: { ...at(input.start.lat, input.start.lon), headingDeg: input.start.headingDeg, verticalM: input.start.verticalM },
    pistes: converted.pistes,
    lifts: converted.lifts,
    areas: converted.areas,
    stats: { pistes: lines.length, pisteKm: km(lines), lifts: converted.lifts.length, liftKm: km(converted.lifts), areas: converted.areas.length },
    sources: {
      elevation: 'AWS Terrain Tiles, terrarium zoom 13 (https://registry.opendata.aws/terrain-tiles/)',
      summit: input.summitSource,
      ...(input.osm
        ? {
            osm: {
              query: input.osmQuery ?? 'piste:type=downhill, aerialway=*, landuse=winter_sports inside the near terrain window (Overpass API)',
              queried: input.osm.queried,
              dataTimestamp: input.osm.dataTimestamp,
              licence: 'ODbL 1.0' as const,
              licenceUrl: OSM_LICENCE_URL,
            },
          }
        : {}),
    },
    attribution: [
      ...(input.osm ? [OSM_ATTRIBUTION] : []),
      'Elevation: AWS Terrain Tiles (credits per region: https://github.com/tilezen/joerd/blob/master/docs/attribution.md)',
    ],
    licence: input.osm
      ? 'The pistes, lifts and areas in this file are derived from OpenStreetMap data and are available under the Open Database Licence 1.0 (https://www.openstreetmap.org/copyright).'
      : 'No OpenStreetMap data in this file.',
  };
}

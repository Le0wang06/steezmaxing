// Turns an Overpass answer into a mountain's runs file (src/terrain/pisteData.ts): every point goes through
// the game's own lon/lat to local metres transform, is clipped to the near window, thinned and rounded to the
// metre; piste lines are turned to run downhill on the game's own ground. Pure (no I/O): fetch-pistes.ts asks
// Overpass and writes the files, tests/unit/realRuns.test.ts feeds it a made-up answer.
//
// OpenStreetMap data is ODbL 1.0: © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).

import { clipPolygon, clipPolyline, joinRings, simplify, simplifyRing, type Bounds, type XZ } from '../mountain-importer/osmPackage.ts';
import type { Bbox, OverpassElement, OverpassNode } from '../mountain-importer/overpass.ts';
import { lonLatToWorld, type TerrainLayout } from '../../src/geospatial/terrainSpec.ts';
import { PISTE_ATTRIBUTION, PISTE_FILE_SCHEMA, PISTE_LICENCE_URL, RUN_DIFFICULTIES, type PisteFile, type PisteLift, type PisteRun, type RunDifficulty } from '../../src/terrain/pisteData.ts';

/** Thinning tolerance (m): well under a terrain sample (12 to 19 m), so the baked line stays on the OSM one. */
export const BAKE_SIMPLIFY_M = 2;
/** Pieces shorter than this after clipping are dropped (m). */
export const BAKE_MIN_PIECE_M = 30;
/** A piste whose last point stands this much above its first is reversed (m). */
export const BAKE_FLIP_M = 5;
/** Widths above this are mapping slips (a whole bowl tagged as one width), not a run's width (m). */
const MAX_WIDTH_M = 150;

const LIFT_REGEX = '^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet)$';

/** The one query: downhill pistes and terrain parks (ways and relations) and lifts inside a box, with tags. */
export function bakeQuery(box: Bbox): string {
  const b = [box.south, box.west, box.north, box.east].map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:120][bbox:${b}];
(
  way["piste:type"~"^(downhill|snow_park)$"];
  relation["piste:type"~"^(downhill|snow_park)$"];
  way["leisure"="snow_park"];
  way["aerialway"~"${LIFT_REGEX}"];
);
out geom tags;`;
}

/** A run named as a terrain park (a tube park, a parking or a lift named after a park is not one). */
export function namedAsPark(name: string | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase();
  if (/tub(e|ing)|parking|car park|parkway|parklane|park lane/.test(n)) return false;
  return /\b(terrain ?park|snow ?park|fun ?park|park)\b|snowpark|funpark|boardercross|slopestyle|half ?pipe|superpipe/.test(n);
}

function difficulty(tags: Readonly<Record<string, string>>): RunDifficulty | undefined {
  const raw = tags['piste:difficulty'];
  if (raw === 'extreme') return 'expert';
  return RUN_DIFFICULTIES.find((d) => d === raw);
}

/** `width` or `piste:width` as metres ("30", "30 m", "30m"); undefined when absent or not believable. */
export function widthOf(tags: Readonly<Record<string, string>>): number | undefined {
  const raw = tags['piste:width'] ?? tags['width'];
  if (!raw) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m|metres|meters)?\s*$/i.exec(raw);
  if (!m) return undefined;
  const w = Number.parseFloat(m[1] ?? '');
  return Number.isFinite(w) && w >= 3 && w <= MAX_WIDTH_M ? w : undefined;
}

const text = (v: string | undefined): string | undefined => (v && v.trim() !== '' ? v.trim().slice(0, 60) : undefined);

const lengthOf = (pts: readonly XZ[]): number => pts.reduce((s, p, i) => (i === 0 ? 0 : s + Math.hypot(p.x - pts[i - 1]!.x, p.z - pts[i - 1]!.z)), 0);

/** Flat x, z array rounded to the metre, with points that round onto the one before dropped. */
function flat(pts: readonly XZ[]): number[] {
  const out: number[] = [];
  for (const p of pts) {
    const x = Math.round(p.x);
    const z = Math.round(p.z);
    if (out.length >= 2 && out[out.length - 2] === x && out[out.length - 1] === z) continue;
    out.push(x, z);
  }
  return out;
}

export interface BakeGround {
  heightAt(x: number, z: number): number;
}

interface Way {
  readonly id: number;
  readonly tags: Readonly<Record<string, string>>;
  readonly nodes: readonly OverpassNode[];
}

const isClosed = (n: readonly OverpassNode[]): boolean => n.length >= 4 && n[0]!.lat === n[n.length - 1]!.lat && n[0]!.lon === n[n.length - 1]!.lon;

/** The runs and lifts of an Overpass answer, in `layout`'s metres, clipped to `bounds`, pistes turned downhill on `ground`. */
export function bakeElements(elements: readonly OverpassElement[], layout: TerrainLayout, bounds: Bounds, ground: BakeGround): { runs: PisteRun[]; lifts: PisteLift[] } {
  const toLocal = (nodes: readonly OverpassNode[]): XZ[] => nodes.map((n) => lonLatToWorld(layout, n.lon, n.lat));
  const lines = (nodes: readonly OverpassNode[]): XZ[][] =>
    clipPolyline(toLocal(nodes), bounds)
      .map((seg) => simplify(seg, BAKE_SIMPLIFY_M))
      .filter((seg) => lengthOf(seg) >= BAKE_MIN_PIECE_M);
  const ring = (nodes: readonly OverpassNode[]): XZ[] | null => {
    const poly = clipPolygon(toLocal(nodes), bounds);
    if (poly.length < 3) return null;
    const thin = simplifyRing(poly, BAKE_SIMPLIFY_M);
    return thin.length >= 3 ? thin : null;
  };
  const runs: PisteRun[] = [];
  const lifts: PisteLift[] = [];
  const ways = new Map<number, Way>();
  const rels: OverpassElement[] = [];
  for (const e of elements) {
    if (e.type === 'way' && e.geometry && e.tags) ways.set(e.id, { id: e.id, tags: e.tags, nodes: e.geometry });
    else if (e.type === 'relation' && e.members && e.tags) rels.push(e);
  }
  // A piste relation names pistes whose member ways carry no piste tags of their own: they take the relation's.
  for (const rel of rels) {
    const t = rel.tags!;
    if (!t['piste:type'] || t['type'] === 'multipolygon') continue;
    for (const m of rel.members!) {
      if (m.type !== 'way' || !m.geometry || m.geometry.length < 2) continue;
      const own = ways.get(m.ref);
      if (own && own.tags['piste:type']) continue;
      ways.set(m.ref, { id: m.ref, tags: { ...own?.tags, ...t }, nodes: m.geometry });
    }
  }
  const runTags = (t: Readonly<Record<string, string>>): Omit<PisteRun, 'osm' | 'xz'> => {
    const name = text(t['piste:name'] ?? t['name']);
    const ref = text(t['piste:ref'] ?? t['ref']);
    const diff = difficulty(t);
    const groom = text(t['piste:grooming']);
    const width = widthOf(t);
    const park = t['piste:type'] === 'snow_park' || t['leisure'] === 'snow_park' || namedAsPark(name);
    return { ...(name ? { name } : {}), ...(ref ? { ref } : {}), ...(diff ? { diff } : {}), ...(groom ? { groom } : {}), ...(width ? { width } : {}), ...(park ? { park: true as const } : {}) };
  };
  for (const w of ways.values()) {
    const t = w.tags;
    const pisteType = t['piste:type'];
    const isPiste = pisteType === 'downhill' || pisteType === 'snow_park' || t['leisure'] === 'snow_park';
    if (isPiste) {
      const tags = runTags(t);
      if ((t['area'] === 'yes' || t['leisure'] === 'snow_park') && isClosed(w.nodes)) {
        const r = ring(w.nodes.slice(0, -1));
        if (r) runs.push({ osm: w.id, ...tags, area: true, xz: flat(r) });
        continue;
      }
      for (const seg of lines(w.nodes)) {
        const a = seg[0]!;
        const b = seg[seg.length - 1]!;
        const rise = ground.heightAt(b.x, b.z) - ground.heightAt(a.x, a.z);
        const down = rise > BAKE_FLIP_M ? [...seg].reverse() : seg;
        const xz = flat(down);
        if (xz.length >= 4) runs.push({ osm: w.id, ...tags, xz });
      }
    } else if (t['aerialway']) {
      const name = text(t['name']);
      for (const seg of lines(w.nodes)) {
        const a = seg[0]!;
        const b = seg[seg.length - 1]!;
        const up = ground.heightAt(b.x, b.z) - ground.heightAt(a.x, a.z) < -BAKE_FLIP_M ? [...seg].reverse() : seg;
        const xz = flat(up);
        if (xz.length >= 4) lifts.push({ osm: w.id, type: t['aerialway'], ...(name ? { name } : {}), xz });
      }
    }
  }
  // Multipolygon pistes and parks: their outer ways joined into rings.
  for (const rel of rels) {
    const t = rel.tags!;
    if (!t['piste:type'] || t['type'] !== 'multipolygon') continue;
    const outer = rel.members!.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '') && m.geometry && m.geometry.length >= 2).map((m) => m.geometry!);
    for (const r of joinRings(outer).map(ring)) if (r) runs.push({ osm: rel.id, ...runTags(t), area: true, xz: flat(r) });
  }
  const byId = <T extends { osm: number; xz: readonly number[] }>(a: T, b: T): number => a.osm - b.osm || (a.xz[0] ?? 0) - (b.xz[0] ?? 0) || (a.xz[1] ?? 0) - (b.xz[1] ?? 0);
  return { runs: runs.sort(byId), lifts: lifts.sort(byId) };
}

export interface BakeInput {
  readonly id: string;
  readonly frame: { readonly lat: number; readonly lon: number };
  readonly generated: string;
  readonly query: string;
  readonly queried: string;
  readonly dataTimestamp: string;
  readonly runs: readonly PisteRun[];
  readonly lifts: readonly PisteLift[];
}

export function pisteFile(input: BakeInput): PisteFile {
  return {
    schema: PISTE_FILE_SCHEMA,
    id: input.id,
    frame: { lat: input.frame.lat, lon: input.frame.lon },
    generated: input.generated,
    source: {
      query: input.query.replace(/\s+/g, ' '),
      queried: input.queried,
      dataTimestamp: input.dataTimestamp,
      licence: 'ODbL 1.0',
      licenceUrl: PISTE_LICENCE_URL,
    },
    attribution: PISTE_ATTRIBUTION,
    runs: [...input.runs],
    lifts: [...input.lifts],
  };
}

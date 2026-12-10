// A mountain's real runs: the OpenStreetMap pistes, parks and lifts inside the window the game loads,
// baked offline by tools/terrain/fetch-pistes.ts into public/trails/<id>.json. The game never asks
// OpenStreetMap for anything: it fetches this one small file when a mountain loads.
//
// Every line is in the game's local metres (x east, z south) of the layout centred on `frame` (lonLatToWorld
// in src/geospatial/terrainSpec.ts), rounded to the metre, as a flat x, z array. Piste lines run downhill
// (the bake reverses an OSM way drawn uphill, measured on the game's own ground); lifts run up.
//
// OpenStreetMap data is ODbL 1.0: © OpenStreetMap contributors (https://www.openstreetmap.org/copyright).

import { layoutFor, lonLatToWorld, worldToLonLat, type TerrainLayout } from '../geospatial/terrainSpec.ts';

export const PISTE_FILE_SCHEMA = 1;
export const PISTE_ATTRIBUTION = '© OpenStreetMap contributors';
export const PISTE_LICENCE_URL = 'https://www.openstreetmap.org/copyright';

/** OSM `piste:difficulty`, with `extreme` read as expert. */
export const RUN_DIFFICULTIES = ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride'] as const;
export type RunDifficulty = (typeof RUN_DIFFICULTIES)[number];

export interface PisteRun {
  /** The OSM way (or relation) id. */
  readonly osm: number;
  readonly name?: string;
  readonly ref?: string;
  readonly diff?: RunDifficulty;
  /** OSM `piste:grooming`: classic, mogul, backcountry, no, ... */
  readonly groom?: string;
  /** OSM `width` (or `piste:width`), metres. */
  readonly width?: number;
  /** A terrain park: `piste:type=snow_park`, or a run named as a park. */
  readonly park?: true;
  /** A ring (first point not repeated) covering the slope, instead of a centre line. */
  readonly area?: true;
  /** x, z pairs, metres. */
  readonly xz: readonly number[];
}

export interface PisteLift {
  readonly osm: number;
  /** OSM `aerialway`: chair_lift, gondola, drag_lift, ... */
  readonly type: string;
  readonly name?: string;
  /** x, z pairs from the bottom station to the top, metres. */
  readonly xz: readonly number[];
}

export interface PisteFile {
  readonly schema: typeof PISTE_FILE_SCHEMA;
  readonly id: string;
  /** The layout centre the coordinates are in (the mountain's `center` when baked). */
  readonly frame: { readonly lat: number; readonly lon: number };
  /** ISO date the file was baked. */
  readonly generated: string;
  readonly source: {
    readonly query: string;
    /** The day OpenStreetMap was asked, and its database time behind the answer. */
    readonly queried: string;
    readonly dataTimestamp: string;
    readonly licence: 'ODbL 1.0';
    readonly licenceUrl: typeof PISTE_LICENCE_URL;
  };
  readonly attribution: string;
  readonly runs: readonly PisteRun[];
  readonly lifts: readonly PisteLift[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkXz(label: string, xz: unknown, min: number, problems: string[]): void {
  if (!Array.isArray(xz)) {
    problems.push(`${label}: xz is not an array`);
    return;
  }
  if (xz.length % 2 !== 0) problems.push(`${label}: xz length ${xz.length} is odd`);
  if (xz.length < min * 2) problems.push(`${label}: fewer than ${min} points`);
  if (xz.some((v) => typeof v !== 'number' || !Number.isFinite(v))) problems.push(`${label}: xz holds a value that is not a finite number`);
}

/** Structural check of a parsed file. Every problem found; empty when the file is sound. */
export function validatePisteFile(value: unknown): string[] {
  if (!isObject(value)) return ['the file is not an object'];
  const problems: string[] = [];
  if (value['schema'] !== PISTE_FILE_SCHEMA) problems.push(`schema is ${String(value['schema'])}, this build reads ${PISTE_FILE_SCHEMA}`);
  if (typeof value['id'] !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value['id'])) problems.push('id is missing or not a slug');
  const frame = value['frame'];
  if (!isObject(frame) || typeof frame['lat'] !== 'number' || typeof frame['lon'] !== 'number') problems.push('frame is incomplete');
  if (value['attribution'] !== PISTE_ATTRIBUTION) problems.push(`attribution is not "${PISTE_ATTRIBUTION}"`);
  const source = value['source'];
  if (!isObject(source) || source['licence'] !== 'ODbL 1.0') problems.push('source licence is not ODbL 1.0');
  const runs = value['runs'];
  if (!Array.isArray(runs)) problems.push('runs is not an array');
  else
    runs.forEach((r: unknown, i) => {
      if (!isObject(r) || typeof r['osm'] !== 'number') {
        problems.push(`runs[${i}] has no osm id`);
        return;
      }
      checkXz(`runs[${i}] (osm ${String(r['osm'])})`, r['xz'], r['area'] === true ? 3 : 2, problems);
      if (r['diff'] !== undefined && !RUN_DIFFICULTIES.includes(r['diff'] as RunDifficulty)) problems.push(`runs[${i}]: unknown difficulty`);
      if (r['width'] !== undefined && (typeof r['width'] !== 'number' || !(r['width'] > 0))) problems.push(`runs[${i}]: width is not a positive number`);
    });
  const lifts = value['lifts'];
  if (!Array.isArray(lifts)) problems.push('lifts is not an array');
  else
    lifts.forEach((l: unknown, i) => {
      if (!isObject(l) || typeof l['osm'] !== 'number' || typeof l['type'] !== 'string') {
        problems.push(`lifts[${i}] has no osm id or type`);
        return;
      }
      checkXz(`lifts[${i}] (osm ${String(l['osm'])})`, l['xz'], 2, problems);
    });
  return problems;
}

/**
 * The file's runs in another layout's metres (the game's layout is the mountain's centre, so this is the identity
 * unless the centre moved since the bake): every point goes to longitude and latitude and back.
 */
export function runsInLayout(file: PisteFile, layout: TerrainLayout): PisteRun[] {
  if (Math.abs(file.frame.lon - layout.lon) < 1e-9 && Math.abs(file.frame.lat - layout.lat) < 1e-9) return [...file.runs];
  const from = layoutFor(file.frame.lon, file.frame.lat);
  return file.runs.map((r) => {
    const xz: number[] = [];
    for (let i = 0; i + 1 < r.xz.length; i += 2) {
      const ll = worldToLonLat(from, r.xz[i] ?? 0, r.xz[i + 1] ?? 0);
      const w = lonLatToWorld(layout, ll.lon, ll.lat);
      xz.push(w.x, w.z);
    }
    return { ...r, xz };
  });
}

// ---------------------------------------------------------------- loading (browser)

const FETCH_TIMEOUT_MS = 8000;
const cache = new Map<string, Promise<PisteFile | null>>();

export function pisteFileUrl(id: string, baseUrl: string): string {
  return `${baseUrl}trails/${id}.json`;
}

async function fetchPisteFile(id: string, baseUrl: string): Promise<PisteFile | null> {
  const res = await fetch(pisteFileUrl(id, baseUrl), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Runs of ${id}: HTTP ${res.status}`);
  // A dev server answers an unknown path with index.html: that is "no runs", not a broken file.
  if (!(res.headers.get('content-type') ?? '').includes('json')) return null;
  const parsed: unknown = await res.json();
  const problems = validatePisteFile(parsed);
  if (problems.length > 0) throw new Error(`Runs of ${id} are not usable: ${problems.slice(0, 3).join('; ')}`);
  return parsed as PisteFile;
}

/**
 * A mountain's baked runs, fetched once per page; null when it has none (the game then lays its generated
 * lines). Rejects on a network failure or a file that fails validation; a rejected load is not cached.
 */
export function loadPisteFile(id: string, baseUrl: string): Promise<PisteFile | null> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return Promise.resolve(null);
  let hit = cache.get(id);
  if (!hit) {
    hit = fetchPisteFile(id, baseUrl);
    cache.set(id, hit);
    hit.catch(() => cache.delete(id));
  }
  return hit;
}

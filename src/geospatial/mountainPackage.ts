// The standardized mountain data package: one JSON file per mountain (public/mountains/<id>.json)
// holding what the game knows about a mountain beyond its heightmap: the summit, the start, the
// pistes, the lifts and the outline of the winter sports area, in the same local metres the
// terrain uses. Built offline by tools/mountain-importer/ (build-packages.ts for the curated
// mountains, import-mountain.ts for any coordinate); read lazily by mountainPackageLoader.ts.
// This file is types, constants and the pure helpers that read a package; it has no I/O.
//
// Local frame: the one `layoutFor(frame.lon, frame.lat)` gives (src/geospatial/terrainSpec.ts).
// x grows east, z grows south, y is altitude in metres, the origin is the centre sample of the near
// terrain window the game loads for this mountain. Every geometry is a flat array of x, z, y
// triples in metres, rounded to 0.1 m.
//
// Licence: the pistes, lifts and areas are derived from OpenStreetMap, which is ODbL 1.0. A package
// file is therefore an ODbL derived database, and anything that shows it must say
// "© OpenStreetMap contributors" (see `attribution` in each file and docs/MOUNTAINS.md).

import { layoutFor, lonLatToWorld, worldToLonLat, NEAR_SAMPLES, NEAR_ZOOM, type TerrainLayout } from './terrainSpec.ts';

export const PACKAGE_SCHEMA_VERSION = 1;

/** The notice every package carries, and any screen that draws its pistes, lifts or outline must show. */
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const OSM_LICENCE_URL = 'https://www.openstreetmap.org/copyright';

export const PISTE_DIFFICULTIES = ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride'] as const;
export type PisteDifficulty = (typeof PISTE_DIFFICULTIES)[number];

/** OSM `aerialway=*` values kept as lifts (pylons and stations are points and are left out). */
export const LIFT_TYPES = [
  'cable_car',
  'gondola',
  'mixed_lift',
  'chair_lift',
  'drag_lift',
  't-bar',
  'j-bar',
  'platter',
  'rope_tow',
  'magic_carpet',
  'zip_line',
  'goods',
] as const;
export type LiftType = (typeof LIFT_TYPES)[number];

/** A downhill piste. Lines run from the top to the bottom; an area piste is a ring (the first point is not repeated). */
export interface PackagePiste {
  readonly osmId: number;
  /** Set when one OSM way leaves and re-enters the loaded window, giving several pieces. */
  readonly part?: number;
  readonly name?: string;
  readonly ref?: string;
  readonly difficulty?: PisteDifficulty;
  /** OSM `piste:grooming`: classic, skating, backcountry, mogul, ... */
  readonly grooming?: string;
  /** True for a ring that covers a slope (open runs and pistes drawn as areas) instead of a line. */
  readonly area?: true;
  /** True when the OSM way ran uphill and the points were reversed so the line runs downhill. */
  readonly flipped?: true;
  /** Length along the line (the ring's perimeter for an area), metres. */
  readonly lengthM: number;
  /** Height of the first point minus the last: positive when the line runs downhill (always 0 for an area). */
  readonly dropM: number;
  readonly pts: readonly number[];
}

/** A lift. Lines run from the bottom station to the top (a zip line, which runs downhill, keeps its OSM direction). */
export interface PackageLift {
  readonly osmId: number;
  readonly part?: number;
  readonly type: LiftType;
  readonly name?: string;
  /** Persons per hour, from `aerialway:capacity`. */
  readonly capacity?: number;
  /** Seats or cabin size, from `aerialway:occupancy`. */
  readonly occupancy?: number;
  /** Minutes for one ride, from `aerialway:duration`. */
  readonly durationMin?: number;
  readonly flipped?: true;
  readonly lengthM: number;
  /** Height of the last point minus the first: positive when the lift climbs. */
  readonly riseM: number;
  readonly pts: readonly number[];
}

/** One outer ring of a `landuse=winter_sports` area (a multipolygon with several outer rings gives several, with `part`). */
export interface PackageArea {
  readonly osmId: number;
  readonly part?: number;
  readonly name?: string;
  /** The ring, first point not repeated, clipped to the loaded window. */
  readonly pts: readonly number[];
}

export interface PackagePoint {
  readonly lat: number;
  readonly lon: number;
  readonly x: number;
  readonly z: number;
  /** Ground height from the terrain tiles, metres. */
  readonly y: number;
}

export interface MountainPackage {
  readonly schema: typeof PACKAGE_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  /** `curated` for the list in mountainData.ts, `imported` for any other coordinate. */
  readonly origin: 'curated' | 'imported';
  /** ISO date the package was built. */
  readonly generated: string;
  /** The local coordinate frame: layoutFor(lon, lat) with the terrain centre. */
  readonly frame: {
    readonly lat: number;
    readonly lon: number;
    readonly zoom: number;
    readonly samples: number;
    /** Metres between terrain samples (also the pixel size at this latitude). */
    readonly spacingM: number;
    /** The loaded near window, in local metres: edge vertex to edge vertex. */
    readonly bounds: { readonly minX: number; readonly maxX: number; readonly minZ: number; readonly maxZ: number };
  };
  readonly summit: PackagePoint & { readonly elevM: number };
  readonly start: PackagePoint & { readonly headingDeg: number; readonly verticalM: number };
  /** True when the OSM query found nothing of use here; the arrays below are then empty. */
  readonly pistes: readonly PackagePiste[];
  readonly lifts: readonly PackageLift[];
  readonly areas: readonly PackageArea[];
  readonly stats: {
    readonly pistes: number;
    readonly pisteKm: number;
    readonly lifts: number;
    readonly liftKm: number;
    readonly areas: number;
  };
  readonly sources: {
    readonly elevation: string;
    readonly summit: string;
    /** Absent when OpenStreetMap was not queried (a package built with --no-osm). */
    readonly osm?: {
      readonly query: string;
      readonly queried: string;
      /** When OpenStreetMap's own database was last updated, as the Overpass server reports it. */
      readonly dataTimestamp: string;
      readonly licence: 'ODbL 1.0';
      readonly licenceUrl: typeof OSM_LICENCE_URL;
    };
  };
  /** Credit lines a screen showing this package's data must display (the first is the OpenStreetMap one). */
  readonly attribution: readonly string[];
  readonly licence: string;
}

/** The terrain layout a package's frame stands for. */
export function packageLayout(pkg: Pick<MountainPackage, 'frame'>): TerrainLayout {
  return layoutFor(pkg.frame.lon, pkg.frame.lat);
}

/** The frame block for a terrain window centred on `center`. */
export function frameFor(center: { lat: number; lon: number }): MountainPackage['frame'] {
  const layout = layoutFor(center.lon, center.lat);
  const half = Math.round(((NEAR_SAMPLES - 1) / 2) * layout.nearSpacing * 10) / 10;
  return {
    lat: center.lat,
    lon: center.lon,
    zoom: NEAR_ZOOM,
    samples: NEAR_SAMPLES,
    spacingM: Math.round(layout.nearSpacing * 1000) / 1000,
    bounds: { minX: -half, maxX: half, minZ: -half, maxZ: half },
  };
}

/** Local metres of a longitude and latitude in a package's frame. */
export function packageToLocal(pkg: Pick<MountainPackage, 'frame'>, lon: number, lat: number): { x: number; z: number } {
  return lonLatToWorld(packageLayout(pkg), lon, lat);
}

/** Longitude and latitude of every point of a flat x, z, y array, in a package's frame. */
export function ptsToLonLat(pkg: Pick<MountainPackage, 'frame'>, pts: readonly number[]): Array<{ lon: number; lat: number; y: number }> {
  const layout = packageLayout(pkg);
  const out: Array<{ lon: number; lat: number; y: number }> = [];
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const ll = worldToLonLat(layout, pts[i] ?? 0, pts[i + 1] ?? 0);
    out.push({ lon: ll.lon, lat: ll.lat, y: pts[i + 2] ?? 0 });
  }
  return out;
}

/** Path length of a flat x, z, y array (horizontal distance), metres. */
export function pathLength(pts: readonly number[], closed = false): number {
  let len = 0;
  const n = Math.floor(pts.length / 3);
  for (let i = 1; i < n; i++) len += Math.hypot((pts[i * 3] ?? 0) - (pts[i * 3 - 3] ?? 0), (pts[i * 3 + 1] ?? 0) - (pts[i * 3 - 2] ?? 0));
  if (closed && n > 2) len += Math.hypot((pts[0] ?? 0) - (pts[n * 3 - 3] ?? 0), (pts[1] ?? 0) - (pts[n * 3 - 2] ?? 0));
  return len;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkPts(label: string, pts: unknown, minPoints: number, problems: string[]): void {
  if (!Array.isArray(pts)) {
    problems.push(`${label}: pts is not an array`);
    return;
  }
  if (pts.length % 3 !== 0) problems.push(`${label}: pts length ${pts.length} is not a multiple of 3`);
  if (pts.length < minPoints * 3) problems.push(`${label}: fewer than ${minPoints} points`);
  for (const v of pts) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      problems.push(`${label}: pts holds a value that is not a finite number`);
      return;
    }
  }
}

/** Structural check of a parsed package. Returns every problem found (empty when the package is sound). */
export function validateMountainPackage(value: unknown): string[] {
  const problems: string[] = [];
  if (!isObject(value)) return ['the package is not an object'];
  if (value['schema'] !== PACKAGE_SCHEMA_VERSION) problems.push(`schema is ${String(value['schema'])}, this build reads ${PACKAGE_SCHEMA_VERSION}`);
  if (typeof value['id'] !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value['id'])) problems.push('id is missing or not a slug');
  if (typeof value['name'] !== 'string' || value['name'] === '') problems.push('name is missing');
  if (value['origin'] !== 'curated' && value['origin'] !== 'imported') problems.push('origin is not curated or imported');
  const frame = value['frame'];
  if (!isObject(frame) || typeof frame['lat'] !== 'number' || typeof frame['lon'] !== 'number' || !isObject(frame['bounds'])) problems.push('frame is incomplete');
  for (const key of ['summit', 'start'] as const) {
    const p = value[key];
    if (!isObject(p) || ['lat', 'lon', 'x', 'z', 'y'].some((k) => typeof p[k] !== 'number' || !Number.isFinite(p[k]))) problems.push(`${key} is incomplete`);
  }
  for (const [key, min] of [['pistes', 2], ['lifts', 2], ['areas', 3]] as const) {
    const list = value[key];
    if (!Array.isArray(list)) {
      problems.push(`${key} is not an array`);
      continue;
    }
    list.forEach((f: unknown, i) => {
      if (!isObject(f) || typeof f['osmId'] !== 'number') {
        problems.push(`${key}[${i}] has no osmId`);
        return;
      }
      const isArea = key === 'areas' || f['area'] === true;
      checkPts(`${key}[${i}] (osm ${String(f['osmId'])})`, f['pts'], isArea ? 3 : min, problems);
      if (key === 'pistes' && f['difficulty'] !== undefined && !PISTE_DIFFICULTIES.includes(f['difficulty'] as PisteDifficulty)) problems.push(`${key}[${i}]: unknown difficulty`);
      if (key === 'lifts' && !LIFT_TYPES.includes(f['type'] as LiftType)) problems.push(`${key}[${i}]: unknown lift type`);
    });
  }
  const attribution = value['attribution'];
  const sources = value['sources'];
  const hasOsm = isObject(sources) && isObject(sources['osm']);
  if (!Array.isArray(attribution) || attribution.some((a) => typeof a !== 'string')) problems.push('attribution is not a list of strings');
  else if (hasOsm && !attribution.includes(OSM_ATTRIBUTION)) problems.push(`attribution lacks "${OSM_ATTRIBUTION}"`);
  if (!isObject(sources) || typeof sources['elevation'] !== 'string') problems.push('sources.elevation is missing');
  return problems;
}

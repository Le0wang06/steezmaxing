// The mountain list the globe shows and searches: the game's presets plus a
// static file built offline from Wikidata (tools/mountain-importer/build-mountains.ts).

import { MOUNTAINS } from '../geospatial/mountains.ts';
import { searchKey } from '../core/text.ts';

export type MountainKind = 'preset' | 'ski' | 'peak' | 'volcano' | 'town';

export interface Mountain {
  readonly id: string;
  readonly name: string;
  /** ISO 3166-1 alpha-2, or '' when unknown. */
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
  /** Metres, or null when unknown. For ski areas: the highest ground near the resort. */
  readonly elevation: number | null;
  /** Metres of vertical within 3 km (ski areas), or null. */
  readonly vertical: number | null;
  readonly kind: MountainKind;
  /** Higher draws first and wins label space. */
  readonly priority: number;
  /** Lower-case, accent-free name for search. */
  readonly key: string;
  /** Free text under the name for presets. */
  readonly region?: string;
  /** Extra search keys (the ski town a featured mountain belongs to). */
  readonly aliases?: readonly string[];
}

/** One row of public/globe/mountains.json. */
export type MountainRow = [name: string, country: string, lat: number, lon: number, elevation: number | null, vertical: number | null, kind: 's' | 'p' | 'v' | 't', sitelinks: number];

export interface MountainFile {
  readonly version: 1;
  readonly generated: string;
  readonly source: string;
  readonly license: string;
  readonly fields: readonly string[];
  readonly rows: readonly MountainRow[];
}

export { searchKey };

/** The curated mountains, shown as featured markers above everything else. */
export function presetMountains(): Mountain[] {
  return MOUNTAINS.map((m) => ({
    id: `preset:${m.id}`,
    name: m.name,
    country: m.country,
    lat: m.summit.lat,
    lon: m.summit.lon,
    elevation: m.summit.elevM,
    vertical: null,
    kind: 'preset' as const,
    priority: 10_000 + m.summit.elevM / 1000,
    // The ski town and range names count too, so "zermatt" finds the Matterhorn and Breithorn.
    key: searchKey(m.name),
    region: m.region,
    aliases: m.aliases.map(searchKey),
  }));
}

function isRow(r: unknown): r is MountainRow {
  if (!Array.isArray(r) || r.length !== 8) return false;
  const [name, cc, lat, lon, elev, vert, kind, links] = r as unknown[];
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    typeof cc === 'string' &&
    typeof lat === 'number' &&
    Math.abs(lat) <= 90 &&
    typeof lon === 'number' &&
    Math.abs(lon) <= 180 &&
    (elev === null || typeof elev === 'number') &&
    (vert === null || typeof vert === 'number') &&
    (kind === 's' || kind === 'p' || kind === 'v' || kind === 't') &&
    typeof links === 'number'
  );
}

const KIND: Record<MountainRow[6], MountainKind> = { s: 'ski', p: 'peak', v: 'volcano', t: 'town' };

/** Validates the JSON shape and turns rows into mountains. Rows that fail validation are dropped. */
export function parseMountainFile(json: unknown): Mountain[] {
  if (typeof json !== 'object' || json === null) throw new Error('Mountain list is not an object');
  const file = json as Partial<MountainFile>;
  if (file.version !== 1 || !Array.isArray(file.rows)) throw new Error('Mountain list has an unknown format');
  const out: Mountain[] = [];
  file.rows.forEach((row, i) => {
    if (!isRow(row)) return;
    const [name, country, lat, lon, elevation, vertical, kind, links] = row;
    // Ski areas get a small boost (this is a game about riding them); low peaks
    // famous for other reasons (monuments, scripture) give way to real mountains.
    const heightWeight = kind === 's' || kind === 't' || elevation === null ? 1 : Math.max(0.45, Math.min(1.25, elevation / 3000));
    const priority = links * heightWeight + (kind === 's' ? 8 : kind === 't' ? 4 : 0);
    out.push({ id: `m${i}`, name, country, lat, lon, elevation, vertical, kind: KIND[kind], priority, key: searchKey(name) });
  });
  return out;
}

/** Rough ground distance in km, fine for the few-km comparisons below. */
function nearKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (a.lat - b.lat) * 111.2;
  const dLon = (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

/**
 * Presets plus the file's mountains, minus file entries that duplicate a
 * preset: any peak within 1.5 km, or anything within 3 km whose name
 * contains the preset's (or the other way round).
 */
export function mergeMountains(presets: readonly Mountain[], list: readonly Mountain[]): Mountain[] {
  const dup = (m: Mountain): boolean =>
    presets.some((p) => {
      const d = nearKm(p, m);
      if (d < 1.5 && m.kind !== 'ski') return true;
      return d < 3 && (p.key.includes(m.key) || m.key.includes(p.key));
    });
  return [...presets, ...list.filter((m) => !dup(m))].sort((a, b) => b.priority - a.priority);
}

const regionNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

export function countryName(code: string): string {
  if (!code) return '';
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

export function kindLabel(kind: MountainKind): string {
  switch (kind) {
    case 'preset':
      return 'Featured';
    case 'ski':
      return 'Ski area';
    case 'peak':
      return 'Peak';
    case 'volcano':
      return 'Volcano';
    case 'town':
      return 'Ski town';
  }
}

export function formatMetres(m: number): string {
  return `${Math.round(m).toLocaleString('en-US')} m`;
}

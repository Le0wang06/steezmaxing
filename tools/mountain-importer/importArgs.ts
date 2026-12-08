// Command-line parsing for import-mountain.ts, kept apart so it can be unit-tested.

import { validateLonLat } from '../../src/geospatial/terrainSpec.ts';
import { searchKey } from '../../src/core/text.ts';

export interface ImportArgs {
  readonly lat: number;
  readonly lon: number;
  readonly name: string;
  readonly id: string;
  readonly out: string | undefined;
  readonly refresh: boolean;
  readonly noOsm: boolean;
  readonly endpoint: string | undefined;
  readonly radiusM: number;
}

export const USAGE = 'usage: npm run import:mountain -- <lat> <lon> [--name "Place name"] [--out <dir>] [--radius <m>] [--no-osm] [--refresh] [--endpoint <url>]';

/** "Mont Blanc" gives mont-blanc; accents fold ("Yōtei" gives yotei). Empty when nothing usable is left. */
export function slugify(text: string): string {
  return searchKey(text).replace(/\s+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '');
}

/** The id for a point with no name: import-46p0000-7p7000 (p for the point, m for a minus sign). */
export function coordinateId(lat: number, lon: number): string {
  const part = (v: number): string => `${v < 0 ? 'm' : ''}${Math.abs(v).toFixed(4).replace('.', 'p')}`;
  return `import-${part(lat)}-${part(lon)}`;
}

const VALUE_FLAGS = new Set(['--name', '--out', '--radius', '--endpoint']);

/** Parses `<lat> <lon> [--name ...]`. Throws an Error whose message is meant for the person at the terminal. */
export function parseImportArgs(argv: readonly string[]): ImportArgs {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (VALUE_FLAGS.has(a)) {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value. ${USAGE}`);
      values.set(a, v);
      i++;
    } else if (a === '--refresh' || a === '--no-osm') flags.add(a);
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}. ${USAGE}`);
    else positional.push(a);
  }
  if (positional.length !== 2) throw new Error(`Give a latitude and a longitude. ${USAGE}`);
  const lat = Number(positional[0]);
  const lon = Number(positional[1]);
  const problem = validateLonLat(lon, lat);
  if (problem) throw new Error(`${problem} (got lat "${positional[0]}", lon "${positional[1]}")`);
  const radiusM = values.has('--radius') ? Number(values.get('--radius')) : 2500;
  if (!Number.isFinite(radiusM) || radiusM < 200 || radiusM > 4000) throw new Error('--radius must be between 200 and 4000 metres.');
  const given = (values.get('--name') ?? '').trim();
  return {
    lat,
    lon,
    name: given || `Imported ${lat.toFixed(4)}, ${lon.toFixed(4)}`,
    id: slugify(given) || coordinateId(lat, lon),
    out: values.get('--out'),
    refresh: flags.has('--refresh'),
    noOsm: flags.has('--no-osm'),
    endpoint: values.get('--endpoint'),
    radiusM,
  };
}

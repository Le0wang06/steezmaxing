// npm run build:packages [-- id id ...] [--refresh] [--endpoint <url>] [--no-osm]
//
// Writes public/mountains/<id>.json for each curated mountain (or the ones named), plus
// public/mountains/index.json, and adds each mountain's `osm` summary to src/geospatial/mountainData.ts.
//
// For a mountain it loads the terrain window the game loads (centred on `center`, cached tiles),
// asks OpenStreetMap through the Overpass API for downhill pistes, lifts and winter sports areas
// inside that window (overpass.ts: one request at a time, paused, cached under .cache/osm/), and
// converts every point to local metres with the terrain's own transform (osmPackage.ts).
//
// OpenStreetMap data is ODbL 1.0: © OpenStreetMap contributors.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MOUNTAIN_DATA } from '../../src/geospatial/mountainData.ts';
import { OSM_ATTRIBUTION, PACKAGE_SCHEMA_VERSION, validateMountainPackage, type MountainPackage } from '../../src/geospatial/mountainPackage.ts';
import type { MountainData } from '../../src/geospatial/mountainTypes.ts';
import { writeMountainData } from './mountainDataFile.ts';
import { loadTerrainNode } from './nodeTiles.ts';
import { buildMountainPackage, windowBbox } from './osmPackage.ts';
import { fetchOsm } from './overpass.ts';

export const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'mountains');

const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const endpointAt = args.indexOf('--endpoint');
const endpoint = endpointAt >= 0 ? args[endpointAt + 1] : undefined;
const ids = new Set(args.filter((a, i) => !a.startsWith('--') && (endpointAt < 0 || i !== endpointAt + 1)));
const list = MOUNTAIN_DATA.filter((m) => ids.size === 0 || ids.has(m.id));
const generated = new Date().toISOString().slice(0, 10);

interface IndexEntry {
  readonly id: string;
  readonly name: string;
  readonly pistes: number;
  readonly lifts: number;
  readonly areas: number;
  readonly bytes: number;
  readonly gzipBytes: number;
}

await mkdir(PACKAGE_DIR, { recursive: true });
const failed: string[] = [];
const summaries = new Map<string, MountainData['osm']>();
for (const m of list) {
  process.stdout.write(`${m.id.padEnd(18)} `);
  const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
  const b = terrain.near;
  const box = windowBbox(terrain.layout, { minX: b.originX, maxX: b.originX + b.extent, minZ: b.originZ, maxZ: b.originZ + b.extent });
  let osm;
  try {
    osm = flag('no-osm') ? null : await fetchOsm(box, { refresh: flag('refresh'), ...(endpoint ? { endpoint } : {}) });
  } catch (err) {
    // One unreachable server must not cost the other mountains: say so, go on, and re-run later (answers already fetched are cached).
    console.log(`FAILED ${String(err)}`);
    failed.push(m.id);
    continue;
  }
  const pkg: MountainPackage = buildMountainPackage({
    id: m.id,
    name: m.name,
    origin: 'curated',
    generated,
    summit: m.summit,
    summitSource: m.source,
    start: m.start,
    center: m.center,
    terrain,
    osm,
  });
  const problems = validateMountainPackage(pkg);
  if (problems.length) throw new Error(`${m.id}: ${problems.join('; ')}`);
  const json = JSON.stringify(pkg);
  await writeFile(join(PACKAGE_DIR, `${m.id}.json`), json);
  summaries.set(m.id, { pistes: pkg.stats.pistes, pisteKm: pkg.stats.pisteKm, lifts: pkg.stats.lifts, liftKm: pkg.stats.liftKm });
  console.log(`${osm?.cached ? 'cache' : 'fetch'}  pistes ${String(pkg.stats.pistes).padStart(3)} (${pkg.stats.pisteKm} km)  lifts ${String(pkg.stats.lifts).padStart(2)} (${pkg.stats.liftKm} km)  areas ${pkg.stats.areas}  ${(json.length / 1024).toFixed(1)} kB`);
}

// The index covers every package on disk, so a run for a few ids keeps the rest.
const entries: IndexEntry[] = [];
for (const file of (await readdir(PACKAGE_DIR)).filter((f) => f.endsWith('.json') && f !== 'index.json').sort()) {
  const raw = await readFile(join(PACKAGE_DIR, file));
  const p = JSON.parse(raw.toString('utf8')) as MountainPackage;
  entries.push({ id: p.id, name: p.name, pistes: p.stats.pistes, lifts: p.stats.lifts, areas: p.stats.areas, bytes: raw.length, gzipBytes: gzipSync(raw).length });
}
await writeFile(join(PACKAGE_DIR, 'index.json'), JSON.stringify({ schema: PACKAGE_SCHEMA_VERSION, generated, attribution: [OSM_ATTRIBUTION], mountains: entries }));
const total = entries.reduce((s, e) => s + e.bytes, 0);
const totalGzip = entries.reduce((s, e) => s + e.gzipBytes, 0);
console.log(`\nWrote ${list.length} packages and index.json (${entries.length} listed) in ${PACKAGE_DIR}; total ${(total / 1024).toFixed(0)} kB, gzip ${(totalGzip / 1024).toFixed(0)} kB`);

// Add the osm summaries (and only those) to mountainData.ts.
if (!flag('no-osm')) {
  await writeMountainData(MOUNTAIN_DATA.map((m) => (summaries.has(m.id) ? { ...m, osm: summaries.get(m.id)! } : m)));
  console.log('Updated the osm summaries in src/geospatial/mountainData.ts');
}
if (failed.length) {
  console.error(`\n${failed.length} mountains got no answer from OpenStreetMap and have no new package: ${failed.join(', ')}. Run the command again; answers already fetched are cached.`);
  process.exitCode = 1;
}

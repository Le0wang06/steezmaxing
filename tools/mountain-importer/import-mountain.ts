// npm run import:mountain -- <lat> <lon> [--name "Place name"] [--out <dir>] [--radius <m>] [--no-osm] [--refresh] [--endpoint <url>]
//
// Builds a mountain data package (see src/geospatial/mountainPackage.ts) for any point on Earth:
//   1. the summit: the highest tile ground within --radius (default 2500 m) of the point;
//   2. the start: the same search the curated mountains use (startPipeline.ts), then the terrain window
//      moved to the middle of the race line, so the package's frame is the window the game would load;
//   3. OpenStreetMap downhill pistes, lifts and winter sports areas in that window, if any (overpass.ts);
//   4. attribution and sources.
// The package is written to <out>/<id>.json (default .cache/imports/, git-ignored). Look at it with
// `npm run plot:packages -- --file <package> --out <dir>`.
//
// A point with no ridable start (flat ground, open water, under 600 m of vertical) gives no package and exit code 1.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateMountainPackage } from '../../src/geospatial/mountainPackage.ts';
import { parseImportArgs, type ImportArgs } from './importArgs.ts';
import { buildMountainPackage, windowBbox } from './osmPackage.ts';
import { fetchOsm } from './overpass.ts';
import { settleStart } from './startPipeline.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let args: ImportArgs;
try {
  args = parseImportArgs(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}

console.log(`Importing ${args.name} (${args.lat}, ${args.lon}) as "${args.id}"`);
const settled = await settleStart({ lon: args.lon, lat: args.lat, summitRadiusM: args.radiusM });
if (!settled.ok) {
  console.error(`No package: ${settled.reason}. Try a point on a slope, or a larger --radius.`);
  process.exit(1);
}
console.log(`  summit ${settled.summit.elevM} m at ${settled.summit.lat}, ${settled.summit.lon}`);
console.log(
  `  start ${settled.start.lat}, ${settled.start.lon}: ${settled.start.verticalM} m of vertical, ${settled.start.slopeDeg} deg, heading ${settled.start.headingDeg}${settled.strong ? '' : ' (relaxed start: no strong one here)'}`,
);

const near = settled.terrain.near;
const box = windowBbox(settled.terrain.layout, { minX: near.originX, maxX: near.originX + near.extent, minZ: near.originZ, maxZ: near.originZ + near.extent });
const osm = args.noOsm ? null : await fetchOsm(box, { refresh: args.refresh, ...(args.endpoint ? { endpoint: args.endpoint } : {}) });
const pkg = buildMountainPackage({
  id: args.id,
  name: args.name,
  origin: 'imported',
  generated: new Date().toISOString().slice(0, 10),
  summit: settled.summit,
  summitSource: `highest AWS Terrain Tiles ground within ${args.radiusM} m of ${args.lat}, ${args.lon}`,
  start: settled.start,
  center: settled.center,
  terrain: settled.terrain,
  osm,
});
const problems = validateMountainPackage(pkg);
if (problems.length) {
  console.error(`The package failed its own check: ${problems.join('; ')}`);
  process.exit(1);
}
const dir = args.out ? resolve(args.out) : join(ROOT, '.cache', 'imports');
await mkdir(dir, { recursive: true });
const file = join(dir, `${pkg.id}.json`);
const json = JSON.stringify(pkg);
await writeFile(file, json);
console.log(`  pistes ${pkg.stats.pistes} (${pkg.stats.pisteKm} km), lifts ${pkg.stats.lifts} (${pkg.stats.liftKm} km), areas ${pkg.stats.areas}${osm ? '' : ' (OpenStreetMap not queried)'}`);
console.log(`Wrote ${file} (${(json.length / 1024).toFixed(1)} kB)`);
if (osm) console.log('OpenStreetMap data: show "© OpenStreetMap contributors" wherever this package is drawn.');

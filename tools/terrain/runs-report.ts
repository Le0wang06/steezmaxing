// node tools/terrain/runs-report.ts [id ...]
// For every curated mountain (or the ones named): which trails the game lays from the start, on the game's own
// ground. Mapped runs (public/trails/<id>.json) or generated lines, how many, how long, how far the entry is from
// the start, the time to lay them, the jumps and the worst stray from the mapped line and surface bump.

import { existsSync, readFileSync } from 'node:fs';
import { MOUNTAINS, startForMountain } from '../../src/geospatial/mountains.ts';
import { layoutFor } from '../../src/geospatial/terrainSpec.ts';
import { trailPlansFor } from '../../src/environment/trailPlans.ts';
import { layTrailNetwork } from '../../src/environment/trailNetwork.ts';
import { surfaceRoughness } from '../../src/environment/trails.ts';
import { runsInLayout, type PisteFile } from '../../src/terrain/pisteData.ts';
import { loadGameTerrain } from './tiles.ts';

const ids = new Set(process.argv.slice(2));
console.log('mountain            source     trails  groomed km  natural km  lead m  lay ms  tables  missing  bump max m  names');
let real = 0;
for (const m of MOUNTAINS) {
  if (ids.size > 0 && !ids.has(m.id)) continue;
  const url = new URL(`../../public/trails/${m.id}.json`, import.meta.url);
  const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
  const layout = layoutFor(m.center.lon, m.center.lat);
  const runs = existsSync(url) ? runsInLayout(JSON.parse(readFileSync(url, 'utf8')) as PisteFile, layout) : null;
  const start = startForMountain(terrain, m);
  const { plans, source } = trailPlansFor(m.id, terrain.near, start.x, start.z, runs);
  const net = layTrailNetwork(terrain.near, layout.near.x0, layout.near.y0, { originPx: layout.centerPx, originPy: layout.centerPy, spacing: terrain.near.spacing }, start.x, start.z, plans);
  if (source === 'osm') real++;
  const km = (f: (t: (typeof net.trails)[number]) => boolean): string => (net.trails.filter(f).reduce((s, t) => s + t.lengthM, 0) / 1000).toFixed(1);
  const bump = Math.max(0, ...net.trails.filter((t) => t.groomed).map((t) => surfaceRoughness(t)));
  const lead = net.trails[0]?.leadInM ?? 0;
  const names = net.trails.filter((t) => t.osm.length > 0).slice(0, 4).map((t) => t.name || '(unnamed)').join(', ');
  console.log(`${m.id.padEnd(20)}${source.padEnd(11)}${String(net.trails.length).padStart(6)}${km((t) => t.groomed).padStart(12)}${km((t) => !t.groomed).padStart(12)}${lead.toFixed(0).padStart(8)}${net.ms.toFixed(0).padStart(8)}${String(net.park.jumps.length).padStart(8)}  ${(net.park.missing.join('/') || '-').padEnd(9)}${bump.toFixed(2).padStart(10)}  ${names}`);
}
console.log(`\n${real} mountains ride their mapped runs`);

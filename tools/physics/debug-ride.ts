// npm run debug:ride -- <mountain id> [board|ski]
// Rides one curated mountain with the autopilot and prints every gate: the offset from the opening's
// centre, the speed, and whether it was passed. For tuning the autopilot.

import { findMountain, startForMountain } from '../../src/geospatial/mountains.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { layCourse, ride } from '../mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../mountain-importer/nodeTiles.ts';

const id = process.argv[2] ?? '';
const m = findMountain(id);
if (!m) {
  console.error(`Unknown mountain "${id}".`);
  process.exit(2);
}
const discipline = process.argv[3] === 'ski' ? 'ski' : 'snowboard';
const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
const start = startForMountain(terrain, m);
const forest = placeTrees(terrain.near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
const { course, index } = layCourse(start.fallLine.points, forest);
if (!course) throw new Error('no course');
const r = ride(discipline, terrain.near, start, index, course);
console.log(`${m.name} on ${discipline}: ${r.finished ? 'finished' : 'DNF'} in ${r.time.toFixed(1)} s, ${r.gatesPassed}/${r.gateCount} gates, ${r.crashes} crashes ${JSON.stringify(r.crashReasons)}, top ${r.topKmh.toFixed(0)} km/h`);
for (const g of r.gates) {
  const gate = course.gates[g.index];
  const lateral = Number.isNaN(g.lateral) ? '  skip' : g.lateral.toFixed(1).padStart(6);
  console.log(`  gate ${String(g.index + 1).padStart(2)} ${g.passed ? 'ok  ' : 'MISS'} lateral ${lateral} m  speed ${g.speedKmh.toFixed(0).padStart(3)} km/h  t=${g.time.toFixed(1)}  offset ${gate?.offset.toFixed(0)}`);
}
for (const c of r.crashAt) {
  let best = Infinity;
  for (const p of course.line) best = Math.min(best, Math.hypot(p.x - c.x, p.z - c.z));
  const gate = course.gates.findIndex((g) => g.s > (course.line.reduce((a, p) => (Math.hypot(p.x - c.x, p.z - c.z) < Math.hypot(a.x - c.x, a.z - c.z) ? p : a)).s));
  console.log(`  crash t=${c.time.toFixed(1)} ${best.toFixed(0)} m from the course line, before gate ${gate + 1}`);
}

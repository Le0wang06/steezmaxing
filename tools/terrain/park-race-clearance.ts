// node tools/terrain/park-race-clearance.ts [mountain-id ...] [--verbose]   (default: every curated mountain)
// How close the park comes to the race course. For each mountain it lays the trails and the park the way the
// game does (the mapped runs from public/trails/<id>.json when it has them), builds the race course on the
// start's fall line, and measures every park table and box: the shortest distance from its footprint to the
// course's centre line, and that minus the cleared corridor's half width (the clearance: negative means the
// feature stands in the corridor, so a racer meets it head on). A feature needs RACE_CLEAR_M of clearance.
// Prints one row per mountain (worst clearance, features short of it, the tallest of those) and, with --verbose,
// every feature.

import { existsSync, readFileSync } from 'node:fs';
import { MOUNTAINS, startForMountain } from '../../src/geospatial/mountains.ts';
import { COURSE, buildCourse } from '../../src/gameplay/course.ts';
import { PARK, lineGap } from '../../src/environment/park.ts';
import { trailPlansFor } from '../../src/environment/trailPlans.ts';
import { layTrailNetwork } from '../../src/environment/trailNetwork.ts';
import { layoutFor } from '../../src/geospatial/terrainSpec.ts';
import { runsInLayout, validatePisteFile, type PisteFile, type PisteRun } from '../../src/terrain/pisteData.ts';
import { loadGameTerrain } from './tiles.ts';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const wanted = new Set(args.filter((a) => !a.startsWith('--')));
const list = MOUNTAINS.filter((m) => wanted.size === 0 || wanted.has(m.id));

console.log(`corridor half width ${COURSE.clearHalfWidthM} m, wanted clearance ${PARK.raceClearM} m past it`);
console.log('mountain              course   tables boxes  missing        worst clearance m   short  tallest short m');
let short = 0;
let noCourse = 0;
for (const m of list) {
  const terrain = await loadGameTerrain(m.center.lon, m.center.lat);
  const near = terrain.near;
  const start = startForMountain(terrain, m);
  const layout = layoutFor(m.center.lon, m.center.lat);
  const fileUrl = new URL(`../../public/trails/${m.id}.json`, import.meta.url);
  let runs: PisteRun[] | null = null;
  if (existsSync(fileUrl)) {
    const file = JSON.parse(readFileSync(fileUrl, 'utf8')) as PisteFile;
    const problems = validatePisteFile(file);
    if (problems.length) throw new Error(`${m.id}: ${problems.join('; ')}`);
    runs = runsInLayout(file, layout);
  }
  // The course is built before the network presses its shape into the heights, as the game's start is.
  const course = buildCourse(start.fallLine.points);
  const { plans } = trailPlansFor(m.id, near, start.x, start.z, runs);
  const net = layTrailNetwork(near, layout.near.x0, layout.near.y0, { originPx: layout.centerPx, originPy: layout.centerPy, spacing: near.spacing }, start.x, start.z, plans, false, course?.line ?? []);
  const features = [...net.park.jumps.map((j) => ({ name: `${j.size} table`, run: j.run, f: j.feature })), ...net.park.boxes.map((f) => ({ name: 'box', run: net.trails.find((t) => t.park)?.name ?? '', f }))];
  if (!course) {
    noCourse++;
    console.log(`${m.id.padEnd(22)}none     ${String(net.park.jumps.length).padStart(5)} ${String(net.park.boxes.length).padStart(5)}  [${net.park.missing.join(', ')}]`);
    continue;
  }
  const rows = features.map((r) => {
    const gap = lineGap(r.f, course.line);
    return { ...r, gap, clearance: gap - COURSE.clearHalfWidthM, centre: lineGap({ ...r.f, len: 0, halfWidth: 0 }, course.line) };
  });
  const bad = rows.filter((r) => r.clearance < PARK.raceClearM);
  short += bad.length;
  const worst = rows.length ? Math.min(...rows.map((r) => r.clearance)) : Number.NaN;
  const tallest = bad.length ? Math.max(...bad.map((r) => r.f.height)) : 0;
  console.log(
    `${m.id.padEnd(22)}${`${course.gates.length}g`.padEnd(9)}${String(net.park.jumps.length).padStart(5)} ${String(net.park.boxes.length).padStart(5)}  ${`[${net.park.missing.join(', ')}]`.padEnd(14)}${(Number.isNaN(worst) ? '-' : worst.toFixed(1)).padStart(18)}${String(bad.length).padStart(8)}${(bad.length ? tallest.toFixed(1) : '-').padStart(17)}`,
  );
  if (verbose) {
    for (const r of rows) {
      console.log(`    ${r.name.padEnd(13)}${r.run.slice(0, 24).padEnd(26)}height ${r.f.height.toFixed(1).padStart(4)} m  centre-to-line ${r.centre.toFixed(0).padStart(5)} m  edge-to-line ${r.gap.toFixed(1).padStart(6)} m  clearance ${r.clearance.toFixed(1).padStart(6)} m${r.clearance < PARK.raceClearM ? '  SHORT' : ''}`);
    }
  }
}
console.log(`\n${list.length} mountains, ${noCourse} without a race course, ${short} park features short of ${PARK.raceClearM} m clearance`);
process.exit(short > 0 ? 1 : 0);

// npm run check:peaks
// Fetches each preset's tiles, decodes them, and compares the highest point
// within 300 m of the preset coordinate against the known summit height.
// Also reports the start spot the game would pick and its fall-line vertical.
// Exits 1 if any preset is more than 100 m off.

import { PEAKS } from '../../src/geospatial/peaks.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';
import { loadTerrainNode } from './nodeTiles.ts';

const TOLERANCE_M = 100;
const SEARCH_RADIUS_M = 300;

let failures = 0;
console.log(`steezmaxing peak check: highest decoded point within ${SEARCH_RADIUS_M} m vs known summit (tolerance ${TOLERANCE_M} m)\n`);
for (const peak of PEAKS) {
  const terrain = await loadTerrainNode(peak.lon, peak.lat);
  const { near, layout } = terrain;
  const summit = findSummit(near, layout.spotX, layout.spotZ, SEARCH_RADIUS_M);
  const diff = summit.height - peak.summitM;
  const offset = Math.hypot(summit.x - layout.spotX, summit.z - layout.spotZ);
  const ok = Math.abs(diff) <= TOLERANCE_M;
  if (!ok) failures++;
  const t0 = performance.now();
  const start = findStart(near, summit);
  const ms = performance.now() - t0;
  const { min, max } = near.minMax();
  console.log(
    [
      `${ok ? 'PASS' : 'FAIL'}  ${peak.name} (${peak.lat}, ${peak.lon})`,
      `      known ${peak.summitM} m, decoded ${summit.height.toFixed(0)} m, diff ${diff >= 0 ? '+' : ''}${diff.toFixed(0)} m, summit ${offset.toFixed(0)} m from coordinate`,
      `      terrain ${(near.extent / 1000).toFixed(1)} km square at ${near.spacing.toFixed(1)} m spacing, ${min.toFixed(0)}..${max.toFixed(0)} m`,
      `      start ${start.y.toFixed(0)} m (${(summit.height - start.y).toFixed(0)} m below summit), slope ${start.slopeDeg.toFixed(1)} deg, fall line ${start.fallLine.drop.toFixed(0)} m vertical over ${(start.fallLine.length / 1000).toFixed(2)} km (found in ${ms.toFixed(0)} ms)`,
    ].join('\n'),
  );
}
console.log(`\n${PEAKS.length - failures}/${PEAKS.length} presets within ${TOLERANCE_M} m`);
process.exit(failures === 0 ? 0 : 1);

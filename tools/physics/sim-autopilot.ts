// npm run sim:autopilot -- [peakId] [seconds]
// Runs the autopilot on a preset with the real terrain and forest, exactly as
// the game does (same fixed step, same start spot), and prints what happens.

import { findPeak, PEAKS } from '../../src/geospatial/peaks.ts';
import { Autopilot } from '../../src/physics/autopilot.ts';
import { speedOf } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { placeTrees, TreeIndex } from '../../src/environment/forest.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { loadTerrainNode } from '../mountain-importer/nodeTiles.ts';

const id = process.argv[2] ?? 'whistler';
const seconds = Number(process.argv[3] ?? 22);
const peak = findPeak(id);
if (!peak) {
  console.error(`Unknown peak "${id}". Known: ${PEAKS.map((p) => p.id).join(', ')}`);
  process.exit(2);
}
const terrain = await loadTerrainNode(peak.lon, peak.lat);
const summit = findSummit(terrain.near, terrain.layout.spotX, terrain.layout.spotZ, 300);
const start = findStart(terrain.near, summit);
const forest = placeTrees(terrain.near, peak.lat, seedFromLonLat(peak.lon, peak.lat));
const sim = new GameSim(terrain.near, start, new TreeIndex(forest));
const pilot = new Autopilot();
console.log(`${peak.name}: start ${start.y.toFixed(0)} m, slope ${start.slopeDeg.toFixed(1)} deg, ${forest.count} trees`);
let lastPhase = '';
const steps = Math.round(seconds / SIM_DT);
for (let k = 0; k < steps; k++) {
  const input = pilot.read(sim.rider, sim.ground);
  const events = sim.step(input);
  const r = sim.rider;
  if (pilot.currentPhase !== lastPhase) {
    lastPhase = pilot.currentPhase;
    console.log(`${r.time.toFixed(2)}s phase ${lastPhase}  speed ${(speedOf(r) * 3.6).toFixed(0)} km/h  drop ${sim.drop.toFixed(0)} m  slope ${terrain.near.slopeDegAt(r.pos.x, r.pos.z).toFixed(0)} deg`);
  }
  for (const e of events) {
    if (e.type === 'boundary') continue;
    console.log(`${r.time.toFixed(2)}s ${JSON.stringify(e)}`);
  }
  if (k % 240 === 0) {
    console.log(`  t=${r.time.toFixed(1)} mode=${r.mode} speed=${(speedOf(r) * 3.6).toFixed(0)} km/h drop=${sim.drop.toFixed(0)} m score=${sim.scorer.score}`);
  }
}
console.log(`end: drop ${sim.drop.toFixed(0)} m, score ${sim.scorer.score}, landed trick ${pilot.landedTrick}`);

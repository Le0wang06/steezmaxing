// node tools/physics/ride-trace.ts <mountain id> [board|ski] <from s> <to s> [every s] [--realism <0..1>]
//
// Rides the autopilot race on one curated mountain (as check:mountains does) and prints the rider
// every `every` seconds between two times: speed, distance off the ride path, heading error to the
// path, the input (steer, tuck, brake), edge, skid and the gate being aimed at. For tuning the autopilot.

import { findMountain, startForMountain } from '../../src/geospatial/mountains.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { placeKickers } from '../../src/environment/kickers.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { Autopilot, ridePath } from '../../src/physics/autopilot.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { speedOf } from '../../src/physics/physics.ts';
import { layCourse } from '../mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../mountain-importer/nodeTiles.ts';

const args = process.argv.slice(2);
const realismAt = args.indexOf('--realism');
const realism = realismAt >= 0 ? Number(args.splice(realismAt, 2)[1]) : null;
const [id = '', gear = 'board', fromArg = '0', toArg = '30', everyArg = '0.25'] = args;
const m = findMountain(id);
if (!m) {
  console.error(`Unknown mountain "${id}".`);
  process.exit(2);
}
const from = Number(fromArg);
const to = Number(toArg);
const every = Math.max(SIM_DT, Number(everyArg));
const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
const start = startForMountain(terrain, m);
const forest = placeTrees(terrain.near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
const { course, index } = layCourse(start.fallLine.points, forest);
if (!course) throw new Error('no course');
const kickers = placeKickers(course, terrain.near, { blocked: (x, z, r) => index.hits(x, z, r) });
const sim = new GameSim(terrain.near, start, index);
sim.setKickers(kickers);
sim.discipline = gear === 'ski' ? 'ski' : 'snowboard';
if (realism !== null) sim.realism = realism;
sim.restart();
const pilot = new Autopilot();
pilot.tuning = sim.tuning;
pilot.setCourse(course, kickers);
const run = new RaceRun('race', course);
const path = ridePath(course);
let next = from;
const DEG = 180 / Math.PI;
while (sim.rider.time < to && !run.finished) {
  const r = sim.rider;
  const px = r.pos.x;
  const pz = r.pos.z;
  const input = pilot.read(r, sim.ground);
  const events = sim.step(input);
  for (const g of run.step(SIM_DT, px, pz, r.pos.x, r.pos.z)) if (g.type === 'gate') console.log(`  t=${r.time.toFixed(2)} gate ${g.index + 1} ${g.passed ? 'passed' : 'MISSED'} ${g.lateral.toFixed(1)} m`);
  for (const e of events) if (r.time >= from && e.type !== 'boundary') console.log(`  t=${r.time.toFixed(2)} ${e.type}`);
  if (r.time >= next) {
    next += every;
    let best = Infinity;
    let side = 0;
    for (let k = 0; k + 1 < path.length; k++) {
      const a = path[k]!;
      const b = path[k + 1]!;
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const len2 = ex * ex + ez * ez || 1;
      const t = Math.max(0, Math.min(1, ((r.pos.x - a.x) * ex + (r.pos.z - a.z) * ez) / len2));
      const d = Math.hypot(a.x + ex * t - r.pos.x, a.z + ez * t - r.pos.z);
      if (d < best) {
        best = d;
        side = Math.sign(ex * (r.pos.z - a.z) - ez * (r.pos.x - a.x));
      }
    }
    const travel = Math.atan2(r.vel.z, r.vel.x);
    console.log(
      `t=${r.time.toFixed(2)} ${(speedOf(r) * 3.6).toFixed(0).padStart(3)} km/h off ${(best * side).toFixed(1).padStart(6)} m gate ${pilot.targetGate + 1} steer ${input.steer.toFixed(2).padStart(5)}${input.tuck ? ' T' : '  '}${input.brake ? ' B' : '  '} edge ${(r.edge * DEG).toFixed(0).padStart(4)} skid ${r.skid.toFixed(2)} yaw-travel ${((Math.atan2(Math.sin(r.heading - travel), Math.cos(r.heading - travel)) * DEG) | 0).toString().padStart(4)} ${r.mode}${r.mode === "air" ? ` flip ${((r.flip * DEG) | 0)} tight ${r.tight.toFixed(2)} pitch ${(input.pitch ?? 0).toFixed(2)} grab ${input.grab ? 1 : 0}` : ""}`,
    );
  }
}

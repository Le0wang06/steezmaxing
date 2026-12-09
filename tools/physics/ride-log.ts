// node tools/physics/ride-log.ts <mountain id,id|all> [board|ski|both] [--realism <0..1>] [--quiet]
//
// Rides the autopilot race on curated mountains (cached tiles, the same course, kickers and
// trees as check:mountains) and logs every air and every crash: where it took off (a kicker or
// the terrain), the speed, the air time, the impact, and the slope it landed on. For tuning the
// autopilot and the take-off and landing rules. --quiet prints only crashes and missed gates.

import { MOUNTAINS, startForMountain } from '../../src/geospatial/mountains.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { kickerFrame, placeKickers } from '../../src/environment/kickers.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { Autopilot } from '../../src/physics/autopilot.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { speedOf } from '../../src/physics/physics.ts';
import { layCourse } from '../mountain-importer/mountainRide.ts';
import { loadTerrainNode } from '../mountain-importer/nodeTiles.ts';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const which = args[0] ?? 'all';
const gear = args[1] ?? 'both';
const quiet = args.includes('--quiet');
const realism = flag('--realism');
const disciplines: Discipline[] = gear === 'board' ? ['snowboard'] : gear === 'ski' ? ['ski'] : ['snowboard', 'ski'];
const ids = which === 'all' ? null : new Set(which.split(','));
const KMH = 3.6;
const DEG = 180 / Math.PI;

for (const m of MOUNTAINS) {
  if (ids && !ids.has(m.id)) continue;
  const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
  const start = startForMountain(terrain, m);
  const forest = placeTrees(terrain.near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
  const { course, index } = layCourse(start.fallLine.points, forest);
  if (!course) continue;
  const kickers = placeKickers(course, terrain.near, { blocked: (x, z, r) => index.hits(x, z, r) });
  for (const d of disciplines) {
    const sim = new GameSim(terrain.near, start, index);
    if (realism !== undefined) sim.realism = Number(realism);
    sim.setKickers(kickers);
    sim.discipline = d;
    sim.restart();
    const pilot = new Autopilot();
    pilot.tuning = sim.tuning;
    pilot.setCourse(course, kickers);
    const run = new RaceRun('race', course);
    const lines: string[] = [];
    let takeoff = { t: 0, kmh: 0, kicker: -1, u: 0, pumped: 0 };
    let crashes = 0;
    let airs = 0;
    let kickerAirs = 0;
    let tricks = 0;
    let top = 0;
    let still = 0;
    for (let k = 0; k < 420 * 120 && !run.finished; k++) {
      const r = sim.rider;
      const px = r.pos.x;
      const pz = r.pos.z;
      const events = sim.step(pilot.read(r, sim.ground));
      for (const c of sim.callouts) if (c.points > 0) tricks++;
      for (const e of events) {
        if (e.type === 'takeoff') {
          const kk = kickers.takeoffAt(r.pos.x, r.pos.z);
          takeoff = { t: r.time, kmh: e.speed * KMH, kicker: kk ? kk.index : -1, u: kk ? kickerFrame(kk, r.pos.x, r.pos.z).u - kk.rampLen : 0, pumped: e.pumped ?? 0 };
        } else if (e.type === 'land' || e.type === 'crash') {
          if (e.airTime <= 0 && e.type === 'crash') {
            crashes++;
            lines.push(`  t=${r.time.toFixed(1)} CRASH ${e.reason} on the snow at ${(speedOf(r) * KMH).toFixed(0)} km/h`);
            continue;
          }
          airs++;
          if (takeoff.kicker >= 0 && e.airTime >= 0.35) kickerAirs++;
          const n = r.normal;
          const slope = Math.acos(Math.min(1, n.y)) * DEG;
          const where = takeoff.kicker >= 0 ? `kicker ${takeoff.kicker} (${takeoff.u.toFixed(1)} m from lip)` : 'terrain';
          const what = e.type === 'crash' ? `CRASH ${e.reason}` : `${e.clean ? 'clean' : 'sketchy'}${e.hard ? ' hard' : ''}`;
          const impact = e.type === 'land' ? e.impact : r.landImpact;
          if (e.type === 'crash') crashes++;
          if (!quiet || e.type === 'crash')
            lines.push(
              `  t=${takeoff.t.toFixed(1)} ${where} at ${takeoff.kmh.toFixed(0)} km/h (pumped ${takeoff.pumped.toFixed(2)} m/s): ${e.airTime.toFixed(2)} s air, impact ${impact.toFixed(1)} m/s on ${slope.toFixed(0)} deg, ${what}${e.type === 'land' && e.spinDeg ? ` ${e.spinDeg}` : ''}${e.flipDeg ? ` flip ${e.flipDeg}` : ''}`,
            );
        }
      }
      for (const g of run.step(SIM_DT, px, pz, r.pos.x, r.pos.z)) {
        if (g.type === 'gate' && !g.passed) lines.push(`  t=${r.time.toFixed(1)} MISSED gate ${g.index + 1} at ${(speedOf(r) * KMH).toFixed(0)} km/h, ${g.lateral.toFixed(1)} m out`);
      }
      top = Math.max(top, speedOf(r));
      still = speedOf(r) < 0.6 && r.mode !== 'crashed' ? still + SIM_DT : 0;
      if (still > 25) break;
    }
    console.log(
      `${m.id} ${d}: ${run.finished ? `${run.time.toFixed(1)} s` : 'DNF'}, ${run.gatesPassed}/${course.gates.length} gates, ${crashes} crashes, ${kickerAirs}/${kickers.count} kicker airs, ${tricks} tricks, ${airs} airs, top ${(top * KMH).toFixed(0)} km/h`,
    );
    for (const l of lines) console.log(l);
  }
}

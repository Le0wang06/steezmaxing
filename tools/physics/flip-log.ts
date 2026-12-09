// node tools/physics/flip-log.ts [board|ski|both] [--realism r] [--deg d] [--trace]
//
// The autopilot's race on a synthetic hillside with kickers (the scene tests/unit/kickers.test.ts rides): every
// kicker air with the trick it chose, the air time, and what the land or crash event said. --trace prints the
// flip state every 0.05 s through each kicker air.

import type { Discipline } from '../../src/core/discipline.ts';
import { buildCourse } from '../../src/gameplay/course.ts';
import { placeKickers } from '../../src/environment/kickers.ts';
import { startAt } from '../../src/geospatial/startSearch.ts';
import { Autopilot } from '../../src/physics/autopilot.ts';
import { GameSim } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';

const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const which = args[0] && !args[0].startsWith('--') ? args[0] : 'both';
const realism = arg('--realism');
const deg = Number(arg('--deg') ?? 22);
const trace = args.includes('--trace');

/** The hillside tests/unit/kickers.test.ts lays its course on. */
export function hillside(slopeDeg: number, swell = 40): Heightmap {
  const size = 641;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i - c) * spacing;
      const z = (j - c) * spacing;
      h[j * size + i] = 2800 - x * Math.tan((slopeDeg * Math.PI) / 180) + swell * Math.sin(x / 520) * Math.cos(z / 700) + 2 * Math.sin(x / 90);
    }
  }
  return new Heightmap(size, spacing, h);
}

const r1 = (v: number): string => v.toFixed(1);
const r2 = (v: number): string => v.toFixed(2);

function ride(discipline: Discipline): void {
  const hm = hillside(deg, 30);
  const start = startAt(hm, -3600, 0);
  const course = buildCourse(start.fallLine.points);
  if (!course) throw new Error('no course');
  const set = placeKickers(course, hm);
  const sim = new GameSim(hm, start, null);
  if (realism !== undefined) sim.realism = Number(realism);
  sim.discipline = discipline;
  sim.setKickers(set);
  sim.restart();
  const pilot = new Autopilot();
  pilot.tuning = sim.tuning;
  pilot.setCourse(course, set);
  let kicker = false;
  let lastTrace = -1;
  console.log(`\n${discipline} at realism ${sim.realism}, ${set.count} kickers`);
  for (let n = 0; n < 120 * 400; n++) {
    const r = sim.rider;
    const input = pilot.read(r, sim.ground);
    const events = sim.step(input);
    if (trace && kicker && r.mode === 'air' && r.time - lastTrace >= 0.05) {
      lastTrace = r.time;
      console.log(
        `  t ${r2(r.airTime)} flip ${r1((r.flip * 180) / Math.PI)} rate ${r2(r.flipRate)} tight ${r2(r.tight)} spin ${r1((r.spin * 180) / Math.PI)} pitch ${r2(input.pitch ?? 0)} grab ${input.grab ? 1 : 0} steer ${r2(input.steer)}`,
      );
    }
    for (const e of events) {
      if (e.type === 'takeoff') {
        const k = set.takeoffAt(r.pos.x, r.pos.z);
        kicker = k !== null;
        if (kicker) console.log(`kicker ${k?.index} take-off at ${r1(e.speed * 3.6)} km/h, flipRate ${r2(r.flipRate)} spinRate ${r2(r.spinRate)}`);
      }
      if ((e.type === 'land' || e.type === 'crash') && kicker) {
        kicker = false;
        console.log(`  ${JSON.stringify(e)}`);
      }
      if (e.type === 'crash' && !kicker) console.log(`  crash off a kicker air: ${JSON.stringify(e)} at t ${r1(r.time)}`);
    }
    if (pilot.targetGate >= course.gates.length && r.mode === 'ground' && Math.hypot(r.pos.x - course.finish.x, r.pos.z - course.finish.z) < 5) break;
  }
}

for (const d of which === 'both' ? (['snowboard', 'ski'] as const) : which === 'ski' ? (['ski'] as const) : (['snowboard'] as const)) ride(d);

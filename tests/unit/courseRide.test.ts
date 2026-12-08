import { describe, expect, it } from 'vitest';
import { Autopilot } from '../../src/physics/autopilot.ts';
import { buildCourse } from '../../src/gameplay/course.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { startAt } from '../../src/geospatial/startSearch.ts';

/** A long hillside falling towards +x at `deg` degrees, with a gentle sideways swell so the fall line is not a straight line. */
function hillside(deg: number, swell: number): Heightmap {
  const size = 481;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i - c) * spacing;
      const z = (j - c) * spacing;
      h[j * size + i] = 2600 - x * Math.tan((deg * Math.PI) / 180) + swell * Math.sin(x / 520) * Math.cos(z / 700);
    }
  }
  return new Heightmap(size, spacing, h);
}

function race(hm: Heightmap, discipline: 'snowboard' | 'ski', seconds: number) {
  const start = startAt(hm, -2500, 0);
  const course = buildCourse(start.fallLine.points);
  if (!course) throw new Error('no course');
  const sim = new GameSim(hm, start, null);
  sim.discipline = discipline;
  sim.restart();
  const pilot = new Autopilot();
  pilot.setCourse(course);
  const run = new RaceRun('race', course);
  for (let k = 0; k < Math.round(seconds / SIM_DT) && !run.finished; k++) {
    const r = sim.rider;
    const px = r.pos.x;
    const pz = r.pos.z;
    sim.step(pilot.read(r, sim.ground));
    run.step(SIM_DT, px, pz, r.pos.x, r.pos.z);
  }
  return { run, course, sim };
}

describe('autopilot following a race course', () => {
  it('rides a straight hillside gate to gate and crosses the finish with every gate passed', () => {
    const { run, course } = race(hillside(22, 0), 'snowboard', 240);
    expect(course.gates.length).toBeGreaterThanOrEqual(4);
    expect(run.finished).toBe(true);
    expect(run.gatesPassed).toBe(course.gates.length);
    expect(run.penaltyTime).toBe(0);
  });

  it('follows a fall line that wanders sideways, on skis as well as the board', () => {
    for (const discipline of ['snowboard', 'ski'] as const) {
      const { run, course } = race(hillside(24, 90), discipline, 300);
      expect(run.finished, `${discipline} finished`).toBe(true);
      expect(run.gatesPassed, `${discipline} gates`).toBeGreaterThanOrEqual(Math.ceil(course.gates.length * 0.9));
    }
  });

  it('is deterministic: the same course gives the same race time', () => {
    const a = race(hillside(22, 60), 'snowboard', 240).run;
    const b = race(hillside(22, 60), 'snowboard', 240).run;
    expect(b.time).toBe(a.time);
    expect(b.gates).toEqual(a.gates);
  });

  it('still rides the free-ride demo when it has no course', () => {
    const hm = hillside(26, 0);
    const start = startAt(hm, -2500, 0);
    const sim = new GameSim(hm, start, null);
    const pilot = new Autopilot();
    for (let k = 0; k < Math.round(20 / SIM_DT); k++) sim.step(pilot.read(sim.rider, sim.ground));
    expect(pilot.landedTrick).toBe(true);
    expect(sim.drop).toBeGreaterThan(80);
  });

  it('forgets its target gate on reset, so a restart aims at the first gate again', () => {
    const { course } = race(hillside(22, 0), 'snowboard', 30);
    const pilot = new Autopilot();
    pilot.setCourse(course);
    const hm = hillside(22, 0);
    const sim = new GameSim(hm, startAt(hm, -2500, 0), null);
    for (let k = 0; k < Math.round(25 / SIM_DT); k++) sim.step(pilot.read(sim.rider, sim.ground));
    expect(pilot.targetGate).toBeGreaterThan(0);
    pilot.reset();
    expect(pilot.targetGate).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { LIFT_LOOKS, POLE_COLOURS, RESORT, layoutResort, packageLines, poleColour, resample, type LiftLine, type PisteLine } from '../../src/environment/resortPlacement.ts';

/** A slope rising towards -x at 25 degrees, with a sharp 30 m rise (a knoll) at x = -600. */
const ground = {
  heightAt: (x: number, z: number): number => 2000 - x * Math.tan((25 * Math.PI) / 180) + 30 * Math.exp(-(((x + 600) / 40) ** 2)) + 0 * z,
};
const keepAll = (): boolean => true;

/** Least cable clearance over the ground along every cable segment, metres. */
function leastClearance(cables: Float32Array): number {
  let least = Infinity;
  for (let k = 0; k + 5 < cables.length; k += 6) {
    for (let t = 0; t <= 1; t += 0.25) {
      const x = (cables[k] ?? 0) + ((cables[k + 3] ?? 0) - (cables[k] ?? 0)) * t;
      const y = (cables[k + 1] ?? 0) + ((cables[k + 4] ?? 0) - (cables[k + 1] ?? 0)) * t;
      const z = (cables[k + 2] ?? 0) + ((cables[k + 5] ?? 0) - (cables[k + 2] ?? 0)) * t;
      least = Math.min(least, y - ground.heightAt(x, z));
    }
  }
  return least;
}

describe('lift layout', () => {
  const chair: LiftLine = { type: 'chair_lift', xz: [0, 0, -1200, 0] };

  it('puts stations at both ends and towers at most a span apart', () => {
    const r = layoutResort(ground, [chair], [], 'CH', keepAll);
    expect(r.stations).toHaveLength(2);
    expect(r.towers.length).toBeGreaterThanOrEqual(Math.ceil(1200 / LIFT_LOOKS.chair_lift.spanM) - 1);
    const xs = [0, ...r.towers.map((t) => t.x).sort((a, b) => b - a), -1200];
    for (let k = 1; k < xs.length; k++) expect(Math.abs((xs[k] ?? 0) - (xs[k - 1] ?? 0))).toBeLessThanOrEqual(LIFT_LOOKS.chair_lift.spanM + 1e-6);
    for (const t of r.towers) {
      expect(t.y).toBeCloseTo(ground.heightAt(t.x, t.z), 6);
      // Towers face along the line (here -x).
      expect(Math.abs(Math.cos(t.yaw))).toBeCloseTo(1, 6);
    }
  });

  it('adds towers so the sagging cable clears the knoll', () => {
    const r = layoutResort(ground, [chair], [], 'CH', keepAll);
    expect(leastClearance(r.cables)).toBeGreaterThan(LIFT_LOOKS.chair_lift.clearM - 1.5);
    // Two cables (up and down), RESORT.cablePieces segments per span.
    const spans = r.towers.length + 1;
    expect(r.cables.length / 6).toBe(spans * 2 * RESORT.cablePieces);
  });

  it('hangs chairs along both cables, none inside a station', () => {
    const r = layoutResort(ground, [chair], [], 'CH', keepAll);
    expect(r.carriers.length).toBeGreaterThan((2 * 1200) / LIFT_LOOKS.chair_lift.carrierEveryM - 10);
    for (const c of r.carriers) {
      expect(c.kind).toBe(1);
      expect(c.x).toBeLessThan(-LIFT_LOOKS.chair_lift.station[0] + 1);
      expect(c.x).toBeGreaterThan(-1200 + LIFT_LOOKS.chair_lift.station[0] - 1);
    }
  });

  it('gives a cable car one cabin per cable, and a magic carpet only its stations', () => {
    const r = layoutResort(ground, [{ type: 'cable_car', xz: [0, 0, -2000, 0] }, { type: 'magic_carpet', xz: [500, 500, 420, 500] }], [], 'CH', keepAll);
    expect(r.carriers.filter((c) => c.kind === 3)).toHaveLength(2);
    expect(r.stations).toHaveLength(4);
  });

  it('keeps towers out of what `keep` rejects, and is deterministic', () => {
    const noBand = (x: number): boolean => x > -400 || x < -800;
    const r = layoutResort(ground, [chair], [], 'CH', noBand);
    expect(r.towers.some((t) => !noBand(t.x))).toBe(false);
    const a = layoutResort(ground, [chair], [], 'CH', keepAll);
    const b = layoutResort(ground, [chair], [], 'CH', keepAll);
    expect(Array.from(b.cables)).toEqual(Array.from(a.cables));
  });
});

describe('piste marking', () => {
  // A dog-leg piste: 400 m down +x, then a sharp turn to +z.
  const piste: PisteLine = { difficulty: 'intermediate', xz: [-800, 0, -400, 0, -400, 400] };

  it('stands poles on both edges every poleEveryM, coloured by the local convention', () => {
    const r = layoutResort(ground, [], [piste], 'CH', keepAll);
    expect(r.poles.length).toBeGreaterThanOrEqual(2 * Math.floor(800 / RESORT.poleEveryM));
    for (const p of r.poles) {
      expect(POLE_COLOURS[p.colour]).toBe('red');
      expect(p.y).toBeCloseTo(ground.heightAt(p.x, p.z), 6);
    }
    const na = layoutResort(ground, [], [piste], 'US', keepAll);
    expect(na.poles.every((p) => POLE_COLOURS[p.colour] === 'blue')).toBe(true);
  });

  it('nets the outside of the sharp bend, and leaves area pistes alone', () => {
    const r = layoutResort(ground, [], [piste], 'CH', keepAll);
    expect(r.nets.length).toBeGreaterThan(0);
    // The bend turns right (towards +z), so its outside is towards -z and +x from the corner.
    for (const n of r.nets) expect(Math.hypot(n.x + 400, n.z)).toBeLessThan(60);
    expect(layoutResort(ground, [], [{ ...piste, area: true }], 'CH', keepAll).poles).toHaveLength(0);
  });

  it('maps difficulties to colours', () => {
    expect(poleColour('easy', 'FR')).toBe('blue');
    expect(poleColour('easy', 'CA')).toBe('green');
    expect(poleColour('expert', 'JP')).toBe('black');
    expect(poleColour(undefined, 'CH')).toBe('orange');
  });
});

describe('package lines', () => {
  it('turns package triples into world pairs through the given transform', () => {
    const lines = packageLines(
      [{ osmId: 1, type: 'gondola', lengthM: 10, riseM: 1, pts: [1, 2, 100, 3, 4, 110] }],
      [{ osmId: 2, difficulty: 'easy', lengthM: 10, dropM: 1, pts: [5, 6, 50, 7, 8, 40] }],
      (x, z) => ({ x: x + 1000, z: z - 1000 }),
    );
    expect(lines.lifts[0]?.xz).toEqual([1001, -998, 1003, -996]);
    expect(lines.pistes[0]?.xz).toEqual([1005, -994, 1007, -992]);
    expect(lines.pistes[0]?.difficulty).toBe('easy');
  });

  it('resamples a polyline evenly', () => {
    const r = resample([0, 0, 100, 0, 100, 50], 20);
    expect(r.map((p) => [p.x, p.z])).toEqual([
      [0, 0],
      [20, 0],
      [40, 0],
      [60, 0],
      [80, 0],
      [100, 0],
      [100, 20],
      [100, 40],
    ]);
  });
});

describe('corridor prefilter', () => {
  it('is true wherever a corridor clears a point, and false far from every corridor', async () => {
    const { corridorCells, keepTree } = await import('../../src/environment/corridor.ts');
    const course = { points: Array.from({ length: 120 }, (_, k) => ({ x: -500 + k * 8, z: 40 * Math.sin(k / 20) })), halfWidth: 20 };
    const near = corridorCells([course]);
    for (let x = -700; x < 700; x += 5) for (let z = -200; z < 200; z += 5) if (!keepTree([course], x, z)) expect(near(x, z)).toBe(true);
    expect(near(0, 1000)).toBe(false);
    expect(corridorCells([])(0, 0)).toBe(false);
  });
});

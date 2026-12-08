import { describe, expect, it } from 'vitest';
import {
  PHYS,
  boardOffsetDeg,
  carveRadius,
  countSpinDeg,
  createRider,
  grabFor,
  gripLimit,
  speedOf,
  stepRider,
  type Ground,
  type RiderEvent,
  type RiderInput,
  type RiderState,
} from '../../src/physics/physics.ts';
import { TrickScorer, grabPoints, spinPoints } from '../../src/gameplay/tricks.ts';

const DT = 1 / 120;
const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };

/** An endless plane falling towards +x at `deg` degrees. */
function plane(deg: number): Ground {
  const t = Math.tan((deg * Math.PI) / 180);
  const len = Math.hypot(t, 1);
  return {
    heightAt: (x) => 5000 - x * t,
    normalAt: (_x, _z, out) => {
      out.x = t / len;
      out.y = 1 / len;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

function run(s: RiderState, ground: Ground, seconds: number, input: RiderInput | ((t: number) => RiderInput), events: RiderEvent[] = []): RiderEvent[] {
  const steps = Math.round(seconds / DT);
  for (let k = 0; k < steps; k++) stepRider(s, typeof input === 'function' ? input(k * DT) : input, ground, DT, events);
  return events;
}

describe('rider physics', () => {
  it('does not accelerate on flat ground', () => {
    const ground = plane(0);
    const still = createRider(0, ground.heightAt(0, 0), 0, 0);
    run(still, ground, 5, NONE);
    expect(speedOf(still)).toBe(0);
    expect(still.pos.x).toBe(0);

    const moving = createRider(0, ground.heightAt(0, 0), 0, 0);
    moving.vel.x = 10;
    let last = 10;
    for (let k = 0; k < 600; k++) {
      stepRider(moving, NONE, ground, DT, []);
      const v = speedOf(moving);
      expect(v).toBeLessThanOrEqual(last + 1e-9);
      last = v;
    }
    expect(last).toBeLessThan(10);
    expect(last).toBeGreaterThan(4);
  });

  it('accelerates downhill on a slope, and faster on a steeper one', () => {
    const gentle = plane(15);
    const steep = plane(30);
    const a = createRider(0, gentle.heightAt(0, 0), 0, 0);
    const b = createRider(0, steep.heightAt(0, 0), 0, 0);
    run(a, gentle, 2, NONE);
    run(b, steep, 2, NONE);
    expect(a.vel.x).toBeGreaterThan(3);
    expect(b.vel.x).toBeGreaterThan(a.vel.x);
    // Moves downhill (towards +x) and stays on the surface.
    expect(b.pos.x).toBeGreaterThan(5);
    expect(b.pos.y).toBeCloseTo(steep.heightAt(b.pos.x, b.pos.z), 6);
    expect(b.mode).toBe('ground');
    // Close to frictionless free acceleration g*sin(30) = 4.9 m/s^2 at low speed.
    expect(b.vel.x / Math.cos(Math.PI / 6)).toBeLessThan(2 * PHYS.gravity * 0.5);
  });

  it('holds a top speed around 100 km/h on a very steep slope in a tuck', () => {
    const ground = plane(50);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    let peak = 0;
    run(s, ground, 40, (t) => {
      peak = Math.max(peak, speedOf(s));
      return { ...NONE, tuck: t >= 0 };
    });
    const kmh = speedOf(s) * 3.6;
    expect(kmh).toBeGreaterThan(95);
    expect(kmh).toBeLessThan(103);
    expect(peak * 3.6).toBeLessThan(103);
  });

  it('a hard turn at speed skids: the board turns, the travel line follows within the skid angle, speed bleeds', () => {
    // 15 m/s at full edge asks for more grip than the snow gives (v^2 / R > gripLimit),
    // so this is a skidded turn: the board leads the travel line by up to maxSkidSlip.
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 15;
    run(s, ground, 0.8, { ...NONE, steer: 1 });
    expect(s.heading).toBeGreaterThan(0.8);
    const travel = Math.atan2(s.vel.z, s.vel.x);
    expect(Math.abs(travel - s.heading)).toBeLessThan(PHYS.maxSkidSlip + 0.02);
    expect(s.skid).toBeGreaterThan(0.5);
    expect(speedOf(s)).toBeGreaterThan(11);
    expect(speedOf(s)).toBeLessThan(15);
  });

  it('edge angle is a state that ramps with input and relaxes when released', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    run(s, ground, 0.1, { ...NONE, steer: 1 });
    expect(s.edge).toBeCloseTo(PHYS.edgeRate * 0.1, 2);
    run(s, ground, 1, { ...NONE, steer: 1 });
    expect(s.edge).toBeCloseTo(PHYS.maxEdge, 6);
    run(s, ground, 0.1, NONE);
    expect(s.edge).toBeCloseTo(PHYS.maxEdge - PHYS.edgeRelease * 0.1, 2);
    // Riding switch, the same steer puts the board on the other edge.
    const sw = createRider(0, ground.heightAt(0, 0), 0, 0);
    sw.vel.x = -8;
    run(sw, ground, 0.3, { ...NONE, steer: 1 });
    expect(sw.stance).toBe(-1);
    expect(sw.edge).toBeLessThan(-0.5);
  });

  it('a clean carve follows the sidecut: R = sidecut radius x cos(edge)', () => {
    expect(carveRadius(0)).toBe(Number.POSITIVE_INFINITY);
    expect(carveRadius(0.6)).toBeCloseTo(PHYS.sidecutRadius * Math.cos(0.6), 9);
    for (const edgeDeg of [15, 30, 45, 60]) {
      const edge = (edgeDeg * Math.PI) / 180;
      const ground = plane(0);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      // Fast enough that low-speed pivoting has faded out, slow enough to stay under the grip limit.
      s.vel.x = 9.2;
      run(s, ground, 1.2, { ...NONE, steer: edge / PHYS.maxEdge });
      expect(s.edge).toBeCloseTo(edge, 6);
      // Radius of the travel path from speed and the turn rate of the velocity.
      const h0 = Math.atan2(s.vel.z, s.vel.x);
      const v0 = Math.hypot(s.vel.x, s.vel.z);
      run(s, ground, 0.1, { ...NONE, steer: edge / PHYS.maxEdge });
      const h1 = Math.atan2(s.vel.z, s.vel.x);
      const v1 = Math.hypot(s.vel.x, s.vel.z);
      const omega = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0)) / 0.1;
      const radius = (0.5 * (v0 + v1)) / omega;
      expect(radius / carveRadius(edge)).toBeGreaterThan(0.98);
      expect(radius / carveRadius(edge)).toBeLessThan(1.02);
      expect(s.skid).toBeLessThan(0.05);
    }
  });

  it('starts to skid once the carve needs more grip than the limit, not before', () => {
    const edge = (40 * Math.PI) / 180;
    const R = carveRadius(edge);
    const limitSpeed = Math.sqrt(gripLimit(edge, 1) * R);
    const ride = (speed: number): RiderState => {
      const ground = plane(0);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = speed;
      s.edge = edge; // already on edge, so the test isolates the grip limit
      run(s, ground, 0.25, { ...NONE, steer: edge / PHYS.maxEdge });
      return s;
    };
    const under = ride(limitSpeed * 0.85);
    const over = ride(limitSpeed * 1.25);
    expect(under.skid).toBeLessThan(0.05);
    expect(Math.abs(under.carveG * PHYS.gravity)).toBeLessThan(gripLimit(edge, 1) * 1.001);
    expect(over.skid).toBeGreaterThan(0.3);
    // Pinned at the grip limit: the edge cannot push harder.
    expect(Math.abs(over.carveG * PHYS.gravity)).toBeGreaterThan(gripLimit(edge, 1) * 0.9);
    expect(Math.abs(over.carveG * PHYS.gravity)).toBeLessThan(gripLimit(edge, 1) * 1.001);
  });

  it('brakes harder than gliding', () => {
    const ground = plane(10);
    const glide = createRider(0, ground.heightAt(0, 0), 0, 0);
    const brake = createRider(0, ground.heightAt(0, 0), 0, 0);
    glide.vel.x = brake.vel.x = 15;
    run(glide, ground, 2, NONE);
    run(brake, ground, 2, { ...NONE, brake: true });
    expect(speedOf(brake)).toBeLessThan(speedOf(glide) - 5);
  });

  it('ollies: charge with jump held, pop on release, land again', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    const events = run(s, ground, 0.6, { ...NONE, jump: true });
    expect(s.charge).toBe(1);
    run(s, ground, 1 / 120, NONE, events);
    expect(s.mode).toBe('air');
    run(s, ground, 2, NONE, events);
    expect(s.mode).toBe('ground');
    const land = events.find((e) => e.type === 'land');
    expect(land).toMatchObject({ type: 'land', clean: true, spinDeg: 0 });
    // 6 m/s pop: about 1.2 s of air on flat ground.
    expect(land && land.type === 'land' ? land.airTime : 0).toBeGreaterThan(1);
  });

  it('winds up a spin while charging and keeps its momentum in the air', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    run(s, ground, 0.6, { ...NONE, jump: true, steer: 1 });
    expect(s.windup).toBeCloseTo(1, 6);
    run(s, ground, 1 / 120, NONE);
    expect(s.mode).toBe('air');
    expect(s.spinRate).toBeCloseTo(PHYS.spinRate * PHYS.windupShare, 1);
    // No steer: the spin coasts and decays rather than stopping dead.
    const before = s.spinRate;
    run(s, ground, 0.2, NONE);
    expect(s.spinRate).toBeLessThan(before);
    expect(s.spinRate).toBeGreaterThan(before * 0.5);
  });

  it('grabs: the key names the grab, holding it locks the spin, the landing reports it', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    const events = run(s, ground, 0.6, { ...NONE, jump: true });
    run(s, ground, 1 / 120, NONE, events);
    run(s, ground, 0.4, { ...NONE, grab: true, tuck: true }, events);
    expect(s.grab).toBe('method');
    run(s, ground, 2, NONE, events);
    const land = events.find((e) => e.type === 'land');
    expect(land).toMatchObject({ type: 'land', clean: true, grab: 'method' });
    expect(land && land.type === 'land' ? land.grabTime : 0).toBeCloseTo(0.4, 1);

    // Holding a grab mid-spin keeps the spin rate steady.
    const spinner = createRider(0, ground.heightAt(0, 0), 0, 0);
    spinner.vel.x = 8;
    run(spinner, ground, 0.6, { ...NONE, jump: true });
    run(spinner, ground, 1 / 120, NONE);
    run(spinner, ground, 0.2, { ...NONE, steer: 1 });
    const rate = spinner.spinRate;
    run(spinner, ground, 0.3, { ...NONE, grab: true });
    expect(spinner.spinRate).toBe(rate);
    expect(grabFor({ ...NONE })).toBe('indy');
    expect(grabFor({ ...NONE, brake: true })).toBe('melon');
  });

  it('counts spins and lands a 360 clean, a 540 switch, and wipes out on a 270', () => {
    const outcome = (holdSeconds: number): RiderEvent[] => {
      const ground = plane(25);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = 10;
      const events = run(s, ground, 0.6, { ...NONE, jump: true });
      let t = 0;
      while (s.mode !== 'ground' || t < 0.1) {
        stepRider(s, { ...NONE, steer: t < holdSeconds ? 1 : 0 }, ground, DT, events);
        t += DT;
        if (t > 5) break;
      }
      return events;
    };
    // Find hold times that give each rotation, rather than hard-coding the spin rate curve.
    const results = new Map<number, RiderEvent>();
    for (let hold = 0.05; hold <= 1.3; hold += 0.01) {
      const last = outcome(hold).at(-1);
      if (!last) continue;
      const deg = last.type === 'land' || last.type === 'crash' ? last.spinDeg : -1;
      if (!results.has(deg) && last.type === 'land' && last.offsetDeg < 10) results.set(deg, last);
    }
    expect(results.get(360)).toMatchObject({ type: 'land', clean: true, switched: false });
    expect(results.get(540)).toMatchObject({ type: 'land', clean: true, switched: true });
    expect(results.get(180)).toMatchObject({ type: 'land', clean: true, switched: true });

    // A quarter-turn landing (about 90 degrees off) is a wipeout.
    let crashed = false;
    for (let hold = 0.05; hold <= 1.3 && !crashed; hold += 0.01) {
      if (outcome(hold).some((e) => e.type === 'crash' && e.reason === 'misaligned')) crashed = true;
    }
    expect(crashed).toBe(true);
  });

  it('rounds spins to the nearest 180 and measures board offset', () => {
    expect(countSpinDeg(0)).toBe(0);
    expect(countSpinDeg(Math.PI * 2 + 0.3)).toBe(360);
    expect(countSpinDeg(-Math.PI * 3)).toBe(540);
    expect(countSpinDeg(Math.PI * 0.4)).toBe(0);
    expect(boardOffsetDeg(0, 1, 0)).toBeCloseTo(0, 6);
    expect(boardOffsetDeg(Math.PI, 1, 0)).toBeCloseTo(0, 6);
    expect(boardOffsetDeg(Math.PI / 2, 1, 0)).toBeCloseTo(90, 6);
  });

  it('launches into real air off a sharp convex break', () => {
    // Flat run-in, then the ground drops away at 45 degrees.
    const ground: Ground = {
      heightAt: (x) => (x < 0 ? 1000 : 1000 - x),
      normalAt: (x, _z, out) => {
        // Smoothed over a couple of metres, like the heightmap normal.
        const k = Math.max(0, Math.min(1, (x + 1) / 2));
        const slope = k; // tan of local angle: 0 -> 1
        const len = Math.hypot(slope, 1);
        out.x = slope / len;
        out.y = 1 / len;
        out.z = 0;
        return out;
      },
      inBounds: () => true,
    };
    const s = createRider(-30, 1000, 0, 0);
    s.vel.x = 20;
    const events = run(s, ground, 3, NONE);
    const takeoff = events.find((e) => e.type === 'takeoff');
    expect(takeoff).toMatchObject({ type: 'takeoff', ollie: false });
    // 20 m/s off a 45 degree drop flies for about 4 s; after 3 s it is still airborne.
    expect(s.mode).toBe('air');
    expect(s.airTime).toBeGreaterThan(1);
    expect(s.pos.y).toBeGreaterThan(ground.heightAt(s.pos.x, s.pos.z));
  });

  it('stops at the edge of the mapped area', () => {
    const base = plane(20);
    const ground: Ground = { ...base, inBounds: (x) => x < 50 };
    const s = createRider(0, base.heightAt(0, 0), 0, 0);
    const events = run(s, ground, 10, NONE);
    expect(s.pos.x).toBeLessThan(51);
    expect(events.some((e) => e.type === 'boundary')).toBe(true);
  });
});

describe('scoring', () => {
  it('scores spins on a rising scale and doubles nothing for a wipeout', () => {
    expect([0, 180, 360, 540, 720].map(spinPoints)).toEqual([0, 100, 250, 450, 700]);
    const scorer = new TrickScorer();
    const call = scorer.handle({ type: 'land', clean: true, spinDeg: 360, airTime: 1, switched: false, offsetDeg: 3, grab: null, grabTime: 0, impact: 3 });
    expect(call?.text).toBe('360');
    expect(call?.detail).toMatch(/^clean/);
    expect(scorer.score).toBe(Math.round((250 + 60) * 1.5));
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1, spinDeg: 270 })?.text).toBe('wipeout');
    expect(scorer.handle({ type: 'land', clean: true, spinDeg: 0, airTime: 0.1, switched: false, offsetDeg: 0, grab: null, grabTime: 0, impact: 1 })).toBeNull();
    const grabbed = scorer.handle({ type: 'land', clean: true, spinDeg: 360, airTime: 1.2, switched: false, offsetDeg: 2, grab: 'indy', grabTime: 0.6, impact: 4 });
    expect(grabbed?.text).toBe('indy 360');
    expect(grabbed?.points).toBe(Math.round((250 + 72 + grabPoints(0.6)) * 1.5));
  });
});

import { describe, expect, it } from 'vitest';
import {
  BOARD_PHYS,
  DEFAULT_REALISM,
  DEFAULT_TUNING,
  PHYS,
  SURFACE_PHYS,
  airDensity,
  boardOffsetDeg,
  carveRadius,
  carveRadiusAt,
  countSpinDeg,
  createRider,
  grabFor,
  gripLimit,
  inertiaGain,
  snowFriction,
  speedOf,
  stepRider,
  tuningFor,
  type Ground,
  type RiderEvent,
  type RiderInput,
  type RiderState,
  type Tuning,
} from '../../src/physics/physics.ts';
import type { SurfaceType } from '../../src/core/interfaces.ts';
import { SCORING, TrickScorer, grabPoints, spinPoints } from '../../src/gameplay/tricks.ts';

const DT = 1 / 120;
const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };

const DEG = Math.PI / 180;

/** An endless plane falling towards +x at `deg` degrees, `h0` metres up at x = 0, all of one snow. */
function plane(deg: number, h0 = 5000, surface?: SurfaceType): Ground {
  const t = Math.tan(deg * DEG);
  const len = Math.hypot(t, 1);
  const ground: Ground = {
    heightAt: (x) => h0 - x * t,
    normalAt: (_x, _z, out) => {
      out.x = t / len;
      out.y = 1 / len;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
  if (surface) ground.getSurfaceType = () => surface;
  return ground;
}

function run(
  s: RiderState,
  ground: Ground,
  seconds: number,
  input: RiderInput | ((t: number) => RiderInput),
  events: RiderEvent[] = [],
  tuning: Tuning = DEFAULT_TUNING,
): RiderEvent[] {
  const steps = Math.round(seconds / DT);
  for (let k = 0; k < steps; k++) stepRider(s, typeof input === 'function' ? input(k * DT) : input, ground, DT, events, tuning);
  return events;
}

/** Throws the rider off a `deg` slope at `pop` m/s along its normal, as a kicker lip does. */
function launch(s: RiderState, deg: number, pop: number): void {
  s.vel.x += Math.sin(deg * DEG) * pop;
  s.vel.y += Math.cos(deg * DEG) * pop;
  s.pos.y += 0.01;
  s.mode = 'air';
}

/** Radius of the travel path over the next 0.1 s, from the speed and the turn rate of the velocity. */
function pathRadius(s: RiderState, ground: Ground, input: RiderInput, tuning: Tuning = DEFAULT_TUNING): number {
  const h0 = Math.atan2(s.vel.z, s.vel.x);
  const v0 = Math.hypot(s.vel.x, s.vel.z);
  run(s, ground, 0.1, input, [], tuning);
  const h1 = Math.atan2(s.vel.z, s.vel.x);
  const v1 = Math.hypot(s.vel.x, s.vel.z);
  const omega = Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0)) / 0.1;
  return (0.5 * (v0 + v1)) / omega;
}

/** Speed at which friction and air drag balance gravity on a slope (m/s), solved by bisection. */
function terminalSpeed(deg: number, altitude: number, cda: number, frictionScale: number): number {
  const g = PHYS.gravity;
  const net = (v: number): number =>
    g * Math.sin(deg * DEG) -
    (SURFACE_PHYS.packed.friction * frictionScale + PHYS.frictionPerMps * Math.max(0, v - PHYS.frictionMinSpeed)) * g * Math.cos(deg * DEG) -
    (airDensity(altitude) * cda * v * v) / (2 * PHYS.mass);
  let lo = 0;
  let hi = 200;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (net(mid) > 0) lo = mid;
    else hi = mid;
  }
  return lo;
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

  it('runs to the speed where snow friction and air drag balance gravity, with no wall (realistic)', () => {
    // 60 s down a 30 degree slope from 3000 m: the rider settles at the balance of g sin(slope)
    // against friction mu g cos(slope) and drag rho(altitude) CdA v^2 / 2m, wherever it is.
    const realistic = tuningFor(1);
    for (const tuck of [false, true]) {
      const ground = plane(30, 3000);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      run(s, ground, 60, { ...NONE, tuck }, [], realistic);
      const cda = tuck ? BOARD_PHYS.cdaTuck : BOARD_PHYS.cdaUpright;
      const expected = terminalSpeed(30, s.pos.y, cda, BOARD_PHYS.frictionScale);
      expect(speedOf(s) / expected).toBeGreaterThan(0.98);
      expect(speedOf(s) / expected).toBeLessThan(1.02);
    }
    // About 120 km/h standing and 150 km/h in a tuck at 2,000 m: nothing caps it.
    expect(terminalSpeed(30, 2000, BOARD_PHYS.cdaUpright, BOARD_PHYS.frictionScale) * 3.6).toBeGreaterThan(110);
    expect(terminalSpeed(30, 2000, BOARD_PHYS.cdaTuck, BOARD_PHYS.frictionScale) * 3.6).toBeGreaterThan(140);
  });

  it('thinner air at altitude lets the rider run faster', () => {
    const low = plane(30, 600);
    const high = plane(30, 5600);
    const a = createRider(0, low.heightAt(0, 0), 0, 0);
    const b = createRider(0, high.heightAt(0, 0), 0, 0);
    run(a, low, 30, { ...NONE, tuck: true }, [], tuningFor(1));
    run(b, high, 30, { ...NONE, tuck: true }, [], tuningFor(1));
    expect(speedOf(b)).toBeGreaterThan(speedOf(a) * 1.12);
  });

  it('the speed governor: arcade holds about 110 km/h, the default near 32 m/s (115 km/h), realistic none', () => {
    const top = (realism: number): number => {
      const ground = plane(45, 3000);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      run(s, ground, 40, { ...NONE, tuck: true }, [], tuningFor(realism));
      return speedOf(s) * 3.6;
    };
    expect(top(0)).toBeGreaterThan(108);
    expect(top(0)).toBeLessThan(114);
    // The realism pass: a soft cap near 30 to 33 m/s at the default, even on 45 degrees in a tuck.
    expect(top(DEFAULT_REALISM)).toBeGreaterThan(30 * 3.6);
    expect(top(DEFAULT_REALISM)).toBeLessThan(33 * 3.6);
    expect(top(1)).toBeGreaterThan(165);
  });

  it('a turn that asks more of the snow than it holds skids: the board turns, the travel line follows within the skid angle, speed bleeds', () => {
    // Full edge balances about 2.1 g; ice holds under half of that, so the edge breaks loose.
    const ground = plane(0, 5000, 'ice');
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 15;
    run(s, ground, 0.8, { ...NONE, steer: 1 });
    expect(s.surface).toBe('ice');
    expect(s.heading).toBeGreaterThan(0.6);
    const travel = Math.atan2(s.vel.z, s.vel.x);
    expect(Math.abs(travel - s.heading)).toBeLessThan(PHYS.maxSkidSlip + 0.02);
    expect(s.skid).toBeGreaterThan(0.5);
    expect(speedOf(s)).toBeGreaterThan(9);
    expect(speedOf(s)).toBeLessThan(14.5);
    // The same turn on packed snow carves: no skid, a tighter line, and more speed kept.
    const packed = plane(0);
    const c = createRider(0, packed.heightAt(0, 0), 0, 0);
    c.vel.x = 15;
    run(c, packed, 0.8, { ...NONE, steer: 1 });
    expect(c.skid).toBeLessThan(0.05);
    expect(speedOf(c)).toBeGreaterThan(speedOf(s));
    expect(Math.atan2(c.vel.z, c.vel.x)).toBeGreaterThan(travel + 0.2);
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

  it('a clean carve: the sidecut arc R = sidecut x cos(edge) when slow, the arc the lean balances (v^2 / g tan(edge)) when fast', () => {
    expect(carveRadius(0)).toBe(Number.POSITIVE_INFINITY);
    expect(carveRadius(0.6)).toBeCloseTo(PHYS.sidecutRadius * Math.cos(0.6), 9);
    expect(carveRadiusAt(0.6, 3)).toBeCloseTo(PHYS.sidecutRadius * Math.cos(0.6), 9);
    expect(carveRadiusAt(0.6, 20)).toBeCloseTo(400 / (PHYS.gravity * Math.tan(0.6)), 9);
    // Jentschura & Fahrbach: the sidecut arc holds up to v = sqrt(g R_sc sin(edge)).
    const edge60 = 60 * DEG;
    const vLimit = Math.sqrt(PHYS.gravity * PHYS.sidecutRadius * Math.sin(edge60));
    expect(carveRadiusAt(edge60, vLimit * 0.99)).toBeCloseTo(carveRadius(edge60), 9);
    expect(carveRadiusAt(edge60, vLimit * 1.01)).toBeGreaterThan(carveRadius(edge60));
    for (const speed of [9.2, 15, 22]) {
      for (const edgeDeg of [15, 30, 45, 60]) {
        const edge = edgeDeg * DEG;
        const ground = plane(0);
        const s = createRider(0, ground.heightAt(0, 0), 0, 0);
        // Fast enough that low-speed pivoting has faded out.
        s.vel.x = speed;
        run(s, ground, 1.2, { ...NONE, steer: edge / PHYS.maxEdge });
        expect(s.edge).toBeCloseTo(edge, 6);
        const v = Math.hypot(s.vel.x, s.vel.z);
        const radius = pathRadius(s, ground, { ...NONE, steer: edge / PHYS.maxEdge });
        expect(radius / carveRadiusAt(edge, v)).toBeGreaterThan(0.98);
        expect(radius / carveRadiusAt(edge, v)).toBeLessThan(1.02);
        expect(s.skid).toBeLessThan(0.05);
        // The edge pushes v^2 / R sideways: g tan(edge) once the lean sets the arc (banked so gravity balances it).
        const lateralG = (v * v) / carveRadiusAt(edge, v) / PHYS.gravity;
        expect(s.carveG / lateralG).toBeGreaterThan(0.97);
        expect(s.carveG / lateralG).toBeLessThan(1.03);
        if (v > Math.sqrt(PHYS.gravity * PHYS.sidecutRadius * Math.sin(edge)) * 1.02) expect(lateralG).toBeCloseTo(Math.tan(edge), 6);
      }
    }
  });

  it('a carve keeps its speed and a skid scrubs it, at the same turn', () => {
    // Steer 0.6 on packed snow carves; the same steer with the brake held is a skid turn.
    const ground = plane(0);
    const glide = createRider(0, ground.heightAt(0, 0), 0, 0);
    const carve = createRider(0, ground.heightAt(0, 0), 0, 0);
    const skid = createRider(0, ground.heightAt(0, 0), 0, 0);
    glide.vel.x = carve.vel.x = skid.vel.x = 15;
    run(glide, ground, 1, NONE);
    run(carve, ground, 1, { ...NONE, steer: 0.6 });
    run(skid, ground, 1, { ...NONE, steer: 0.6, brake: true });
    expect(carve.skid).toBeLessThan(0.05);
    // A carve costs only the extra friction of the edge pressed harder into the snow (load sqrt(1 + (a/g)^2)).
    expect(15 - speedOf(carve)).toBeLessThan((15 - speedOf(glide)) * 1.5);
    expect(speedOf(skid)).toBeLessThan(speedOf(carve) - 4);
    // The skid turn swings the board to the steered side, less far than a hockey stop.
    expect(skid.brakeSide).toBe(1);
    const travel = Math.atan2(skid.vel.z, skid.vel.x);
    expect(skid.heading - travel).toBeGreaterThan(0.3);
    expect(skid.heading - travel).toBeLessThan(PHYS.brakeYaw);
  });

  it('skids once the lean asks for more grip than the snow holds, not before', () => {
    // On ice the grip limit is under half that of packed snow: 40 degrees of edge (0.84 g) holds,
    // full edge (2.1 g) does not, and then the edge pushes exactly as hard as the ice allows.
    const ice = SURFACE_PHYS.ice.grip;
    const ride = (edgeDeg: number): RiderState => {
      const ground = plane(0, 5000, 'ice');
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = 15;
      s.edge = edgeDeg * DEG; // already on edge, so the test isolates the grip limit
      run(s, ground, 0.25, { ...NONE, steer: (edgeDeg * DEG) / PHYS.maxEdge });
      return s;
    };
    const under = ride(40);
    const over = ride(65);
    expect(PHYS.gravity * Math.tan(40 * DEG)).toBeLessThan(gripLimit(40 * DEG, 1, BOARD_PHYS, ice));
    expect(under.skid).toBeLessThan(0.05);
    expect(over.skid).toBeGreaterThan(0.3);
    const limit = gripLimit(over.edge, 1, BOARD_PHYS, ice * DEFAULT_TUNING.gripScale);
    expect(Math.abs(over.carveG * PHYS.gravity)).toBeGreaterThan(limit * 0.9);
    expect(Math.abs(over.carveG * PHYS.gravity)).toBeLessThan(limit * 1.001);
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

  it('ollies: charge with jump held, pop on release, land again; the height follows the realism setting', () => {
    for (const realism of [0, DEFAULT_REALISM, 1]) {
      const tuning = tuningFor(realism);
      for (const hold of [0.05, 0.6]) {
        const ground = plane(0);
        const s = createRider(0, ground.heightAt(0, 0), 0, 0);
        s.vel.x = 8;
        const events = run(s, ground, hold, { ...NONE, jump: true }, [], tuning);
        run(s, ground, 1 / 120, NONE, events, tuning);
        expect(s.mode).toBe('air');
        let top = 0;
        for (let k = 0; k < 240 && s.mode === 'air'; k++) {
          run(s, ground, 1 / 120, NONE, events, tuning);
          top = Math.max(top, s.pos.y - ground.heightAt(s.pos.x, s.pos.z));
        }
        expect(s.mode).toBe('ground');
        const land = events.find((e) => e.type === 'land');
        expect(land).toMatchObject({ type: 'land', clean: true, spinDeg: 0, hard: false });
        // Pop speed sqrt(2 g h): the rider rises to the height the charge asked for, give or take
        // the half step of travel the fixed step adds (pop x dt / 2, under 2 cm).
        const pop = tuning.ollieBase + tuning.ollieCharge * Math.min(1, Math.round(hold / DT) / Math.round(PHYS.ollieChargeTime / DT));
        const expected = (pop * pop) / (2 * PHYS.gravity);
        expect(Math.abs(top - expected)).toBeLessThan(pop * DT * 0.5 + 0.005);
      }
    }
    // Realistic: a full ollie clears 45 cm (skaters' countermovement jump 44 cm, da Silva et al. 2007).
    const full = tuningFor(1);
    expect((full.ollieBase + full.ollieCharge) ** 2 / (2 * PHYS.gravity)).toBeCloseTo(0.45, 6);
  });

  it('winds up a spin while charging and keeps its momentum in the air', () => {
    const cap = PHYS.spinRate / PHYS.spinInertiaRatio;
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    run(s, ground, 0.6, { ...NONE, jump: true, steer: 1 });
    expect(s.windup).toBeCloseTo(1, 6);
    run(s, ground, 1 / 120, NONE);
    expect(s.mode).toBe('air');
    // A full wind-up at a full pop throws the whole momentum cap (8 rad/s, 460 degrees a second, open).
    expect(s.spinRate).toBeCloseTo(cap * PHYS.windupShare, 6);
    // No steer: the spin keeps its momentum; only the settle's small torque acts on it.
    const before = s.spinRate;
    run(s, ground, 0.2, NONE);
    expect(Math.abs(s.spinRate - before)).toBeLessThanOrEqual(PHYS.spinAirAccel * DEFAULT_TUNING.airControl * 0.2 + 1e-9);
    // Held at the take-off without a wind-up, the steer still turns the shoulders off the lip: spinSteerShare of the cap.
    const plain = createRider(0, ground.heightAt(0, 0), 0, 0);
    plain.vel.x = 8;
    run(plain, ground, 0.6, { ...NONE, jump: true });
    run(plain, ground, 1 / 120, { ...NONE, steer: 1 });
    expect(plain.mode).toBe('air');
    expect(plain.spinRate).toBeCloseTo(cap * PHYS.spinSteerShare, 6);
  });

  it('in the air the steer only adds a small torque, up to the momentum cap; a spin cannot be started from nothing', () => {
    const cap = PHYS.spinRate / PHYS.spinInertiaRatio;
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 10;
    launch(s, 0, 6);
    run(s, ground, 0.5, { ...NONE, steer: 1 });
    // 4 rad/s^2 for half a second: 2 rad/s (the old air steer built 9.5 rad/s from nothing).
    expect(s.spinRate).toBeCloseTo(PHYS.spinAirAccel * DEFAULT_TUNING.airControl * 0.5, 1);
    // Thrown at the cap, holding the steer the same way never takes it past the cap.
    const fast = createRider(0, ground.heightAt(0, 0), 0, 0);
    fast.vel.x = 10;
    launch(fast, 0, 6);
    fast.spinRate = cap;
    run(fast, ground, 0.3, { ...NONE, steer: 1 });
    expect(fast.spinRate).toBeCloseTo(cap, 9);
    // Steering against it checks it at the same torque.
    run(fast, ground, 0.25, { ...NONE, steer: -1 });
    expect(fast.spinRate).toBeCloseTo(cap - PHYS.spinAirAccel * DEFAULT_TUNING.airControl * 0.25, 1);
  });

  it('a 1080 is still doable off a big jump: a full wind-up and a grab turn three times round in 1.6 s of air', () => {
    // Launched so the flight lasts 1.6 s, wound up fully at the lip, grabbing from 0.05 s to 0.1 s before touchdown.
    // It takes the whole air pulled in: let go 0.3 s early and it comes down 15 to 40 degrees short, sketchy.
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 10;
    launch(s, 0, 0.8 * PHYS.gravity);
    s.spinRate = PHYS.spinRate / PHYS.spinInertiaRatio;
    const events: RiderEvent[] = [];
    let t = 0;
    while (s.mode === 'air' && t < 3) {
      stepRider(s, { ...NONE, grab: t > 0.05 && t < 1.5 }, ground, DT, events);
      t += DT;
    }
    const land = events.find((e) => e.type === 'land');
    expect(t).toBeGreaterThan(1.5);
    expect(t).toBeLessThan(1.7);
    expect(land).toMatchObject({ type: 'land', spinDeg: 1080, clean: true });
  });

  it('grabs: the key names the grab, holding it pulls the spin in, the landing reports it', () => {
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

    // Holding a grab mid-spin stops the steer and decay acting on it, and pulls the arms in: the angular momentum is
    // kept, so the spin speeds up by the twist inertia it loses.
    const spinner = createRider(0, ground.heightAt(0, 0), 0, 0);
    spinner.vel.x = 8;
    run(spinner, ground, 0.6, { ...NONE, jump: true });
    run(spinner, ground, 1 / 120, NONE);
    run(spinner, ground, 0.2, { ...NONE, steer: 1 });
    const rate = spinner.spinRate;
    run(spinner, ground, 0.3, { ...NONE, grab: true });
    expect(spinner.armsIn).toBeGreaterThan(0.85);
    expect(spinner.spinRate / rate).toBeCloseTo(inertiaGain(spinner.armsIn, PHYS.spinInertiaRatio), 6);
    expect(grabFor({ ...NONE })).toBe('indy');
    expect(grabFor({ ...NONE, brake: true })).toBe('melon');
  });

  it('counts spins and lands a 360 clean, a 540 switch, and wipes out on a 270', () => {
    // Launched as a kicker launches: 6 m/s off a 25 degree slope, about 1.4 s of air, with the spin the take-off threw
    // (`thrown` rad/s; the wind-up sets it on a real lip). `hold` keeps the steer on through the air, so nothing settles it.
    const outcome = (thrown: number, hold: boolean): RiderEvent[] => {
      const ground = plane(25);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = 10;
      const events = run(s, ground, 0.05, NONE);
      launch(s, 25, 6);
      s.spinRate = thrown;
      let t = 0;
      while (s.mode !== 'ground' || t < 0.1) {
        stepRider(s, { ...NONE, steer: hold ? 1 : 0 }, ground, DT, events);
        t += DT;
        if (t > 5) break;
      }
      return events;
    };
    // Find the thrown rates that give each rotation, rather than hard-coding the spin rate curve.
    const cap = PHYS.spinRate / PHYS.spinInertiaRatio;
    const results = new Map<number, RiderEvent>();
    for (let thrown = 0.5; thrown <= cap; thrown += 0.05) {
      const last = outcome(thrown, false).at(-1);
      if (!last) continue;
      const deg = last.type === 'land' || last.type === 'crash' ? last.spinDeg : -1;
      if (!results.has(deg) && last.type === 'land' && last.offsetDeg < 10) results.set(deg, last);
    }
    expect(results.get(360)).toMatchObject({ type: 'land', clean: true, switched: false });
    expect(results.get(540)).toMatchObject({ type: 'land', clean: true, switched: true });
    expect(results.get(180)).toMatchObject({ type: 'land', clean: true, switched: true });

    // A spin held on into the landing can come down across the line: sideways is a wipeout.
    let crashed = false;
    for (let thrown = 0; thrown <= cap && !crashed; thrown += 0.05) {
      if (outcome(thrown, true).some((e) => e.type === 'crash' && e.reason === 'misaligned')) crashed = true;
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

describe('snow, air, landings and the realism setting', () => {
  it('air density follows the standard atmosphere (NASA Glenn troposphere model)', () => {
    expect(airDensity(0)).toBeCloseTo(1.225, 2);
    expect(airDensity(2000)).toBeCloseTo(1.007, 2);
    expect(airDensity(5000)).toBeCloseTo(0.736, 2);
    expect(airDensity(8848)).toBeCloseTo(0.47, 1);
    // Clamped to the troposphere, and never NaN.
    expect(airDensity(-300)).toBe(airDensity(0));
    expect(airDensity(Number.NaN)).toBe(airDensity(0));
  });

  it('snow friction: lowest at a moderate speed, rising slowly above it; a board slides on a little more than skis', () => {
    const board = snowFriction('packed', 5);
    expect(board).toBeCloseTo(SURFACE_PHYS.packed.friction * BOARD_PHYS.frictionScale, 9);
    expect(snowFriction('packed', 27) - board).toBeCloseTo(0.02, 9);
    expect(BOARD_PHYS.frictionScale).toBeCloseTo(0.06 / 0.054, 2);
    // Every coefficient sits in the range Wolfsperger et al. measured on snow (0.023 to 0.143), rock aside.
    for (const type of ['groomed', 'packed', 'powder', 'ice'] as const) {
      expect(SURFACE_PHYS[type].friction).toBeGreaterThanOrEqual(0.023);
      expect(SURFACE_PHYS[type].friction * BOARD_PHYS.frictionScale).toBeLessThanOrEqual(0.143);
    }
  });

  it('the snow underfoot changes the glide: ice runs on, powder and rock hold the rider back', () => {
    const coast = (surface: SurfaceType): number => {
      const ground = plane(0, 2000, surface);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = 15;
      run(s, ground, 30, NONE);
      return s.pos.x;
    };
    const ice = coast('ice');
    const groomed = coast('groomed');
    const packed = coast('packed');
    const powder = coast('powder');
    const rock = coast('rock');
    expect(ice).toBeGreaterThan(groomed);
    expect(groomed).toBeGreaterThan(packed);
    expect(packed).toBeGreaterThan(powder);
    expect(powder).toBeGreaterThan(rock);
    // Without a surface reader the ground is packed snow.
    const plain = createRider(0, 2000, 0, 0);
    run(plain, plane(0, 2000), 0.1, NONE);
    expect(plain.surface).toBe('packed');
  });

  it('brakes honestly: a hockey stop on the heel edge stops in about v^2 / (2 x 0.9 g)', () => {
    const ground = plane(0, 2000);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 15;
    let t = 0;
    while (speedOf(s) > 0.05 && t < 10) {
      run(s, ground, DT, { ...NONE, brake: true });
      t += DT;
    }
    const dist = Math.hypot(s.pos.x, s.pos.z);
    const ideal = (15 * 15) / (2 * PHYS.brakeG * PHYS.gravity);
    expect(dist).toBeGreaterThan(ideal * 0.9);
    expect(dist).toBeLessThan(ideal * 1.35);
    // Riding forwards, the board swings left onto its heel edge (the hockey-stop pose).
    expect(s.brakeSide).toBe(-1);
    expect(s.edge).toBeLessThan(0);
    expect(s.brake).toBeGreaterThan(0.9);
  });

  it('a hockey stop stops on a steep slope too: the scraping edge pushes brakeG whatever the slope', () => {
    // On 30 degrees gravity pulls 0.5 g along the slope; the edge's 0.9 g still stops a rider from 97 km/h
    // in about 5 s, turning them across the hill as it bites.
    const ground = plane(30);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    const v = 97 / 3.6;
    s.vel.x = v * Math.cos(30 * DEG);
    s.vel.y = -v * Math.sin(30 * DEG);
    let t = 0;
    while (speedOf(s) > 0.5 && t < 10) {
      run(s, ground, DT, { ...NONE, brake: true });
      t += DT;
    }
    expect(t).toBeLessThan(6);
    expect(t).toBeGreaterThan(3.5);
    expect(s.mode).toBe('ground');
  });

  it('a held brake keeps its side, and pivots to the other side on a firm reverse steer', () => {
    const ground = plane(0, 2000);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 20;
    // Brake with a right steer: a skid turn to the right.
    run(s, ground, 0.1, { ...NONE, brake: true, steer: 1 });
    expect(s.brakeSide).toBe(1);
    // Letting the steer go keeps the side (a hockey stop to the right); a light opposite steer does too.
    run(s, ground, 0.1, { ...NONE, brake: true });
    expect(s.brakeSide).toBe(1);
    run(s, ground, 0.1, { ...NONE, brake: true, steer: -0.4 });
    expect(s.brakeSide).toBe(1);
    // A firm steer the other way swings the board through to skid to the left.
    run(s, ground, 0.1, { ...NONE, brake: true, steer: -1 });
    expect(s.brakeSide).toBe(-1);
    // Releasing the brake clears the side.
    run(s, ground, DT, NONE);
    expect(s.brakeSide).toBe(0);
  });

  it('brakes harder on grippy snow than on ice', () => {
    const stop = (surface: SurfaceType): number => {
      const ground = plane(0, 2000, surface);
      const s = createRider(0, ground.heightAt(0, 0), 0, 0);
      s.vel.x = 15;
      run(s, ground, 1, { ...NONE, brake: true });
      return speedOf(s);
    };
    expect(stop('groomed')).toBeLessThan(stop('packed'));
    expect(stop('packed')).toBeLessThan(stop('ice') - 3);
  });

  it('landings: matching the slope keeps the speed; a flat landing hurts, and harder at once is a crash', () => {
    // Coming down at 20 m/s and 35 degrees onto slopes from 35 down to 0 degrees.
    const land = (landingDeg: number, tuning: Tuning = DEFAULT_TUNING): { event: RiderEvent; kept: number } => {
      const ground = plane(landingDeg, 2000);
      const s = createRider(0, 2000.05, 0, 0);
      s.vel.x = 20 * Math.cos(35 * DEG);
      s.vel.y = -20 * Math.sin(35 * DEG);
      s.mode = 'air';
      const events: RiderEvent[] = [];
      for (let k = 0; k < 120 && events.length === 0; k++) stepRider(s, NONE, ground, DT, events, tuning);
      return { event: events[0]!, kept: speedOf(s) / 20 };
    };
    const matched = land(35);
    expect(matched.event).toMatchObject({ type: 'land', clean: true, hard: false });
    expect(matched.kept).toBeGreaterThan(0.97);
    // 20 degrees off: impact 20 sin(15) = 5.2 m/s, inside what the legs absorb (equivalent fall height 1.4 m).
    const soft = land(20);
    expect(soft.event).toMatchObject({ type: 'land', hard: false });
    // (Plus the little gravity adds over the last 5 cm of the fall.)
    if (soft.event.type === 'land') expect(Math.abs(soft.event.impact - 20 * Math.sin(15 * DEG))).toBeLessThan(0.25);
    // 25 degrees off at the default: a hard landing that costs speed.
    const hard = land(10);
    expect(hard.event).toMatchObject({ type: 'land', clean: true, hard: true });
    expect(hard.kept).toBeLessThan(soft.kept - 0.1);
    // Flat: 11.5 m/s into the snow, an equivalent fall of 6.7 m. Arcade rides it out; realistic goes down.
    expect(land(0, tuningFor(0)).event).toMatchObject({ type: 'land', hard: true });
    expect(land(0, tuningFor(1)).event).toMatchObject({ type: 'crash', reason: 'impact' });
  });

  it('the realism setting runs from arcade to realistic, clamped, and the game default sits between', () => {
    const arcade = tuningFor(0);
    const real = tuningFor(1);
    expect(tuningFor(-3)).toEqual(arcade);
    expect(tuningFor(7)).toEqual(real);
    expect(tuningFor(Number.NaN)).toEqual(DEFAULT_TUNING);
    expect(DEFAULT_TUNING).toEqual(tuningFor(DEFAULT_REALISM));
    expect(arcade.ollieBase + arcade.ollieCharge).toBeGreaterThan(real.ollieBase + real.ollieCharge);
    expect(arcade.crashImpact).toBeGreaterThan(DEFAULT_TUNING.crashImpact);
    expect(DEFAULT_TUNING.crashImpact).toBeGreaterThan(real.crashImpact);
    expect(arcade.cleanLandingDeg).toBeGreaterThan(real.cleanLandingDeg);
    expect(arcade.gripScale).toBeGreaterThan(real.gripScale);
    expect(arcade.capDrag).toBeGreaterThan(DEFAULT_TUNING.capDrag);
    expect(real.capDrag).toBe(0);
    // Realistic: the legs absorb an equivalent fall height of 1.5 m (Minetti, via Petrone et al. 2017).
    expect((real.softImpact * real.softImpact) / (2 * PHYS.gravity)).toBeCloseTo(1.49, 1);
  });

  it('rides a crest the legs can soak up without leaving the snow, and launches off one they cannot', () => {
    // A rounded crest: the slope steepens from 10 to 30 degrees over `len` metres.
    const crest = (len: number): Ground => {
      const a0 = Math.tan(10 * DEG);
      const a1 = Math.tan(30 * DEG);
      const slopeAt = (x: number): number => (x < 0 ? a0 : x > len ? a1 : a0 + ((a1 - a0) * x) / len);
      const heightAt = (x: number): number => {
        if (x < 0) return 2000 - a0 * x;
        const u = Math.min(x, len);
        const y = 2000 - a0 * u - ((a1 - a0) * u * u) / (2 * len);
        return x > len ? y - a1 * (x - len) : y;
      };
      return {
        heightAt,
        normalAt: (x, _z, out) => {
          const t = slopeAt(x);
          const l = Math.hypot(t, 1);
          out.x = t / l;
          out.y = 1 / l;
          out.z = 0;
          return out;
        },
        inBounds: () => true,
      };
    };
    const ride = (len: number, speed: number): RiderEvent[] => {
      const ground = crest(len);
      const s = createRider(-40, ground.heightAt(-40, 0), 0, 0);
      s.vel.x = speed;
      return run(s, ground, 4, NONE).filter((e) => e.type === 'takeoff' || e.type === 'land');
    };
    // A long, gentle crest at 15 m/s: v^2 kappa = 225 x 0.0035 = 0.8 m/s^2, far under g. No air.
    expect(ride(100, 15)).toEqual([]);
    // A sharp break at 20 m/s: real air, well past a hop.
    const sharp = ride(1, 20);
    expect(sharp[0]).toMatchObject({ type: 'takeoff', ollie: false });
    const landing = sharp.find((e) => e.type === 'land');
    expect(landing && landing.type === 'land' ? landing.airTime : 0).toBeGreaterThan(0.35);
  });
});

describe('the realism pass: pop, landings, edges and the body', () => {
  /** A run-in at `a` degrees breaking sharply at x = 0 to a landing at `b` degrees. */
  function lipGround(a: number, b: number): Ground {
    return {
      heightAt: (x) => 5000 + (x < 0 ? -x * Math.tan(a * DEG) : -x * Math.tan(b * DEG)),
      normalAt: (x, _z, out) => {
        const dh = x < 0 ? -Math.tan(a * DEG) : -Math.tan(b * DEG);
        const l = Math.hypot(dh, 1);
        out.x = -dh / l;
        out.y = 1 / l;
        out.z = 0;
        return out;
      },
      inBounds: () => true,
    };
  }

  /** Drops the rider from 2 cm onto a `deg` plane at `speed` m/s along it plus `impact` m/s into it, board turned `yawDeg` and pitched `flipDeg`. */
  function touchdown(deg: number, speed: number, impact: number, yawDeg = 0, flipDeg = 0, tuning: Tuning = DEFAULT_TUNING): { event: RiderEvent; s: RiderState; kept: number } {
    const ground = plane(deg, 2000);
    const s = createRider(0, 2000.02, 0, 0);
    s.vel.x = speed * Math.cos(deg * DEG) - impact * Math.sin(deg * DEG);
    s.vel.y = -speed * Math.sin(deg * DEG) - impact * Math.cos(deg * DEG);
    s.heading = yawDeg * DEG;
    s.flip = flipDeg * DEG;
    s.mode = 'air';
    const events: RiderEvent[] = [];
    for (let k = 0; k < 60 && events.length === 0; k++) stepRider(s, NONE, ground, DT, events, tuning);
    return { event: events[0]!, s, kept: speedOf(s) / speed };
  }

  it('the ollie pops 2.0 to 3.5 m/s along the normal at the default, fully charged in 0.4 s', () => {
    const t = DEFAULT_TUNING;
    expect(t.ollieBase).toBeGreaterThanOrEqual(2);
    // The full pop: sqrt(2 g 0.625 m) = 3.50 m/s.
    expect(t.ollieBase + t.ollieCharge).toBeCloseTo(3.5, 2);
    expect(PHYS.ollieChargeTime).toBe(0.4);
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    run(s, ground, 0.4, { ...NONE, jump: true });
    expect(s.charge).toBeCloseTo(1, 9);
    run(s, ground, DT, NONE);
    expect(s.mode).toBe('air');
    expect(s.vel.y).toBeCloseTo(t.ollieBase + t.ollieCharge, 6);
  });

  it('a lip pop: let go within 0.15 s of the lip, the ollie waits for it and pops 1 m/s harder; earlier, it pops at once', () => {
    const ground = lipGround(10, 30);
    const full = DEFAULT_TUNING.ollieBase + DEFAULT_TUNING.ollieCharge;
    const n0 = { x: Math.sin(10 * DEG), y: Math.cos(10 * DEG) };
    const popOff = (secondsEarly: number): { vn: number; x: number; waited: boolean } => {
      const s = createRider(-20, ground.heightAt(-20, 0), 0, 0);
      s.vel.x = 14 * Math.cos(10 * DEG);
      s.vel.y = -14 * Math.sin(10 * DEG);
      const releaseX = -secondsEarly * s.vel.x;
      const events: RiderEvent[] = [];
      let waited = false;
      for (let k = 0; k < 600 && s.mode !== 'air'; k++) {
        stepRider(s, { ...NONE, jump: s.pos.x < releaseX }, ground, DT, events);
        if (s.popHold > 0) waited = true;
      }
      expect(events.find((e) => e.type === 'takeoff')).toMatchObject({ ollie: true });
      return { vn: s.vel.x * n0.x + s.vel.y * n0.y, x: s.pos.x, waited };
    };
    for (const early of [0.05, 0.1, 0.14]) {
      const off = popOff(early);
      expect(off.waited, `${early} s early`).toBe(true);
      expect(Math.abs(off.x), `${early} s early`).toBeLessThan(0.2);
      expect(off.vn, `${early} s early`).toBeCloseTo(full + PHYS.lipPopBonus, 6);
    }
    for (const early of [0.2, 0.4]) {
      const off = popOff(early);
      expect(off.waited, `${early} s early`).toBe(false);
      expect(off.x, `${early} s early`).toBeLessThan(-2);
      expect(off.vn, `${early} s early`).toBeCloseTo(full, 6);
    }
  });

  it('landings: clean keeps all the speed and snaps straight in 0.1 s, sketchy loses 15 to 30 percent and wobbles, past the limits a crash', () => {
    // The classes are measured with the assists off, so the angles reach the snow as set (the default assists ease
    // the last few degrees in the air; the movement and flips tests cover them).
    const bare: Tuning = { ...DEFAULT_TUNING, spinAssistDeg: 0, landAssistDeg: 0 };
    // Clean: lined up within 15 degrees and upright within 20, soft (under half the legs' limit): every bit kept.
    for (const [yaw, flip] of [
      [0, 0],
      [10, 0],
      [0, -15],
    ] as const) {
      const c = touchdown(30, 15, 1, yaw, flip, bare);
      expect(c.event, `yaw ${yaw}, flip ${flip}`).toMatchObject({ type: 'land', clean: true, hard: false });
      expect(c.kept, `yaw ${yaw}, flip ${flip}`).toBeCloseTo(1, 2);
      expect(c.s.wobble).toBe(0);
    }
    // The clean snap: 10 degrees off the line, straight within 0.1 s.
    const snap = touchdown(30, 15, 1, 10, 0, bare);
    expect(snap.s.landSnap).toBeGreaterThan(0);
    run(snap.s, plane(30, 2000), PHYS.landSnapS + DT, NONE);
    expect(boardOffsetDeg(snap.s.heading, snap.s.vel.x, snap.s.vel.z)).toBeLessThan(0.5);
    // Sketchy: from just past clean (15 percent lost) to just short of a crash (30 percent), with a wobble.
    const justPast = touchdown(30, 15, 1, 16, 0, bare);
    expect(justPast.event).toMatchObject({ type: 'land', clean: false });
    expect(justPast.kept).toBeCloseTo(1 - PHYS.sketchyLossMin, 1);
    const nearCrash = touchdown(30, 15, 1, DEFAULT_TUNING.crashYawDeg - 1, 0, bare);
    expect(nearCrash.event).toMatchObject({ type: 'land', clean: false });
    expect(nearCrash.kept).toBeGreaterThan(1 - PHYS.sketchyLossMax - 0.01);
    expect(nearCrash.kept).toBeLessThan(1 - PHYS.sketchyLossMax + 0.02);
    const tilted = touchdown(30, 15, 1, 0, -30, bare);
    expect(tilted.event).toMatchObject({ type: 'land', clean: false });
    expect(tilted.kept).toBeGreaterThan(1 - PHYS.sketchyLossMax - 0.01);
    expect(tilted.kept).toBeLessThan(1 - PHYS.sketchyLossMin + 0.01);
    for (const sk of [justPast, nearCrash, tilted]) expect(sk.s.wobble).toBeGreaterThanOrEqual(0.5);
    // The wobble dies away over wobbleS.
    const w0 = tilted.s.wobble;
    run(tilted.s, plane(30, 2000), 3 * PHYS.wobbleS, NONE);
    expect(tilted.s.wobble).toBeLessThan(w0 * Math.exp(-3) + 1e-3);
    // Crashes at the default: 45 degrees off upright, the board past crashYawDeg across the line, or 12 m/s into the snow.
    expect(DEFAULT_TUNING.uprightCleanDeg).toBeCloseTo(20, 6);
    expect(DEFAULT_TUNING.uprightCrashDeg).toBeCloseTo(45, 6);
    expect(DEFAULT_TUNING.crashImpact).toBeCloseTo(12, 6);
    expect(touchdown(30, 15, 1, 0, -50, bare).event).toMatchObject({ type: 'crash' });
    expect(touchdown(30, 15, 1, DEFAULT_TUNING.crashYawDeg + 3, 0, bare).event).toMatchObject({ type: 'crash', reason: 'misaligned' });
    // With the assists on, the default eases a landing just past clean back inside it.
    expect(touchdown(30, 15, 1, 16).event).toMatchObject({ type: 'land', clean: true });
    expect(touchdown(30, 15, 11.5).event).toMatchObject({ type: 'land', hard: true });
    expect(touchdown(30, 15, 12.5).event).toMatchObject({ type: 'crash', reason: 'impact' });
  });

  it('the speed a landing costs grows with how hard it hits, up to landImpactLoss at the crash limit', () => {
    const kept = [1, 4, 7, 10, 11.9].map((impact) => touchdown(30, 15, impact).kept);
    for (let k = 1; k < kept.length; k++) expect(kept[k]!).toBeLessThan(kept[k - 1]! + 1e-9);
    expect(kept[0]).toBeCloseTo(1, 2);
    expect(kept.at(-1)!).toBeGreaterThan(1 - PHYS.landImpactLoss - 0.01);
    expect(kept.at(-1)!).toBeLessThan(1 - PHYS.landImpactLoss + 0.03);
  });

  it('the legs soak up a landing: the body sinks by the impact and springs back at 3 Hz, damping 0.6', () => {
    const peaks: number[] = [];
    for (const impact of [3, 8]) {
      const { event, s } = touchdown(0, 10, impact);
      expect(event).toMatchObject({ type: 'land' });
      expect(s.landImpact).toBeCloseTo(impact, 0);
      const ground = plane(0, 2000);
      let peak = s.absorb;
      let cross = -1;
      for (let k = 1; k <= 240; k++) {
        stepRider(s, NONE, ground, DT, []);
        peak = Math.max(peak, s.absorb);
        if (cross < 0 && peak > 0 && s.absorb <= 0) cross = k * DT;
      }
      peaks.push(peak);
      expect(peak).toBeLessThanOrEqual(PHYS.legTravel);
      // A damped spring kicked from rest returns through zero after half a damped period, pi / (w sqrt(1 - zeta^2)).
      const half = Math.PI / (2 * Math.PI * PHYS.absorbHz * Math.sqrt(1 - PHYS.absorbZeta ** 2));
      expect(Math.abs(cross - half)).toBeLessThan(2 * DT);
      expect(Math.abs(s.absorb)).toBeLessThan(1e-3);
    }
    expect(peaks[1]!).toBeGreaterThan(peaks[0]! * 2);
  });

  it('the edge rolls at most 250 degrees a second, and edge to edge passes through the flat base', () => {
    expect(PHYS.maxEdgeRate).toBeCloseTo(250 * DEG, 2);
    const ground = plane(15);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 12;
    run(s, ground, 0.6, { ...NONE, steer: 1 });
    expect(s.edge).toBeGreaterThan(0.5);
    let prev = s.edge;
    let flat = false;
    for (let k = 0; k < 60; k++) {
      run(s, ground, DT, { ...NONE, steer: -1 });
      expect(Math.abs(s.edge - prev)).toBeLessThanOrEqual(PHYS.maxEdgeRate * DT + 1e-9);
      if (s.edge === 0) flat = true;
      expect(prev > 0 && s.edge < 0, 'the edge jumped from one side to the other without touching flat').toBe(false);
      prev = s.edge;
    }
    expect(flat).toBe(true);
    expect(s.edge).toBeLessThan(-0.5);
  });

  it('reports how fast the board slides sideways: none in a straight run or the air, plenty in a hockey stop', () => {
    const ground = plane(15);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 12;
    run(s, ground, 0.5, NONE);
    expect(s.slipSpeed).toBeLessThan(0.05);
    run(s, ground, 0.25, { ...NONE, brake: true, steer: -1 });
    expect(s.slipSpeed).toBeGreaterThan(3);
    s.vel.y += 4;
    s.pos.y += 0.05;
    s.mode = 'air';
    run(s, ground, DT, NONE);
    expect(s.slipSpeed).toBe(0);
  });

  it('a tuck on the flat only cuts the drag: it never pushes the rider along', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 3;
    let prev = speedOf(s);
    for (let k = 0; k < 240; k++) {
      run(s, ground, DT, { ...NONE, tuck: true });
      expect(speedOf(s)).toBeLessThanOrEqual(prev + 1e-9);
      prev = speedOf(s);
    }
  });

  it('the drag areas: 0.5 m^2 standing and 0.25 in a tuck on a board', () => {
    expect(BOARD_PHYS.cdaUpright).toBe(0.5);
    expect(BOARD_PHYS.cdaTuck).toBe(0.25);
  });
});

describe('scoring', () => {
  it('scores spins on a rising scale and doubles nothing for a wipeout', () => {
    expect([0, 180, 360, 540, 720].map(spinPoints)).toEqual([0, 100, 250, 450, 700]);
    const scorer = new TrickScorer();
    const call = scorer.handle({ type: 'land', clean: true, spinDeg: 360, airTime: 1, switched: false, offsetDeg: 14, grab: null, grabTime: 0, impact: 3 });
    expect(call?.trick).toBe('360');
    expect(call?.text).toMatch(/^CLEAN · 360 \+/);
    // The first landing of a name in a run is new: the new-trick bonus on top.
    expect(scorer.score).toBe(Math.round((250 + 60) * 1.5) + SCORING.newTrickBonus);
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1, spinDeg: 270 })?.text).toBe('Wipeout');
    expect(scorer.handle({ type: 'land', clean: true, spinDeg: 0, airTime: 0.1, switched: false, offsetDeg: 0, grab: null, grabTime: 0, impact: 1 })).toBeNull();
    const grabbed = scorer.handle({ type: 'land', clean: true, spinDeg: 360, airTime: 1.2, switched: false, offsetDeg: 14, grab: 'indy', grabTime: 0.6, impact: 4 });
    expect(grabbed?.trick).toBe('360 Indy');
    // The same 360 again (a repeat, whatever the grab) but a name not landed yet: the repeat factor, then the new bonus.
    expect(grabbed?.points).toBe(Math.round((250 + 72 + grabPoints(0.6)) * 1.5 * SCORING.repeatFactor) + SCORING.newTrickBonus);
    expect(grabbed?.isNew).toBe(true);
  });
});

describe('linked turns and banked touchdowns', () => {
  it('opens a tucked board into a strong arc at speed without scrubbing the run or changing switch steering', () => {
    const slope = plane(Math.atan(0.5) / DEG, 1000);
    for (const heading of [0, Math.PI]) {
      const rider = createRider(0, 1000, 0, heading);
      rider.vel.x = 25 * 2 / Math.sqrt(5);
      rider.vel.y = -25 / Math.sqrt(5);
      run(rider, slope, 1, { ...NONE, steer: 1, tuck: true });
      expect(rider.pos.z).toBeGreaterThan(4.5);
      expect(speedOf(rider)).toBeGreaterThan(25);
      expect(rider.skid).toBeLessThan(0.05);
      expect(rider.stance).toBe(heading === 0 ? 1 : -1);
      run(rider, slope, 1.5, { ...NONE, steer: -1, tuck: true });
      expect(rider.vel.z).toBeLessThan(0);
      expect(rider.mode).toBe('ground');
    }
  });

  it('rolls through flat before pivoting the other way at low speed', () => {
    const rider = createRider(0, 1000, 0, 0);
    rider.vel.x = 2;
    const slope = plane(0, 1000);
    run(rider, slope, 0.2, { ...NONE, steer: 1 });
    const heading = rider.heading;
    run(rider, slope, DT, { ...NONE, steer: -1 });
    expect(rider.heading).toBeGreaterThanOrEqual(heading);
    run(rider, slope, 0.4, { ...NONE, steer: -1 });
    expect(rider.heading).toBeLessThan(heading);
  });

  it('spots the projected direction across a bank without crediting a spin or helping manual landings', () => {
    const slope = plane(Math.atan(0.5) / DEG, 1000);
    for (const assist of ['auto', 'assisted', 'manual'] as const) {
      const rider = createRider(0, 1005, 0, Math.PI / 2);
      rider.mode = 'air';
      rider.vel.z = 11;
      rider.assist = assist;
      const events: RiderEvent[] = [];
      for (let i = 0; i < 150 && rider.mode === 'air'; i++) {
        const heading = rider.heading;
        run(rider, slope, DT, { ...NONE, assist }, events);
        expect(Math.abs(rider.heading - heading)).toBeLessThan(0.02);
      }
      const land = events.find((event) => event.type === 'land');
      expect(land).toMatchObject({ clean: assist !== 'manual', spinDeg: 0 });
      if (assist === 'manual') expect(land?.offsetDeg).toBeGreaterThan(19);
      else expect(land?.offsetDeg).toBeLessThan(1);
    }
  });
});

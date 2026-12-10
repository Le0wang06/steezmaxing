import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cameraOptions, setCameraOptions } from '../../src/camera/camera.ts';
import { Controls, quantizeSteer, readPad, shapeAxis, shapeStickX, STEER, SteerRamp, SteerSmoother, type PadAction, type TouchState } from '../../src/camera/devices.ts';
import type { InputSource } from '../../src/core/game.ts';
import { InputTape } from '../../src/gameplay/ghost.ts';
import { PHYS, type RiderInput } from '../../src/physics/physics.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import type { StartSpot } from '../../src/geospatial/startPoint.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import type { Discipline } from '../../src/core/discipline.ts';

const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };
const NO_TOUCH: TouchState = { steer: 0, tuck: false, brake: false, jump: false, grab: false };

interface FakePad {
  index: number;
  connected: boolean;
  axes: number[];
  buttons: { pressed: boolean; touched: boolean; value: number }[];
}

function pad(over: { axes?: number[]; pressed?: number[]; values?: Record<number, number> } = {}): FakePad {
  const buttons = Array.from({ length: 17 }, (_, i) => {
    const value = over.values?.[i] ?? (over.pressed?.includes(i) ? 1 : 0);
    const pressed = over.pressed?.includes(i) === true || value > 0.5;
    return { pressed, touched: pressed, value };
  });
  return { index: 0, connected: true, axes: over.axes ?? [0, 0, 0, 0], buttons };
}

class FakeKeyboard implements InputSource {
  input: RiderInput = NONE;
  read(): RiderInput {
    return this.input;
  }
}

describe('gamepad reading', () => {
  it('shapes stick axes with a dead zone, an outer dead zone and a response curve', () => {
    expect(shapeAxis(0.1)).toBe(0);
    expect(shapeAxis(-0.15)).toBe(-0);
    expect(shapeAxis(1)).toBe(1);
    expect(shapeAxis(-1)).toBe(-1);
    // Worn sticks that stop short of 1 still reach full lock.
    expect(shapeAxis(0.95)).toBe(1);
    // Half way through the live range gives a third: fine control near the centre.
    expect(shapeAxis(0.55)).toBeCloseTo(0.5 ** STEER.stickCurve, 9);
    expect(shapeAxis(Number.NaN)).toBe(0);
    // Monotonic and continuous from the dead zone out.
    let last = 0;
    for (let v = 0.15; v <= 1; v += 0.01) {
      const out = shapeAxis(v);
      expect(out).toBeGreaterThanOrEqual(last);
      expect(out - last).toBeLessThan(0.05);
      last = out;
    }
  });

  it('uses a radial dead zone: a tuck push does not change the carve and a resting stick is dead', () => {
    expect(shapeStickX(0.1, 0.1)).toBe(0);
    // Full forward with a little sideways: a gentle carve, not zero (a per-axis dead zone would kill it).
    const x = shapeStickX(0.14, -0.95);
    expect(x).toBeGreaterThan(0.1);
    expect(x).toBeLessThan(0.2);
    expect(shapeStickX(1, 0)).toBe(1);
    expect(shapeStickX(Number.NaN, 0)).toBe(0);
  });

  it('maps the standard layout: stick carves, up tucks, down brakes, A ollies, B or X grabs', () => {
    expect(readPad(pad({ axes: [1, 0] })).steer).toBe(1);
    expect(readPad(pad({ axes: [0, -0.9] }))).toMatchObject({ tuck: true, brake: false });
    expect(readPad(pad({ axes: [0, 0.9] }))).toMatchObject({ tuck: false, brake: true });
    expect(readPad(pad({ pressed: [0] })).jump).toBe(true);
    expect(readPad(pad({ pressed: [1] })).grab).toBe(true);
    expect(readPad(pad({ pressed: [2] })).grab).toBe(true);
    expect(readPad(pad()).grab).toBe(false);
  });

  it('takes the triggers for tuck and brake and lets the d-pad override the stick', () => {
    expect(readPad(pad({ values: { 7: 0.8 } })).tuck).toBe(true);
    expect(readPad(pad({ values: { 6: 0.8 } })).brake).toBe(true);
    expect(readPad(pad({ values: { 6: 0.2 } })).brake).toBe(false);
    expect(readPad(pad({ axes: [0.9, 0], pressed: [14] })).steer).toBe(-1);
    expect(readPad(pad({ pressed: [12] })).tuck).toBe(true);
  });
});

describe('Controls', () => {
  let pads: (FakePad | null)[] = [];

  beforeEach(() => {
    pads = [];
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => pads });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('merges keyboard, gamepad and touch, keyboard steering first', () => {
    const kb = new FakeKeyboard();
    const c = new Controls(kb);
    const touch = { state: { ...NO_TOUCH, steer: 0.4, brake: true } };
    c.setTouch(touch);
    for (let k = 0; k < 30; k++) c.read();
    expect(c.read()).toMatchObject({ steer: 0.4, brake: true, tuck: false });

    pads = [pad({ axes: [-1, 0], pressed: [0] })];
    c.poll(1 / 60, true);
    // The pad's A charges an ollie: the touch Brake held into the charge turns into a back flip wind-up.
    expect(c.read()).toMatchObject({ steer: -1, jump: true, brake: false, pitch: -1 });

    // W pressed while the ollie charges is a front flip wind-up; with the touch back flip held they cancel.
    kb.input = { ...NONE, steer: 1, tuck: true };
    const both = c.read();
    expect(both).toMatchObject({ steer: STEER.rampFloor, tuck: false, brake: false, jump: true });
    expect(both.pitch).toBeUndefined();
  });

  it('inverts steering when the setting is on', () => {
    const kb = new FakeKeyboard();
    kb.input = { ...NONE, steer: 1 };
    const c = new Controls(kb);
    c.invertSteer = true;
    for (let k = 0; k < 30; k++) c.read();
    expect(c.read().steer).toBe(-1);
  });

  it('coasts on a brake after the finish, whatever is held, without teaching the brake', () => {
    const kb = new FakeKeyboard();
    kb.input = { steer: 1, tuck: true, brake: false, jump: true };
    const c = new Controls(kb);
    c.coast = true;
    expect(c.read()).toEqual({ steer: 0, tuck: false, brake: true, jump: false, assist: 'assisted' });
    expect(c.used.has('brake')).toBe(false);
  });

  it('remembers which controls were used and which device was used last', () => {
    const kb = new FakeKeyboard();
    const c = new Controls(kb);
    const devices: string[] = [];
    c.onDeviceChange((d) => devices.push(d));
    const touch = { state: { ...NO_TOUCH, tuck: true } };
    c.setTouch(touch);
    c.read();
    expect(c.lastDevice).toBe('touch');
    expect([...c.used]).toEqual(['tuck']);
    touch.state = NO_TOUCH;
    kb.input = { ...NONE, steer: -1 };
    c.read();
    expect(c.lastDevice).toBe('keyboard');
    expect(c.used.has('steer')).toBe(true);
    expect(devices).toEqual(['touch', 'keyboard']);
  });

  it('fires pad actions on the press edge only: Start pauses, Y restarts, A and B work menus', () => {
    const c = new Controls(new FakeKeyboard());
    const actions: PadAction[] = [];
    c.onPadAction((a) => actions.push(a));
    pads = [pad({ pressed: [9] })];
    c.poll(1 / 60, true);
    c.poll(1 / 60, true);
    expect(actions).toEqual(['pause']);
    expect(c.lastDevice).toBe('gamepad');

    pads = [pad({ pressed: [3] })];
    c.poll(1 / 60, true);
    expect(actions).toEqual(['pause', 'restart']);

    actions.length = 0;
    pads = [pad({ pressed: [0] })];
    c.poll(1 / 60, false);
    pads = [pad({ pressed: [1] })];
    c.poll(1 / 60, false);
    expect(actions).toEqual(['confirm', 'back']);
  });

  it('repeats menu navigation while the d-pad is held', () => {
    const c = new Controls(new FakeKeyboard());
    const actions: PadAction[] = [];
    c.onPadAction((a) => actions.push(a));
    pads = [pad({ pressed: [13] })];
    c.poll(0.1, false);
    expect(actions).toEqual(['down']);
    for (let k = 0; k < 4; k++) c.poll(0.1, false);
    expect(actions).toEqual(['down']);
    c.poll(0.1, false);
    expect(actions).toEqual(['down', 'down']);
    pads = [pad()];
    c.poll(0.1, false);
    pads = [pad({ axes: [0.9, 0] })];
    c.poll(0.1, false);
    expect(actions).toEqual(['down', 'down', 'right']);
  });

  it('records every read into the input tape when one is attached', () => {
    const kb = new FakeKeyboard();
    const c = new Controls(kb);
    c.tape = new InputTape();
    kb.input = { ...NONE, steer: 0.5 };
    c.read();
    c.read();
    kb.input = { ...NONE, jump: true };
    c.read();
    expect(c.tape.length).toBe(3);
  });
});

describe('steering feel', () => {
  it('ramps a key press from the floor to full lock over rampTime', () => {
    const ramp = new SteerRamp();
    expect(ramp.next(1, SIM_DT)).toBe(STEER.rampFloor);
    let v = 0;
    const steps = Math.ceil(STEER.rampTime / SIM_DT);
    for (let k = 0; k < steps; k++) v = ramp.next(1, SIM_DT);
    expect(v).toBe(1);
    // A fraction is capped by the ramp, never raised.
    const fresh = new SteerRamp();
    expect(fresh.next(STEER.rampFloor * 0.5, SIM_DT)).toBe(STEER.rampFloor * 0.5);
    const capped = new SteerRamp();
    expect(capped.next(0.3, SIM_DT)).toBe(Math.min(0.3, STEER.rampFloor));
  });

  it('releases over releaseTime on the snow, at once in the air, and reverses through zero to the floor', () => {
    const full = (): SteerRamp => {
      const r = new SteerRamp();
      for (let k = 0; k <= Math.ceil(STEER.rampTime / SIM_DT); k++) r.next(1, SIM_DT);
      return r;
    };
    // On the snow: down a share dt / releaseTime a step, zero after releaseTime.
    const snow = full();
    const first = snow.next(0, SIM_DT);
    expect(first).toBeCloseTo(1 - SIM_DT / STEER.releaseTime, 9);
    let v = first;
    let steps = 1;
    while (v !== 0 && steps < 100) {
      v = snow.next(0, SIM_DT);
      steps++;
    }
    expect(steps).toBe(Math.ceil(STEER.releaseTime / SIM_DT - 1e-9));
    // In the air: zero at once, so a spin coasts on the physics' own momentum.
    expect(full().next(0, SIM_DT, true)).toBe(0);
    // A reversal runs down through zero and starts the other side at the floor, never jumping across.
    const rev = full();
    const seen: number[] = [];
    for (let k = 0; k < Math.ceil((STEER.releaseTime + STEER.rampTime) / SIM_DT) + 4; k++) seen.push(rev.next(-1, SIM_DT));
    for (let k = 1; k < seen.length; k++) expect(Math.abs((seen[k] as number) - (seen[k - 1] as number))).toBeLessThanOrEqual(STEER.rampFloor + SIM_DT / STEER.releaseTime + 1e-9);
    expect(seen.find((x) => x < 0)).toBe(-STEER.rampFloor);
    expect(seen[seen.length - 1]).toBe(-1);
  });

  it('smooths the touch pad and releases at once when the finger lifts', () => {
    const smooth = new SteerSmoother();
    const first = smooth.next(0.8, SIM_DT);
    expect(first).toBeGreaterThan(0.1);
    expect(first).toBeLessThan(0.8);
    let v = first;
    for (let k = 0; k < Math.round(0.25 / SIM_DT); k++) v = smooth.next(0.8, SIM_DT);
    expect(v).toBeCloseTo(0.8, 2);
    expect(smooth.next(0, SIM_DT)).toBe(0);
  });

  it('quantises steer to the tape resolution, never to -0', () => {
    expect(quantizeSteer(0.123456)).toBe(0.12);
    expect(quantizeSteer(-0.004)).toBe(0);
    expect(Object.is(quantizeSteer(-0.004), 0)).toBe(true);
    expect(quantizeSteer(7)).toBe(1);
    expect(quantizeSteer(Number.NaN)).toBe(0);
  });
});

/** A plane falling towards +x at 20 degrees. */
function slope(): Heightmap {
  const size = 401;
  const spacing = 10;
  const half = ((size - 1) * spacing) / 2;
  const tan = Math.tan((20 * Math.PI) / 180);
  const h = new Float32Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = 3000 - (i * spacing - half) * tan;
  return new Heightmap(size, spacing, h, -half, -half);
}

/** Rides straight to `speed`, then presses right for 0.4 s; returns the edge after every step of the press. */
function edgeAfterPress(discipline: Discipline, tuck: boolean, steerFor: (k: number) => number): number[] {
  const hm = slope();
  const start = { x: -1500, z: 0, y: hm.heightAt(-1500, 0), heading: 0, slopeDeg: 20, fallLine: { points: [], drop: 0, length: 0 } } satisfies StartSpot;
  const sim = new GameSim(hm, start, null);
  sim.discipline = discipline;
  sim.restart();
  for (let k = 0; k < Math.round(2 / SIM_DT); k++) sim.step({ steer: 0, tuck, brake: false, jump: false });
  const edges: number[] = [];
  for (let k = 0; k < Math.round(0.4 / SIM_DT); k++) {
    sim.step({ steer: steerFor(k), tuck, brake: false, jump: false });
    edges.push(sim.rider.edge);
  }
  return edges;
}

describe('input to edge latency', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => [] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const discipline of ['snowboard', 'ski'] as const) {
    for (const tuck of [false, true]) {
      it(`starts the carve on the first step, never ahead of a snapped key, and reaches the same full edge (${discipline}${tuck ? ', tucked' : ''})`, () => {
        const kb = new FakeKeyboard();
        kb.input = { ...NONE, steer: 1 };
        const c = new Controls(kb);
        const ramped = edgeAfterPress(discipline, tuck, () => c.read().steer);
        const snapped = edgeAfterPress(discipline, tuck, () => 1);
        // Latency: the edge moves on the step that reads the key, the first step of the press.
        expect(ramped[0]).toBeGreaterThan(0);
        expect(snapped[0]).toBeGreaterThan(0);
        // The ramp shapes the edge (the realism pass): it can only hold it back, and a held key gets the full edge.
        for (let k = 0; k < ramped.length; k++) expect(ramped[k] as number).toBeLessThanOrEqual((snapped[k] as number) + 1e-9);
        expect(ramped.at(-1)).toBeCloseTo(snapped.at(-1) as number, 9);
      });
    }
  }
});

describe('keyboard carving: a tap carves gently, a hold rolls onto the full edge', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => [] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a 0.08 s tap peaks under 40 percent of the full edge; held, the board is on its full edge within 0.4 s', () => {
    const kb = new FakeKeyboard();
    const c = new Controls(kb);
    const tapSteps = Math.round(0.08 / SIM_DT);
    const tap = edgeAfterPress('snowboard', false, (k) => {
      kb.input = { ...NONE, steer: k < tapSteps ? 1 : 0 };
      return c.read().steer;
    });
    const held = edgeAfterPress('snowboard', false, () => 1);
    expect(Math.max(...tap)).toBeLessThan(0.4 * PHYS.maxEdge);
    expect(Math.max(...tap)).toBeGreaterThan(0.1 * PHYS.maxEdge);
    expect(held.at(-1)).toBeCloseTo(PHYS.maxEdge, 6);
  });
});

describe('ghost tapes', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => [] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('replay exactly the steer the physics saw: ramped keys, smoothed touch', () => {
    const kb = new FakeKeyboard();
    const c = new Controls(kb);
    const touch = { state: { ...NO_TOUCH } };
    c.setTouch(touch);
    c.tape = new InputTape();
    const seen: number[] = [];
    for (let k = 0; k < 600; k++) {
      kb.input = { ...NONE, steer: k % 200 < 60 ? 1 : k % 200 < 90 ? -1 : 0 };
      touch.state = { ...NO_TOUCH, steer: k % 200 >= 100 ? Math.sin(k * 0.05) * 0.9 : 0 };
      seen.push(c.read().steer);
    }
    const replay = InputTape.expand(c.tape.toStored()).map((i) => i.steer);
    expect(replay).toEqual(seen);
    // There really were fractions to keep.
    expect(seen.some((v) => v !== 0 && Math.abs(v) !== 1)).toBe(true);
  });
});

describe('view switching', () => {
  let pads: (FakePad | null)[] = [];
  beforeEach(() => {
    pads = [];
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { getGamepads: () => pads });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setCameraOptions({ view: 'chase' });
  });

  it('switches on a right stick press while riding, not in the menus', () => {
    const c = new Controls(new FakeKeyboard());
    pads = [pad({ pressed: [11] })];
    c.poll(1 / 60, true);
    expect(cameraOptions().view).toBe('first');
    c.poll(1 / 60, true);
    expect(cameraOptions().view).toBe('first');
    pads = [pad()];
    c.poll(1 / 60, false);
    pads = [pad({ pressed: [11] })];
    c.poll(1 / 60, false);
    expect(cameraOptions().view).toBe('first');
  });
});

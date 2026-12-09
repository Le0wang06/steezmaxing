// Flips and grabs through the controls (agent 06): the phase 2 tricks contract, docs/INTERFACES.md "Tricks".
// Keyboard, gamepad and touch, in the air against on the snow; all six grabs; the flip wind-up; pitch
// in the ghost tape's hundredths.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls, FLIP, quantizeSteer, STEER, type TouchState } from '../../src/camera/devices.ts';
import { KeyboardInput } from '../../src/camera/input.ts';
import { noteRiderMode } from '../../src/camera/riderSeen.ts';
import type { InputSource } from '../../src/core/game.ts';
import { grabFor, type RiderInput } from '../../src/physics/physics.ts';
import { SIM_DT } from '../../src/physics/sim.ts';

const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };
const NO_TOUCH: TouchState = { steer: 0, tuck: false, brake: false, jump: false, grab: false };
const AIR = { mode: 'air' } as const;
const SNOW = { mode: 'ground' } as const;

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

/** The real KeyboardInput on a window stand-in; press and lift send key events to it. */
function keyboard(): { kb: KeyboardInput; press(code: string): void; lift(code: string): void } {
  const target = new EventTarget();
  const kb = new KeyboardInput(target as unknown as Window, () => undefined);
  kb.setEnabled(true);
  const send = (type: string, code: string): void => {
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code, repeat: false, metaKey: false, ctrlKey: false, altKey: false }));
  };
  return { kb, press: (code) => send('keydown', code), lift: (code) => send('keyup', code) };
}

let pads: FakePad[] = [];

beforeEach(() => {
  pads = [];
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { getGamepads: () => pads });
  noteRiderMode('ground');
});

afterEach(() => {
  vi.unstubAllGlobals();
  noteRiderMode('ground');
});

describe('flips on the keyboard', () => {
  it('W and S flip in the air, without tucking or braking; on the snow they tuck and brake', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyW');
    expect(c.read(AIR)).toMatchObject({ pitch: 1, tuck: false, brake: false });
    k.lift('KeyW');
    k.press('KeyS');
    expect(c.read(AIR)).toMatchObject({ pitch: -1, tuck: false, brake: false });
    k.lift('KeyS');
    c.read(SNOW);
    k.press('KeyW');
    const snowW = c.read(SNOW);
    expect(snowW).toMatchObject({ tuck: true, brake: false });
    expect(snowW.pitch).toBeUndefined();
    k.lift('KeyW');
    k.press('ArrowDown');
    const snowS = c.read(SNOW);
    expect(snowS).toMatchObject({ tuck: false, brake: true });
    expect(snowS.pitch).toBeUndefined();
  });

  it('A and D still spin in the air, together with a flip (a cork)', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyD');
    k.press('KeyS');
    let last = c.read(AIR);
    for (let i = 0; i < 30; i++) last = c.read(AIR);
    expect(last).toMatchObject({ steer: 1, pitch: -1, tuck: false, brake: false });
  });

  it('keeps a tuck held through the take-off a tuck in the air; a fresh press flips', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyW');
    expect(c.read(SNOW).tuck).toBe(true);
    // Off a kicker lip in a tuck: no surprise front flip.
    for (let i = 0; i < 20; i++) {
      const air = c.read(AIR);
      expect(air.tuck).toBe(true);
      expect(air.pitch).toBeUndefined();
    }
    k.lift('KeyW');
    c.read(AIR);
    k.press('KeyW');
    expect(c.read(AIR)).toMatchObject({ pitch: 1, tuck: false });
  });

  it('winds a flip up while the ollie charges, and keeps it through the pop', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('Space');
    c.read(SNOW);
    k.press('KeyS');
    expect(c.read(SNOW)).toMatchObject({ jump: true, pitch: -1, brake: false });
    // A tuck held when the charge starts becomes the wind-up too (the contract: W/S held while charging).
    const k2 = keyboard();
    const c2 = new Controls(k2.kb);
    k2.press('KeyW');
    expect(c2.read(SNOW)).toMatchObject({ tuck: true });
    k2.press('Space');
    expect(c2.read(SNOW)).toMatchObject({ jump: true, tuck: false, pitch: 1 });
    // Space up: the pop step is still on the snow (and the camera's mode trails a step); then the air.
    k2.lift('Space');
    expect(c2.read(SNOW)).toMatchObject({ pitch: 1, tuck: false });
    expect(c2.read(SNOW)).toMatchObject({ pitch: 1, tuck: false });
    for (let i = 0; i < 30; i++) expect(c2.read(AIR)).toMatchObject({ pitch: 1, tuck: false });
  });

  it('turns a flip held through the landing back into a tuck after landGrace', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyW');
    c.read(AIR);
    const grace = Math.floor(FLIP.landGrace / SIM_DT);
    for (let i = 0; i < grace; i++) expect(c.read(SNOW)).toMatchObject({ pitch: 1, tuck: false });
    let settled = c.read(SNOW);
    for (let i = 0; i < 3; i++) settled = c.read(SNOW);
    expect(settled).toMatchObject({ tuck: true });
    expect(settled.pitch).toBeUndefined();
  });

  it('falls back on the mode the camera last drew when the game does not pass the rider', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyW');
    expect(c.read().tuck).toBe(true);
    k.lift('KeyW');
    c.read();
    noteRiderMode('air');
    k.press('KeyW');
    expect(c.read()).toMatchObject({ pitch: 1, tuck: false });
  });
});

describe('grabs: all six reachable without fighting W and S', () => {
  const expected = {
    snowboard: { KeyJ: 'indy', KeyE: 'indy', ShiftLeft: 'indy', KeyK: 'melon', KeyL: 'method' },
    ski: { KeyJ: 'safety', KeyE: 'safety', ShiftLeft: 'safety', KeyK: 'mute', KeyL: 'tail' },
  } as const;

  for (const discipline of ['snowboard', 'ski'] as const) {
    it(`keys J, K and L give the three ${discipline} grabs, with or without a flip held`, () => {
      for (const [code, grab] of Object.entries(expected[discipline])) {
        for (const flip of [null, 'KeyW', 'KeyS'] as const) {
          const k = keyboard();
          const c = new Controls(k.kb);
          if (flip) {
            k.press(flip);
            c.read(AIR);
          }
          k.press(code);
          const input = c.read(AIR);
          expect(input.grab, `${code} ${flip}`).toBe(true);
          expect(grabFor(input, discipline), `${code} with ${flip ?? 'nothing'}`).toBe(grab);
          if (flip) expect(input.pitch).toBe(flip === 'KeyW' ? 1 : -1);
        }
      }
    });
  }

  it('picks the grab from the newest grab key held', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyJ');
    k.press('KeyL');
    expect(grabFor(c.read(AIR))).toBe('method');
    k.lift('KeyL');
    expect(grabFor(c.read(AIR))).toBe('indy');
    k.lift('KeyJ');
    expect(c.read(AIR).grab).toBe(false);
  });

  it('sends no grab selector on the snow: holding K before a jump never brakes', () => {
    const k = keyboard();
    const c = new Controls(k.kb);
    k.press('KeyK');
    expect(c.read(SNOW)).toMatchObject({ grab: true, brake: false, tuck: false });
  });

  it('gamepad: B or X indy, LB melon, RB method, on a board and on skis', () => {
    const cases: [number, string, string][] = [
      [1, 'indy', 'safety'],
      [2, 'indy', 'safety'],
      [4, 'melon', 'mute'],
      [5, 'method', 'tail'],
    ];
    for (const [button, board, ski] of cases) {
      const c = new Controls(new FakeKeyboard());
      pads = [pad({ pressed: [button] })];
      c.poll(1 / 60, true);
      const input = c.read(AIR);
      expect(grabFor(input, 'snowboard')).toBe(board);
      expect(grabFor(input, 'ski')).toBe(ski);
    }
  });

  it('touch: the Grab button sends the kind its slide picked', () => {
    for (const [kind, board] of [
      [0, 'indy'],
      [1, 'melon'],
      [2, 'method'],
    ] as const) {
      const c = new Controls(new FakeKeyboard());
      c.setTouch({ state: { ...NO_TOUCH, grab: true, grabKind: kind } });
      expect(grabFor(c.read(AIR))).toBe(board);
    }
  });
});

describe('flips on a gamepad and on touch', () => {
  it('the left stick y flips in the air, shaped like the steering; on the snow it tucks and brakes', () => {
    const c = new Controls(new FakeKeyboard());
    pads = [pad({ axes: [0, -1] })];
    c.poll(1 / 60, true);
    expect(c.read(AIR)).toMatchObject({ pitch: 1, tuck: false });
    pads = [pad({ axes: [0, 0] })];
    c.poll(1 / 60, true);
    c.read(AIR);
    pads = [pad({ axes: [0, 0.55] })];
    c.poll(1 / 60, true);
    const half = c.read(AIR);
    expect(half.pitch).toBe(-quantizeSteer(0.5 ** STEER.stickCurve));
    expect(half.brake).toBe(false);
    // Resting in the dead zone: nothing.
    pads = [pad({ axes: [0.05, 0.1] })];
    c.poll(1 / 60, true);
    expect(c.read(AIR).pitch).toBeUndefined();
    // On the snow the same stick tucks.
    const g = new Controls(new FakeKeyboard());
    pads = [pad({ axes: [0, -1] })];
    g.poll(1 / 60, true);
    const snow = g.read(SNOW);
    expect(snow).toMatchObject({ tuck: true });
    expect(snow.pitch).toBeUndefined();
  });

  it('a diagonal stick spins and flips at once (a cork); the triggers still tuck in the air', () => {
    const c = new Controls(new FakeKeyboard());
    pads = [pad({ axes: [0.7, 0.7], values: { 7: 1 } })];
    c.poll(1 / 60, true);
    const input = c.read(AIR);
    expect(input.steer).toBeGreaterThan(0.5);
    expect(input.pitch).toBeLessThan(-0.5);
    expect(input.tuck).toBe(true);
  });

  it('touch: Tuck and Brake flip in the air and say so; the Ollie slide winds a flip up', () => {
    const shown: boolean[] = [];
    const touch: { state: TouchState; showFlip(on: boolean): void } = { state: { ...NO_TOUCH }, showFlip: (on) => shown.push(on) };
    const c = new Controls(new FakeKeyboard());
    c.setTouch(touch);
    c.read(SNOW);
    c.read(AIR);
    expect(shown).toEqual([false, true]);
    touch.state = { ...NO_TOUCH, tuck: true };
    expect(c.read(AIR)).toMatchObject({ pitch: 1, tuck: false });
    touch.state = { ...NO_TOUCH, brake: true };
    expect(c.read(AIR)).toMatchObject({ pitch: -1, brake: false });
    touch.state = { ...NO_TOUCH };
    c.read(SNOW);
    expect(shown[shown.length - 1]).toBe(false);
    // Hold Ollie and slide down: a back flip winds up while it charges; the slide alone does nothing in the air.
    touch.state = { ...NO_TOUCH, jump: true, pitch: -1 };
    expect(c.read(SNOW)).toMatchObject({ jump: true, pitch: -1 });
    expect(c.read(AIR).pitch).toBeUndefined();
  });
});

describe('pitch in the ghost tape resolution', () => {
  it('reaches the physics rounded to hundredths, never -0, from every source', () => {
    const c = new Controls(new FakeKeyboard());
    const touch = { state: { ...NO_TOUCH } };
    c.setTouch(touch);
    const seen: number[] = [];
    for (let k = 0; k < 400; k++) {
      // A stick sweeping through every tilt, and an odd touch wind-up value.
      pads = [pad({ axes: [0.3 * Math.sin(k * 0.11), Math.sin(k * 0.037)], pressed: k % 50 < 10 ? [0] : [] })];
      touch.state = { ...NO_TOUCH, jump: k % 50 < 10, pitch: k % 50 < 10 ? 0.123456 : 0 };
      c.poll(1 / 60, true);
      const p = c.read(k % 50 < 10 ? SNOW : AIR).pitch;
      if (p !== undefined) seen.push(p);
    }
    expect(seen.length).toBeGreaterThan(100);
    for (const p of seen) {
      expect(Math.round(p * 100) / 100).toBe(p);
      expect(Object.is(p, -0)).toBe(false);
      expect(p).not.toBe(0);
      expect(Math.abs(p)).toBeLessThanOrEqual(1);
    }
    // There really were fractions to round.
    expect(seen.some((p) => Math.abs(p) !== 1)).toBe(true);
  });
});

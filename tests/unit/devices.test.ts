import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls, readPad, shapeAxis, type PadAction, type TouchState } from '../../src/camera/devices.ts';
import type { InputSource } from '../../src/core/game.ts';
import { InputTape } from '../../src/gameplay/ghost.ts';
import type { RiderInput } from '../../src/physics/physics.ts';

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
  it('shapes stick axes with a deadzone and full tilt at the edge', () => {
    expect(shapeAxis(0.1)).toBe(0);
    expect(shapeAxis(-0.18)).toBe(0);
    expect(shapeAxis(1)).toBe(1);
    expect(shapeAxis(-1)).toBe(-1);
    expect(shapeAxis(0.59)).toBeCloseTo(0.5, 2);
    expect(shapeAxis(Number.NaN)).toBe(0);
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
    expect(c.read()).toMatchObject({ steer: 0.4, brake: true, tuck: false });

    pads = [pad({ axes: [-1, 0], pressed: [0] })];
    c.poll(1 / 60, true);
    expect(c.read()).toMatchObject({ steer: -1, jump: true, brake: true });

    kb.input = { ...NONE, steer: 1, tuck: true };
    expect(c.read()).toMatchObject({ steer: 1, tuck: true, jump: true });
  });

  it('inverts steering when the setting is on', () => {
    const kb = new FakeKeyboard();
    kb.input = { ...NONE, steer: 0.6 };
    const c = new Controls(kb);
    c.invertSteer = true;
    expect(c.read().steer).toBeCloseTo(-0.6);
  });

  it('coasts on a brake after the finish, whatever is held, without teaching the brake', () => {
    const kb = new FakeKeyboard();
    kb.input = { steer: 1, tuck: true, brake: false, jump: true };
    const c = new Controls(kb);
    c.coast = true;
    expect(c.read()).toEqual({ steer: 0, tuck: false, brake: true, jump: false });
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

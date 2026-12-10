// Flips, corks and air control (the phase 2 tricks contract, docs/INTERFACES.md "Tricks"): the take-off sets the
// angular momentum, pulling in keeps it and turns faster, landings need the board upright to the slope after whole
// turns, and the realism setting scales what the air can add.

import { describe, expect, it } from 'vitest';
import {
  BOARD_PHYS,
  DEFAULT_TUNING,
  PHYS,
  REALISM_ENDS,
  SKI_PHYS,
  bodyUp,
  createRider,
  inertiaGain,
  setAirTilt,
  signedHalfTurnsDeg,
  stepRider,
  tuningFor,
  underRotated,
  uprightErrorDeg,
  type Ground,
  type RiderEvent,
  type RiderInput,
  type RiderState,
  type Tuning,
} from '../../src/physics/physics.ts';
import { Autopilot, flipCoast, flipTrickFor, DOUBLE_FLIP, FLIP_TRICKS } from '../../src/physics/autopilot.ts';
import { placeKickers, type Kicker } from '../../src/environment/kickers.ts';
import type { Discipline } from '../../src/core/discipline.ts';
import { buildCourse } from '../../src/gameplay/course.ts';
import { startAt } from '../../src/geospatial/startSearch.ts';
import { GameSim } from '../../src/physics/sim.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';

const DT = 1 / 120;
const DEG = Math.PI / 180;
const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false, pitch: 0 };
/** The open-inertia momentum cap: what a full wind-up throws at a full pop. */
const CAP = PHYS.flipRate / BOARD_PHYS.flipInertiaRatio;

function plane(deg: number, h0 = 5000): Ground {
  const t = Math.tan(deg * DEG);
  const len = Math.hypot(t, 1);
  return {
    heightAt: (x) => h0 - x * t,
    normalAt: (_x, _z, out) => {
      out.x = t / len;
      out.y = 1 / len;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

/** A rider at 10 m/s on a `deg` plane, thrown off it at `pop` m/s along the normal with flip momentum `flipRate` (open). */
function launched(deg: number, pop: number, flipRate: number, discipline: 'snowboard' | 'ski' = 'snowboard'): { s: RiderState; ground: Ground } {
  const ground = plane(deg);
  const s = createRider(0, ground.heightAt(0, 0), 0, 0, discipline);
  s.vel.x = 10 * Math.cos(deg * DEG);
  s.vel.y = -10 * Math.sin(deg * DEG);
  s.vel.x += Math.sin(deg * DEG) * pop;
  s.vel.y += Math.cos(deg * DEG) * pop;
  s.pos.y += 0.01;
  s.mode = 'air';
  s.flipRate = flipRate;
  return { s, ground };
}

/** Flies until the rider is back on the snow (or 6 s); `input(s)` is read every step. Returns the last land or crash event. */
function fly(s: RiderState, ground: Ground, input: (s: RiderState) => RiderInput, tuning: Tuning = DEFAULT_TUNING): RiderEvent | undefined {
  const events: RiderEvent[] = [];
  for (let k = 0; k < 720 && s.mode === 'air'; k++) stepRider(s, input(s), ground, DT, events, tuning);
  return events.filter((e) => e.type === 'land' || e.type === 'crash').at(-1);
}

/** Grab (pull in) until the flip has turned `releaseDeg` (signed the way it turns), then open up. */
function grabUntil(releaseDeg: number, extra: Partial<RiderInput> = {}): (s: RiderState) => RiderInput {
  return (s) => ({ ...NONE, ...extra, grab: Math.abs(s.flip) < Math.abs(releaseDeg) * DEG });
}

/** The land events of every release point from 30 to 720 degrees, 5 degrees apart. */
function sweep(make: () => { s: RiderState; ground: Ground }, input: (releaseDeg: number) => (s: RiderState) => RiderInput, tuning: Tuning = DEFAULT_TUNING): RiderEvent[] {
  const out: RiderEvent[] = [];
  for (let rel = 30; rel <= 720; rel += 5) {
    const { s, ground } = make();
    const e = fly(s, ground, input(rel), tuning);
    if (e) out.push(e);
  }
  return out;
}

const cleanFlips = (events: RiderEvent[], flipDeg: number): RiderEvent[] => events.filter((e) => e.type === 'land' && e.clean && e.flipDeg === flipDeg);

describe('flips: momentum, inertia and the air tilt', () => {
  it('a tight rotation is faster than an open one by the inertia ratio, with the angular momentum kept', () => {
    // A slow flip, under PHYS.flipSettleShare of the cap: let go, nothing tucks it in for the rider.
    const SLOW = 0.45 * CAP;
    const a = launched(25, 6, -SLOW);
    const b = launched(25, 6, -SLOW);
    const events: RiderEvent[] = [];
    for (let k = 0; k < 72; k++) {
      stepRider(a.s, { ...NONE, grab: true }, a.ground, DT, events);
      stepRider(b.s, NONE, b.ground, DT, events);
    }
    expect(b.s.flipRate).toBeCloseTo(-SLOW, 9);
    expect(a.s.tight).toBeGreaterThan(0.99);
    expect(a.s.flipRate / b.s.flipRate).toBeCloseTo(inertiaGain(a.s.tight, BOARD_PHYS.flipInertiaRatio), 9);
    expect(a.s.flipRate / b.s.flipRate).toBeCloseTo(BOARD_PHYS.flipInertiaRatio, 1);
    // Opening up again gives the open rate back: the momentum was never lost.
    for (let k = 0; k < 60; k++) stepRider(a.s, NONE, a.ground, DT, events);
    expect(a.s.mode).toBe('air');
    expect(a.s.flipRate / inertiaGain(a.s.tight, BOARD_PHYS.flipInertiaRatio)).toBeCloseTo(-SLOW, 9);
    expect(a.s.flipRate).toBeCloseTo(-SLOW, 1);
    // Pulled right in, the fastest flip is PHYS.flipRate: a back flip in about 0.83 s.
    expect((2 * Math.PI) / PHYS.flipRate).toBeGreaterThan(0.8);
    expect((2 * Math.PI) / PHYS.flipRate).toBeLessThan(0.9);
    expect(inertiaGain(0, 2.35)).toBe(1);
    expect(inertiaGain(1, 2.35)).toBeCloseTo(2.35, 9);
  });

  it('the air tilt carries the body somersault and cartwheel: about the board length on a board, the ski width on skis', () => {
    const up = { x: 0, y: 0, z: 0 };
    const tilted = (discipline: 'snowboard' | 'ski', flipDeg: number, rollDeg: number, heading = 0): RiderState => {
      const s = createRider(0, 0, 0, heading, discipline);
      s.flip = flipDeg * DEG;
      s.roll = rollDeg * DEG;
      setAirTilt(s);
      return s;
    };
    // Board, heading 0 (the nose is +x, the toe edge and the rider's chest +z). A quarter front flip takes the head
    // over the toe edge: a somersault about the board's length, which stays level.
    bodyUp(tilted('snowboard', 90, 0), up);
    expect(up.z).toBeCloseTo(1, 9);
    expect(up.y).toBeCloseTo(0, 9);
    expect(tilted('snowboard', 90, 0).airTilt.x).toBeCloseTo(Math.sin(45 * DEG), 9);
    // A quarter roll + (a tamedog) drops the nose: the board turns about its width and the head goes over the nose.
    bodyUp(tilted('snowboard', 0, 90), up);
    expect(up.x).toBeCloseTo(1, 9);
    // Skis, heading 0 (the tips are +x, the rider's right +z). A quarter front flip takes the head over the tips.
    bodyUp(tilted('ski', 90, 0), up);
    expect(up.x).toBeCloseTo(1, 9);
    expect(tilted('ski', 90, 0).airTilt.z).toBeCloseTo(-Math.sin(45 * DEG), 9);
    // A quarter roll + is a side flip to the right.
    bodyUp(tilted('ski', 0, 90), up);
    expect(up.z).toBeCloseTo(1, 9);
    // The yaw turns it all: heading +90 degrees points the board's toe edge at -x.
    bodyUp(tilted('snowboard', 90, 0, Math.PI / 2), up);
    expect(up.x).toBeCloseTo(-1, 9);
    // Untilted is exactly identity on both.
    expect(tilted('snowboard', 0, 0).airTilt).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(tilted('ski', 0, 0).airTilt).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(signedHalfTurnsDeg(-2 * Math.PI - 0.2)).toBe(-360);
    expect(signedHalfTurnsDeg(0.1)).toBe(0);
  });

  it('a wind-up on the ground: pitch held while charging winds a flip up, and the pop throws it', () => {
    const ground = plane(0);
    const s = createRider(0, ground.heightAt(0, 0), 0, 0);
    s.vel.x = 8;
    const events: RiderEvent[] = [];
    // Pitch alone on the snow does nothing.
    for (let k = 0; k < 30; k++) stepRider(s, { ...NONE, pitch: -1 }, ground, DT, events);
    expect(s.flipWindup).toBe(0);
    for (let k = 0; k < 72; k++) stepRider(s, { ...NONE, jump: true, pitch: -1 }, ground, DT, events);
    expect(s.flipWindup).toBeCloseTo(-1, 9);
    expect(s.charge).toBe(1);
    stepRider(s, NONE, ground, DT, events);
    expect(s.mode).toBe('air');
    // A full charge throws the whole wind-up: the momentum cap, open. Flat snow adds no lip rotation.
    expect(s.flipRate).toBeCloseTo(-CAP * PHYS.flipWindupShare, 6);
    expect(s.flipWindup).toBe(0);
    // A tap throws 0.7 of what was wound up by then.
    const tap = createRider(0, ground.heightAt(0, 0), 0, 0);
    tap.vel.x = 8;
    for (let k = 0; k < 12; k++) stepRider(tap, { ...NONE, jump: true, pitch: 1 }, ground, DT, events);
    const wound = tap.flipWindup;
    const charge = tap.charge;
    stepRider(tap, NONE, ground, DT, events);
    expect(tap.flipRate).toBeCloseTo(wound * CAP * (0.7 + 0.3 * charge), 6);
    expect(tap.flipRate).toBeGreaterThan(0);
  });

  it('the lip: a ramp curling up throws skis into a back flip, and a board (sideways) mostly into the legs', () => {
    // A ramp that curls up: its pitch steepens by 0.08 rad per metre towards the lip at x = 0, then falls away.
    const curl = 0.08;
    const lipDeg = 20;
    const ground: Ground = {
      heightAt: (x) => (x < 0 ? Math.tan(lipDeg * DEG + curl * x) * 0 + rampY(x) : -5 - x * 0.6),
      normalAt: (x, _z, out) => {
        const a = x < 0 ? lipDeg * DEG + curl * x : -Math.atan(0.6);
        out.x = -Math.sin(a);
        out.y = Math.cos(a);
        out.z = 0;
        return out;
      },
      inBounds: () => true,
    };
    function rampY(x: number): number {
      // Integral of tan(lip + curl x) from 0 to x, so heights and normals agree.
      return (-Math.log(Math.cos(lipDeg * DEG + curl * x)) + Math.log(Math.cos(lipDeg * DEG))) / curl;
    }
    const takeoff = (tuning: Tuning, discipline: 'snowboard' | 'ski'): RiderState => {
      const s = createRider(-3, ground.heightAt(-3, 0), 0, 0, discipline);
      s.vel.x = 15;
      s.vel.y = 15 * Math.tan(lipDeg * DEG - curl * 3);
      const events: RiderEvent[] = [];
      for (let k = 0; k < 120 && s.mode === 'ground'; k++) stepRider(s, NONE, ground, DT, events, tuning);
      expect(s.mode).toBe('air');
      return s;
    };
    const take = (tuning: Tuning): number => takeoff(tuning, 'ski').flipRate;
    const def = take(DEFAULT_TUNING);
    // On skis, about the speed times the curl, times the share: the tips up is a back flip (negative).
    expect(def).toBeLessThan(0);
    expect(def / -(14.3 * curl * DEFAULT_TUNING.lipShare)).toBeGreaterThan(0.8);
    expect(def / -(14.3 * curl * DEFAULT_TUNING.lipShare)).toBeLessThan(1.2);
    expect(Math.abs(take(tuningFor(1)))).toBeGreaterThan(Math.abs(def));
    expect(Math.abs(take(tuningFor(0)))).toBeLessThan(Math.abs(def));
    // A board crosses the same lip sideways to the body: the nose-up curl is a cartwheel (a wildcat, negative roll),
    // and the legs soak up all but lipCartwheelShare of it. A straight lip throws no somersault.
    const board = takeoff(DEFAULT_TUNING, 'snowboard');
    expect(board.flipRate).toBeCloseTo(0, 9);
    expect(board.rollRate / (def * PHYS.lipCartwheelShare)).toBeGreaterThan(0.95);
    expect(board.rollRate / (def * PHYS.lipCartwheelShare)).toBeLessThan(1.05);
  });
});

describe('flips: landings', () => {
  it('a back flip lands clean: one inversion, flipDeg -360, upright to the slope', () => {
    const events = sweep(() => launched(25, 6, -CAP), (rel) => grabUntil(rel));
    const clean = cleanFlips(events, -360);
    expect(clean.length).toBeGreaterThan(0);
    expect(clean[0]).toMatchObject({ type: 'land', inversions: 1, offAxis: false, rollDeg: 0, spinSignedDeg: 0 });
    // A front flip the same way.
    expect(cleanFlips(sweep(() => launched(25, 6, CAP), (rel) => grabUntil(rel)), 360).length).toBeGreaterThan(0);
    // On skis too.
    expect(cleanFlips(sweep(() => launched(25, 6, -PHYS.flipRate / SKI_PHYS.flipInertiaRatio, 'ski'), (rel) => grabUntil(rel)), -360).length).toBeGreaterThan(0);
  });

  it('under-rotated is a crash: short of upright, or the head into the snow upside down', () => {
    // A slow flip open the whole way (too slow for the rider to tuck it round): 100 degrees in at take-off, and about
    // 1.4 s at under half the open rate is about 120 more, well short.
    const { s, ground } = launched(25, 6, -0.45 * CAP);
    s.flip = -100 * DEG;
    setAirTilt(s);
    const e = fly(s, ground, () => NONE);
    expect(e).toMatchObject({ type: 'crash', reason: 'under-rotated' });
    if (e?.type === 'crash') expect(e.flipDeg).toBeLessThan(0);
    // No grab sweep that releases early lands a whole flip: every landing is a crash or a whole turn.
    for (const ev of sweep(() => launched(25, 6, -CAP), (rel) => grabUntil(rel))) {
      if (ev.type === 'land') expect(Math.abs(ev.flipDeg ?? 0) % 360).toBe(0);
    }
    // A quarter turn back and a little more, stopped there: the board comes down 100 degrees off the slope, past
    // what the default's assist can bring inside its crash tolerance (70 + 26.5 degrees).
    const q = launched(25, 6, 0);
    q.s.flip = -100 * DEG;
    setAirTilt(q.s);
    expect(fly(q.s, q.ground, () => NONE)).toMatchObject({ type: 'crash', reason: 'misaligned' });
    // Upside down at touchdown: the head reaches the snow first.
    const h = launched(25, 6, 0);
    h.s.flip = Math.PI;
    setAirTilt(h.s);
    const he = fly(h.s, h.ground, () => NONE);
    expect(he).toMatchObject({ type: 'crash', reason: 'under-rotated', flipDeg: 180 });
    // It went down with its head a metre and a half above where the feet would have touched: earlier than the board.
    expect(h.s.mode).toBe('crashed');
    expect(h.s.airTilt).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(h.s.flip).toBe(0);
  });

  it('over-rotated is a crash too, but not an under-rotation; the reason tells them apart', () => {
    // A whole back flip and 100 degrees more, no longer turning: too far for the assist to save (it only eases
    // what it can bring inside the crash tolerance).
    const { s, ground } = launched(25, 6, 0);
    s.pos.y += 0.5;
    s.flip = -(460 * DEG);
    setAirTilt(s);
    // (It counts as the nearest half turn: 540.)
    expect(fly(s, ground, () => NONE)).toMatchObject({ type: 'crash', reason: 'misaligned', flipDeg: -540 });
    expect(underRotated(-300 * DEG)).toBe(true);
    expect(underRotated(-400 * DEG)).toBe(false);
    expect(underRotated(-180 * DEG)).toBe(true);
    expect(underRotated(40 * DEG)).toBe(false);
    expect(underRotated(2 * Math.PI)).toBe(false);
  });

  it('the land event carries the stance at take-off, and off-axis only when the spin and flip ran together', () => {
    // A spin first (thrown at the take-off), checked with the opposite steer so it stops on the half turn, then a back flip (arcade, where the air can start a flip): both past a half turn, but one
    // after the other, so not off-axis. A spin left turning slowly under the flip would count.
    const arcade = tuningFor(0);
    const sequential: RiderEvent[] = [];
    for (let thrown = 4; thrown <= 8; thrown += 0.5) {
      const events = sweep(
        () => {
          const l = launched(30, 10, 0);
          l.s.spinRate = thrown;
          return l;
        },
        (rel) => {
          let flipping = false;
          let checking = false;
          return (s) => {
            // Check it so it stops on the half turn (a spin at w stops in w^2 / 2a of yaw), where nothing settles it again.
            const accel = PHYS.spinAirAccel * arcade.airControl;
            if (s.spin + (s.spinRate * s.spinRate) / (2 * accel) >= Math.PI) checking = true;
            // Stopped below the settle's threshold, so nothing in the air turns it again.
            if (checking && Math.abs(s.spinRate) < PHYS.settleMinRate * 0.8) flipping = true;
            const pull = flipping && Math.abs(s.flip) < rel * DEG;
            return { ...NONE, steer: checking && !flipping ? -1 : 0, pitch: pull ? -1 : 0, grab: pull };
          };
        },
        arcade,
      );
      sequential.push(...events.filter((e) => e.type === 'land' && e.flipDeg === -360 && e.spinDeg >= 180));
    }
    expect(sequential.length).toBeGreaterThan(0);
    for (const e of sequential) expect(e).toMatchObject({ offAxis: false, takeoffStance: 1 });
    // Riding switch at take-off.
    const { s, ground } = launched(25, 6, 0);
    s.heading = Math.PI;
    s.takeoffStance = -1;
    expect(fly(s, ground, () => NONE)).toMatchObject({ type: 'land', takeoffStance: -1, switched: false });
  });

  it('a double back flip: two inversions in about 2 s of air', () => {
    const events = sweep(() => launched(30, 8.6, -CAP), (rel) => grabUntil(rel));
    const clean = cleanFlips(events, -720);
    expect(clean.length).toBeGreaterThan(0);
    const e = clean[0];
    expect(e).toMatchObject({ type: 'land', inversions: 2 });
    if (e?.type === 'land') {
      expect(e.airTime).toBeGreaterThan(1.8);
      expect(e.airTime).toBeLessThan(2.3);
    }
  });

  it('a cork 720 lands off-axis with one inversion: a back flip and two spins together', () => {
    // Both rotations are set at the take-off: the flip wound up fully, the spin thrown at `thrown` rad/s; the grab pulls
    // both in, and is let go to land.
    const found: RiderEvent[] = [];
    for (let thrown = 5; thrown <= PHYS.spinRate / PHYS.spinInertiaRatio + 1e-9 && found.length === 0; thrown += 0.25) {
      const events = sweep(
        () => {
          const l = launched(25, 6.5, -CAP);
          l.s.spinRate = thrown;
          return l;
        },
        (rel) => (s) => ({ ...NONE, grab: Math.abs(s.flip) < rel * DEG && s.airTime > 0.25 }),
      );
      found.push(...events.filter((e) => e.type === 'land' && e.clean && e.flipDeg === -360 && e.spinDeg === 720));
    }
    expect(found.length).toBeGreaterThan(0);
    // Spinning to the right (the heading rises) riding forwards is a backside spin for a regular rider: negative.
    expect(found[0]).toMatchObject({ type: 'land', offAxis: true, inversions: 1, spinSignedDeg: -720, switched: false });
  });

  it('the realism setting: arcade starts a flip in the air from nothing, realistic needs the take-off', () => {
    const fromNothing = (tuning: Tuning): RiderEvent[] => sweep(() => launched(25, 6, 0), (rel) => (s) => ({ ...NONE, pitch: -1, grab: Math.abs(s.flip) < rel * DEG }), tuning);
    expect(cleanFlips(fromNothing(tuningFor(0)), -360).length).toBeGreaterThan(0);
    expect(cleanFlips(fromNothing(tuningFor(1)), -360).length).toBe(0);
    // In-air torque: the same pitch held for half a second adds three times as much at arcade as at realistic.
    const added = (r: number): number => {
      const { s, ground } = launched(25, 6, 0);
      const events: RiderEvent[] = [];
      for (let k = 0; k < 60; k++) stepRider(s, { ...NONE, pitch: -1 }, ground, DT, events, tuningFor(r));
      return Math.abs(s.flipRate / inertiaGain(s.tight, BOARD_PHYS.flipInertiaRatio));
    };
    expect(added(0) / added(1)).toBeCloseTo(3, 6);
    expect(added(0.5)).toBeCloseTo(PHYS.flipAirAccel * 0.5, 6);
    // The tolerances follow the realism, as the spin ones do.
    expect(tuningFor(0).uprightCleanDeg).toBeGreaterThan(tuningFor(0.5).uprightCleanDeg);
    expect(tuningFor(0.5).uprightCleanDeg).toBeGreaterThan(tuningFor(1).uprightCleanDeg);
    expect(tuningFor(1).uprightCrashDeg).toBe(tuningFor(1).uprightCleanDeg + REALISM_ENDS.realistic.uprightCrashMarginDeg);
  });

  it('the landing assist eases the last few degrees, more at arcade', () => {
    // Coming down a whole back flip and 15 degrees short, no longer turning.
    const residual = (r: number): RiderEvent | undefined => {
      const { s, ground } = launched(25, 6, 0);
      s.pos.y += 0.5;
      s.flip = -(345 * DEG);
      setAirTilt(s);
      return fly(s, ground, () => NONE, tuningFor(r));
    };
    // Arcade eases up to 45 degrees: it lands square. Realistic only 8: the 7 left over still lands (inside 20).
    const arcade = residual(0);
    const real = residual(1);
    expect(arcade).toMatchObject({ type: 'land', clean: true, flipDeg: -360 });
    expect(real).toMatchObject({ type: 'land', flipDeg: -360 });
    // Measured on the way down: how much of the 15 degrees is left at touchdown.
    const left = (r: number): number => {
      const { s, ground } = launched(25, 6, 0);
      s.pos.y += 0.5;
      s.flip = -(345 * DEG);
      setAirTilt(s);
      const events: RiderEvent[] = [];
      let last = s.flip;
      while (s.mode === 'air') {
        last = s.flip;
        stepRider(s, NONE, ground, DT, events, tuningFor(r));
      }
      return Math.abs(last + 2 * Math.PI) / DEG;
    };
    expect(left(0)).toBeLessThan(1);
    expect(left(1)).toBeGreaterThan(6);
    expect(left(1)).toBeLessThan(7.5);
  });

  it('measures upright against the arc from gravity to the slope: a level body on a steep landing is upright', () => {
    const n = { x: Math.sin(35 * DEG), y: Math.cos(35 * DEG), z: 0 };
    expect(uprightErrorDeg({ x: 0, y: 1, z: 0 }, n)).toBeCloseTo(0, 6);
    expect(uprightErrorDeg(n, n)).toBeCloseTo(0, 6);
    // Nose down 20 (the head forward), between the two: 0. Nose up 20: 20 off the upright end.
    expect(uprightErrorDeg({ x: Math.sin(20 * DEG), y: Math.cos(20 * DEG), z: 0 }, n)).toBeCloseTo(0, 6);
    expect(uprightErrorDeg({ x: -Math.sin(20 * DEG), y: Math.cos(20 * DEG), z: 0 }, n)).toBeCloseTo(20, 6);
    // Tipped 10 degrees sideways from the arc's middle.
    const mid = 17.5 * DEG;
    expect(uprightErrorDeg({ x: Math.sin(mid) * Math.cos(10 * DEG), y: Math.cos(mid) * Math.cos(10 * DEG), z: Math.sin(10 * DEG) }, n)).toBeCloseTo(10, 6);
    // Flat ground: the angle to straight up.
    expect(uprightErrorDeg({ x: 0, y: Math.cos(30 * DEG), z: Math.sin(30 * DEG) }, { x: 0, y: 1, z: 0 })).toBeCloseTo(30, 6);
  });

  it('a ramp still rising under a rider who left it a step early is ridden to the lip, not landed on', () => {
    // An 8 degree ramp; the rider is just off it, rising at 5 degrees (0.8 m/s into it): the ramp catches the feet
    // within a step or two.
    const ramp = plane(-8, 100);
    const s = createRider(0, 100.004, 0, 0);
    s.mode = 'air';
    s.airTime = 0.01;
    s.vel.x = 15 * Math.cos(5 * DEG);
    s.vel.y = 15 * Math.sin(5 * DEG);
    const events: RiderEvent[] = [];
    for (let k = 0; k < 4; k++) stepRider(s, NONE, ramp, DT, events);
    expect(events.filter((e) => e.type === 'land' || e.type === 'crash')).toEqual([]);
    expect(s.mode).toBe('air');
    // Lifted onto the ramp and turned along it, as a rider still on it would be.
    expect(s.pos.y).toBeCloseTo(ramp.heightAt(s.pos.x, 0), 9);
    expect(Math.atan2(s.vel.y, s.vel.x) / DEG).toBeCloseTo(8, 6);
    // Coming down into the snow faster than the legs ride (a real landing), it lands, however soon after take-off.
    const fast = createRider(0, 100.004, 0, 0);
    fast.mode = 'air';
    fast.airTime = 0.01;
    fast.vel.x = 15;
    fast.vel.y = -2;
    const landed: RiderEvent[] = [];
    for (let k = 0; k < 4 && fast.mode === 'air'; k++) stepRider(fast, NONE, plane(0, 100), DT, landed);
    expect(landed.at(-1)).toMatchObject({ type: 'land' });
  });

  it('touches down where the rotated board meets the snow, under the pivot', () => {
    // Flat snow, falling straight down with the body tipped 20 degrees forward over the toe edge (a board's front
    // flip short of upright).
    const ground = plane(0, 100);
    const s = createRider(0, 101, 0, 0);
    s.mode = 'air';
    s.vel.y = -3;
    s.flip = 20 * DEG;
    setAirTilt(s);
    const events: RiderEvent[] = [];
    // Without the landing assist, which would ease the 20 degrees down.
    const noAssist: Tuning = { ...DEFAULT_TUNING, landAssistDeg: 0 };
    for (let k = 0; k < 240 && s.mode === 'air'; k++) stepRider(s, NONE, ground, DT, events, noAssist);
    // The board hangs comHeight down the tipped body from the pivot: out on the heel side, and it meets the snow
    // before the feet would have (they would still be comHeight (1 - cos 20) above it).
    expect(s.pos.z).toBeCloseTo(-PHYS.comHeight * Math.sin(20 * DEG), 6);
    expect(s.pos.x).toBeCloseTo(0, 9);
    expect(s.pos.y).toBe(100);
    expect(events.at(-1)).toMatchObject({ type: 'land', clean: true, flipDeg: 0 });
  });
});

describe('flips: the autopilot', () => {
  const kicker = (index: number): Kicker => ({ index, x: 0, z: 0, y: 0, dirX: 1, dirZ: 0, s: 0, rampLen: 9, height: 1, tailLen: 38, halfWidth: 5, approachDeg: 0, landingDeg: 0, tier: 0 });

  it('picks a flip the air allows: none under a second, singles and corks after, a double from about 2 s', () => {
    expect(flipTrickFor(kicker(0), 0.8, 'snowboard')).toBeNull();
    expect(flipTrickFor(kicker(0), 1.05, 'snowboard')?.spinDeg).toBe(0);
    expect(flipTrickFor(kicker(0), 2.1, 'ski')).toBe(DOUBLE_FLIP);
    // A cork needs 1.45 s: the take-off's spin momentum cap carries 720 degrees in about that.
    expect(flipTrickFor(kicker(2), 1.4, 'snowboard')?.spinDeg).toBe(0);
    const names = new Set([0, 1, 2, 3, 4, 5].map((i) => flipTrickFor(kicker(i), 1.5, 'snowboard')?.name));
    expect(names).toEqual(new Set(FLIP_TRICKS.snowboard.map((t) => t.name)));
    const skis = new Set([0, 1, 2, 3, 4, 5].map((i) => flipTrickFor(kicker(i), 1.5, 'ski')?.name));
    expect(skis).toEqual(new Set(['backflip', 'misty 720', 'cork 720']));
  });

  it('predicts the flip still to come as the physics turns it', () => {
    const { s, ground } = launched(25, 6, -CAP);
    s.tight = 0.3;
    s.flipRate = -CAP * inertiaGain(0.3, BOARD_PHYS.flipInertiaRatio);
    const predicted = flipCoast(-CAP, 0.3, 1, 0.8, 0.3, BOARD_PHYS.flipInertiaRatio);
    const f0 = s.flip;
    const events: RiderEvent[] = [];
    for (let k = 0; k < 96; k++) stepRider(s, { ...NONE, grab: k < 60 }, ground, DT, events);
    expect((s.flip - f0) / predicted).toBeGreaterThan(0.97);
    expect((s.flip - f0) / predicted).toBeLessThan(1.03);
  });

  /** The hillside tests/unit/kickers.test.ts lays its course on (tools/physics/flip-log.ts rides it too). */
  function hillside(slopeDeg: number): Heightmap {
    const size = 641;
    const spacing = 13;
    const h = new Float32Array(size * size);
    const c = (size - 1) / 2;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const x = (i - c) * spacing;
        const z = (j - c) * spacing;
        h[j * size + i] = 2800 - x * Math.tan(slopeDeg * DEG) + 30 * Math.sin(x / 520) * Math.cos(z / 700) + 2 * Math.sin(x / 90);
      }
    }
    return new Heightmap(size, spacing, h);
  }

  /** Every kicker air of an autopilot race down the hillside: the land or crash event each one ended in. */
  function kickerAirs(slopeDeg: number, discipline: Discipline): RiderEvent[] {
    const hm = hillside(slopeDeg);
    const start = startAt(hm, -3600, 0);
    const course = buildCourse(start.fallLine.points);
    if (!course) throw new Error('no course');
    const set = placeKickers(course, hm);
    const sim = new GameSim(hm, start, null);
    sim.discipline = discipline;
    sim.setKickers(set);
    sim.restart();
    const pilot = new Autopilot();
    pilot.tuning = sim.tuning;
    pilot.setCourse(course, set);
    const ends: RiderEvent[] = [];
    let onKicker = false;
    for (let n = 0; n < 120 * 400; n++) {
      const r = sim.rider;
      for (const e of sim.step(pilot.read(r, sim.ground))) {
        if (e.type === 'takeoff') onKicker = set.takeoffAt(r.pos.x, r.pos.z) !== null;
        if ((e.type === 'land' || e.type === 'crash') && onKicker) {
          onKicker = false;
          ends.push(e);
        }
      }
      if (pilot.targetGate >= course.gates.length && r.mode === 'ground' && Math.hypot(r.pos.x - course.finish.x, r.pos.z - course.finish.z) < 5) break;
    }
    return ends;
  }

  // The flips, the corks' spin build (sized for the grabbed coast) and the cut to a shorter spin when the real air
  // comes up short, end to end: on a gentle and a steep hillside, on both, every kicker air is a whole flip landed clean.
  it.each([
    [15, 'snowboard'],
    [15, 'ski'],
    [30, 'snowboard'],
    [30, 'ski'],
  ] as const)('rides a %i degree hillside of kickers on the %s and lands every flip clean', (slopeDeg, discipline) => {
    const ends = kickerAirs(slopeDeg, discipline);
    expect(ends.length).toBeGreaterThanOrEqual(3);
    for (const e of ends) {
      expect(e).toMatchObject({ type: 'land', clean: true });
      if (e.type !== 'land') continue;
      expect(Math.abs(e.flipDeg ?? 0)).toBeGreaterThanOrEqual(360);
      expect(Math.abs(e.flipDeg ?? 0) % 360).toBe(0);
    }
  }, 120_000);
});

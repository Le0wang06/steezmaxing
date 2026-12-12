// One mountain's play session: the run rules (race or free ride) wired to the
// game's physics steps, the course markers, the HUD, audio, onboarding and the
// personal bests. main.ts owns screens and app state; this owns a run.

import { Vector3 } from 'three';
import type { AudioEngine } from '../effects/audio.ts';
import type { World } from '../rendering/world.ts';
import { CourseView } from '../environment/courseProps.ts';
import { KickerView } from '../environment/kickerMesh.ts';
import type { Hud } from '../ui/hud.ts';
import type { Onboarding } from '../ui/onboarding.ts';
import type { Course } from './course.ts';
import type { Controls } from '../camera/devices.ts';
import type { Game } from '../core/game.ts';
import { InputTape, saveTape } from './ghost.ts';
import { goalMask, goalsFor, type Goal } from './goals.ts';
import { speedOf, type RiderEvent, type RiderInput } from '../physics/physics.ts';
import { BestsStore, bestsKey, type BestUpdate, type StorageLike } from './records.ts';
import type { Discipline } from './settings.ts';
import { RaceRun, RULES, type RunMode, type RunResult } from './run.ts';
import { airReadout, createAirReadout } from './airReadout.ts';
import { nextTier, SessionBests, tierFor } from './sessionScore.ts';
import { TrickHintTracker } from './trickHints.ts';
import { TrickHud } from './trickHud.ts';
import { SIM_DT } from '../physics/sim.ts';

/** Seconds the rider coasts past the finish before the results show. */
const FINISH_COAST_S = 1.4;

export interface Mountain {
  /** mountainKey() of the preset or spot. */
  readonly key: string;
  readonly name: string;
  readonly discipline: Discipline;
}

export interface Finished {
  readonly mountain: Mountain;
  readonly result: RunResult;
  readonly goals: readonly Goal[];
  /** Goals met by this run (bitmask). */
  readonly goalsMet: number;
  /** null when the run was not recorded (autopilot). */
  readonly update: BestUpdate | null;
}

export interface SessionDeps {
  readonly world: World;
  readonly game: Game;
  readonly hud: Hud;
  readonly audio: AudioEngine;
  readonly controls: Controls;
  readonly onboarding: Onboarding;
  readonly storage: StorageLike | null;
  readonly autopilot: boolean;
  readonly onFinish: (f: Finished) => void;
}

export class Session {
  /** Its discipline follows the character on screen, which can change at a restart. */
  private current: Mountain;
  readonly mode: RunMode;
  readonly run: RaceRun;
  private readonly deps: SessionDeps;
  private readonly view: CourseView | null;
  private readonly kickerView: KickerView | null;
  /** True from a take-off off a kicker until the landing. */
  private kickerAir = false;
  private readonly bests: BestsStore;
  /** Free ride: the best session score per mountain, and what the stored best was when this one began. */
  private readonly sessionBests: SessionBests;
  private sessionBestBefore = 0;
  private readonly trickHud: TrickHud;
  private readonly trickHints: TrickHintTracker;
  private readonly air = createAirReadout();
  private readonly tape = new InputTape();
  private readonly prev = { x: 0, z: 0 };
  private readonly forward = new Vector3();
  private lastInput: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };
  private finishedAt: number | null = null;
  private finishedReported = false;
  private pendingFinish: Finished | null = null;
  private fpsTimer = 0;
  private fpsFrames = 0;
  private showFps = false;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(deps: SessionDeps, mountain: Mountain, mode: RunMode, course: Course | null) {
    this.deps = deps;
    this.current = mountain;
    // A spot too flat or short for a course falls back to free ride.
    this.mode = mode === 'race' && course ? 'race' : 'free';
    this.run = new RaceRun(this.mode, course);
    this.bests = new BestsStore(deps.storage);
    this.sessionBests = new SessionBests(deps.storage);
    this.trickHud = TrickHud.shared();
    this.trickHints = new TrickHintTracker(deps.storage);
    // Flags, strips and the arch stand on the streamed terrain, not only the heightmap loaded at the start.
    const ground = {
      heightAt: (x: number, z: number) => deps.world.groundHeight(x, z) ?? deps.game.sim.near.heightAt(x, z),
      // Lit by the baked sun where each marker stands, as the snow around it is.
      sunAt: (x: number, z: number) => deps.world.sunAt(x, z),
    };
    this.view = this.run.course ? new CourseView(this.run.course, ground) : null;
    if (this.view) deps.world.scene.add(this.view.root);
    // The jumps on the course (laid by main.ts into the sim's ground): drawn as snow on top of the terrain.
    const kickers = deps.game.sim.kickers;
    this.kickerView = this.run.course && kickers.count > 0 ? new KickerView(kickers, ground) : null;
    if (this.kickerView) deps.world.scene.add(this.kickerView.root);
    deps.game.onStep = (events, input) => this.onStep(events, input);
    // Trick names need the discipline and the take-off stance, which the land event does not carry.
    deps.game.sim.scorer.rider = () => deps.game.sim.rider;
    this.restart();
  }

  get mountain(): Mountain {
    return this.current;
  }

  get finished(): boolean {
    return this.run.finished;
  }

  setShowFps(on: boolean): void {
    this.showFps = on;
    this.deps.hud.setFps(on ? 60 : null);
  }

  restart(): void {
    const { game, hud, controls, onboarding } = this.deps;
    game.restart();
    // A discipline picked mid-session rides from this run on: its bests and results go under it.
    if (game.modelDiscipline !== this.current.discipline) this.current = { ...this.current, discipline: game.modelDiscipline };
    this.saveSession();
    this.run.reset();
    this.sessionBestBefore = this.freeRide ? (this.sessionBests.get(this.sessionKey())?.score ?? 0) : 0;
    this.kickerAir = false;
    this.view?.reset();
    this.prev.x = game.sim.rider.pos.x;
    this.prev.z = game.sim.rider.pos.z;
    this.finishedAt = null;
    this.finishedReported = false;
    this.pendingFinish = null;
    controls.coast = false;
    this.tape.clear();
    controls.tape = this.mode === 'race' && !this.deps.autopilot ? this.tape : null;
    hud.setMode(this.mode, this.run.gates.length);
    hud.clearCallouts();
    this.trickHud.clear();
    if (this.trickHints.active) this.trickHud.showHints(this.trickHints.pending(), controls.lastDevice);
    else this.trickHud.hideHints();
    if (onboarding.active) onboarding.show(controls.lastDevice);
    else onboarding.hide();
    if (this.mode === 'race' && onboarding.raceTipPending) {
      hud.showBanner('race-tip', `Ride between the flags. A missed gate adds ${RULES.missPenaltyS} s.`, 'info', 0);
    }
    this.syncHud();
  }

  /** Once per rendered frame while riding. */
  frame(dt: number): void {
    const { game, audio, controls, onboarding } = this.deps;
    const r = game.sim.rider;
    audio.update(
      {
        speed: speedOf(r),
        mode: r.mode,
        surface: r.surface,
        turn: Math.min(1, Math.abs(r.lean) / 0.6),
        braking: this.lastInput.brake,
      },
      dt,
    );
    onboarding.update(controls.used);
    this.trickHud.setDevice(controls.lastDevice);
    this.trickHud.update(airReadout(r, r.discipline, this.air));
    this.view?.update(r.time, this.reducedMotion, r.pos.x, r.pos.z);
    this.syncHud();
    if (this.showFps) {
      this.fpsFrames++;
      this.fpsTimer += dt;
      if (this.fpsTimer >= 0.5) {
        this.deps.hud.setFps(this.fpsFrames / this.fpsTimer);
        this.fpsFrames = 0;
        this.fpsTimer = 0;
      }
    }
    // After the finish the rider coasts a moment, then the results come up.
    if (this.pendingFinish && this.finishedAt !== null && !this.finishedReported && r.time - this.finishedAt >= FINISH_COAST_S) {
      this.finishedReported = true;
      this.deps.onFinish(this.pendingFinish);
    }
  }

  /** Test hook: finishes the race where the rider stands (remaining gates count as missed). */
  forceFinish(): void {
    if (this.mode !== 'race' || this.run.finished) return;
    this.run.forceFinish();
    this.onFinishLine();
    // Skip the coast: results straight away.
    this.finishedReported = true;
    if (this.pendingFinish) this.deps.onFinish(this.pendingFinish);
  }

  dispose(): void {
    this.saveSession();
    this.trickHud.clear();
    this.trickHud.hideHints();
    this.trickHud.setSession(null);
    this.deps.game.onStep = null;
    this.deps.game.sim.scorer.rider = null;
    this.deps.controls.tape = null;
    this.deps.controls.coast = false;
    this.view?.dispose();
    this.kickerView?.dispose();
  }

  private onStep(events: readonly RiderEvent[], input: RiderInput): void {
    const { game, audio, hud } = this.deps;
    const r = game.sim.rider;
    this.lastInput = input;
    this.run.observeSpeed(speedOf(r));
    // A crash this step: its callout carries the combo it ended, so the combo-lost banner is skipped.
    let crashed = false;

    // Every landing feeds the air-time and spin stats; the scorer's callouts
    // carry trick points, which the combo multiplies.
    for (const e of events) if (e.type === 'land') this.run.landed(e.airTime, e.spinDeg, e.clean);
    for (const h of this.trickHints.observe(events, r)) this.trickHud.learned(h);
    for (const c of game.sim.callouts) {
      if (c.points <= 0) continue;
      const award = this.run.trick(c.points, c.trick ?? c.text);
      if (this.freeRide) this.saveSession();
      if (award.multiplier > 1) {
        hud.tagLatest(`x${award.multiplier.toFixed(1).replace(/\.0$/, '')} combo · +${award.points.toLocaleString('en-US')}`);
        audio.play('combo');
      }
    }
    for (const e of events) {
      if (e.type === 'takeoff' && (e.ollie || e.pumped)) audio.play('pop', e.charge);
      if (e.type === 'takeoff') this.kickerAir = game.sim.kickers.takeoffAt(r.pos.x, r.pos.z) !== null;
      if (e.type === 'land') {
        // A clean landing off a kicker takes a little off the time.
        const bonus = this.kickerAir ? this.run.kickerLanding(e.clean, e.airTime) : 0;
        this.kickerAir = false;
        if (bonus > 0) hud.showBanner('kicker', `Clean kicker landing  -${bonus.toFixed(1)} s`, 'good', r.time + 1.6);
      }
      if (e.type === 'land' && e.airTime > 0.22) audio.play('land', Math.min(1, e.airTime / 1.4));
      if (e.type === 'crash') {
        this.kickerAir = false;
        // The crash's callout says what was banked and what combo was lost (Hud.bail), so no banner too.
        const chain = this.run.chain;
        const multiplier = this.run.multiplier;
        const unbanked = (this.run as unknown as Record<string, unknown>)['unbanked'];
        this.run.crash();
        hud.bail({ banked: this.run.score, chain, multiplier, lost: typeof unbanked === 'number' && Number.isFinite(unbanked) ? unbanked : null });
        crashed = true;
        audio.play('wipeout');
      }
    }

    for (const e of this.run.step(SIM_DT, this.prev.x, this.prev.z, r.pos.x, r.pos.z)) {
      if (e.type === 'gate') {
        this.view?.setGateState(e.index, e.passed ? 'passed' : 'missed');
        hud.gateDot(e.index, e.passed ? 'passed' : 'missed');
        audio.play(e.passed ? 'gate' : 'gate-miss');
        if (e.passed) {
          hud.hideBanner('missed');
          if (this.deps.onboarding.raceTipPending) {
            this.deps.onboarding.completeRaceTip();
            hud.hideBanner('race-tip');
          }
        } else {
          hud.showBanner('missed', `Missed gate ${e.index + 1}  +${RULES.missPenaltyS} s`, 'bad', r.time + 1.8);
        }
      } else if (e.type === 'combo-lost' && !crashed) {
        hud.showBanner('combo', `Combo over: ${e.chain} tricks, ${e.points.toLocaleString('en-US')} points`, 'info', r.time + 2);
      } else if (e.type === 'finish') {
        this.onFinishLine();
      }
    }
    this.prev.x = r.pos.x;
    this.prev.z = r.pos.z;
    if (this.view) {
      const next = this.run.nextGate < this.run.gates.length ? this.run.nextGate : null;
      if (!this.run.finished && next !== this.view.nextIndex) this.view.setNext(next);
    }
  }

  private get freeRide(): boolean {
    return this.mode === 'free' && !this.deps.autopilot;
  }

  private sessionKey(): string {
    return bestsKey(this.mountain.key, this.mountain.discipline);
  }

  /** Free ride: keeps this session if it beat the best on this mountain. */
  private saveSession(): void {
    if (!this.freeRide || this.run.score <= 0) return;
    this.sessionBests.record(this.sessionKey(), { score: this.run.score, bestChain: this.run.bestChain, bestTrick: this.run.bestTrick?.name ?? null });
  }

  private onFinishLine(): void {
    const { game, audio, hud, controls } = this.deps;
    const r = game.sim.rider;
    this.finishedAt = r.time;
    controls.coast = true;
    controls.tape = null;
    this.view?.hideCurtain();
    audio.play('finish');
    hud.showBanner('finish', 'Finish', 'good', 0);
    const result = this.run.result();
    const goals = this.run.course ? goalsFor(this.run.course) : [];
    const met = goalMask(goals, result);
    let update: BestUpdate | null = null;
    if (!this.deps.autopilot) {
      const key = bestsKey(this.mountain.key, this.mountain.discipline);
      update = this.bests.record(key, result, met);
      if (update.newBestTime) saveTape(this.deps.storage, key, this.tape);
    }
    this.pendingFinish = { mountain: this.mountain, result, goals, goalsMet: met, update };
  }

  private syncHud(): void {
    const { hud, world } = this.deps;
    const run = this.run;
    const share = run.chain > 0 ? run.comboLeft / RULES.comboWindowS : 0;
    hud.setScore(run.score, run.multiplier, share);
    this.trickHud.setChain(run.chain, run.multiplier, run.chainPoints);
    if (this.freeRide) {
      this.trickHud.setSession({
        tier: tierFor(run.score)?.name ?? null,
        next: nextTier(run.score),
        best: this.sessionBestBefore,
        beating: this.sessionBestBefore > 0 && run.score > this.sessionBestBefore,
      });
    } else this.trickHud.setSession(null);
    const course = run.course;
    if (!course) {
      hud.freeClock(run.time);
      return;
    }
    const r = this.deps.game.sim.rider;
    const finishNext = run.nextGate >= course.gates.length;
    const target = finishNext ? course.finish : (course.gates[run.nextGate] ?? course.finish);
    const vx = target.x - r.pos.x;
    const vz = target.z - r.pos.z;
    world.camera.getWorldDirection(this.forward);
    const fl = Math.hypot(this.forward.x, this.forward.z) || 1;
    const fx = this.forward.x / fl;
    const fz = this.forward.z / fl;
    // Right of the view is (-fz, fx) with x east and z south.
    const bearing = Math.atan2(vx * -fz + vz * fx, vx * fx + vz * fz);
    hud.race({
      time: run.time + run.penaltyTime - run.bonusTime,
      penalty: run.penaltyTime,
      progress: run.progress,
      nextGate: run.nextGate + 1,
      gateCount: course.gates.length,
      bearing,
      distance: Math.hypot(vx, vz),
      finishNext,
    });
    if (run.offCourse) hud.showBanner('off-course', 'Off course. Head for the flags, or restart.', 'info', 0);
    else hud.hideBanner('off-course');
  }
}

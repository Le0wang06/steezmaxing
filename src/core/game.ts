// A run in the browser: the shared simulation plus rendering, camera and HUD.

import { Vector3 } from 'three';
import type { LoadedSpot, World } from '../rendering/world.ts';
import { RiderModel } from '../character/rider.ts';
import type { RiderAsset } from '../character/riderAsset.ts';
import { SnowSpray } from '../effects/riderEffects.ts';
import { noTrails, type SnowTrails, type TrailStamp } from '../effects/snowTrailsApi.ts';
import { RibbonTrails } from '../effects/trailRibbon.ts';
import type { Heightmap } from '../terrain/heightmap.ts';
import type { StartSpot } from '../geospatial/startPoint.ts';
import type { Hud } from '../ui/hud.ts';
import { Autopilot, timeToLand } from '../physics/autopilot.ts';
import { ChaseCamera } from '../camera/camera.ts';
import { initialDiscipline, onDisciplineChange, playable, type Discipline } from './discipline.ts';
import type { RiderEvent, RiderInput } from '../physics/physics.ts';
import { GameSim, SIM_DT } from '../physics/sim.ts';
import { polePlantStamp, trailStamps } from '../effects/trailStamps.ts';

const MAX_STEPS_PER_FRAME = 12;
/** The streamed physics heightmap is taken only when the rider is at least this far inside it, metres. */
const STREAM_SWAP_MARGIN_M = 200;

/** Game feel on impacts: camera trauma per m/s of landing impact, and the hit-stop freeze. */
export const IMPACT_FEEL = {
  traumaPerImpact: 0.07,
  crashTrauma: 0.75,
  /** Landings harder than this (m/s into the slope) freeze the action briefly. */
  hitStopImpact: 7,
  hitStopLanding: 0.07,
  hitStopCrash: 0.11,
} as const;

export interface InputSource {
  read(): RiderInput;
}

export class Game {
  readonly sim: GameSim;
  readonly autopilot: Autopilot | null;
  private readonly world: World;
  private readonly hud: Hud;
  private readonly input: InputSource;
  private model: RiderModel;
  private readonly riderAsset: RiderAsset;
  private readonly spray = new SnowSpray();
  private readonly ribbon: RibbonTrails;
  /** The heightmap loaded with the spot: it always holds the start (the streamed window may not, after a long run). */
  private readonly homeNear: Heightmap;
  /** Where tracks are pressed into the snow. */
  private trails: SnowTrails = noTrails;
  private readonly stamps: TrailStamp[] = [];
  /** Discipline in use (a request for one not built yet rides a snowboard). */
  private discipline: Discipline = playable(initialDiscipline());
  private readonly stopDiscipline: () => void;
  private readonly chase = new ChaseCamera();
  private readonly normal = new Vector3(0, 1, 0);
  private readonly shadowTarget = new Vector3();
  private accumulator = 0;
  private hitStop = 0;
  /** Called after every physics step with its events (race rules, audio, onboarding). */
  onStep: ((events: readonly RiderEvent[], input: RiderInput) => void) | null = null;

  /** `discipline` is the one the first run uses (the menu's choice); later picks take over at a restart. */
  constructor(
    world: World,
    spot: LoadedSpot,
    start: StartSpot,
    hud: Hud,
    input: InputSource,
    autopilot: boolean,
    rider: RiderAsset,
    discipline: Discipline = playable(initialDiscipline()),
  ) {
    this.discipline = playable(discipline);
    this.world = world;
    this.hud = hud;
    this.input = input;
    this.homeNear = spot.terrain.near;
    this.sim = new GameSim(spot.terrain.near, start, spot.treeIndex);
    this.autopilot = autopilot ? new Autopilot() : null;
    this.riderAsset = rider;
    this.model = new RiderModel(rider, world.renderer, world.sunDir, this.discipline);
    // The ribbon follows whichever heightmap the rider is on (the streamed window moves with them).
    this.ribbon = new RibbonTrails((x, z) => this.sim.near.heightAt(x, z));
    world.scene.add(this.model.root, this.spray.points, this.ribbon.mesh);
    // Tracks: grooves pressed into the streamed terrain, or the ribbon where the
    // quality level turns the grooves off (low). Re-chosen every frame, so a
    // quality change mid-run switches between them.
    this.trails = this.ribbon;
    this.pickTrails();
    // The menu picks a discipline; it takes effect on the next restart.
    this.stopDiscipline = onDisciplineChange((d) => {
      this.discipline = playable(d);
    });
    this.restart();
  }

  /** The discipline of the character on screen (changes only at a restart). */
  get modelDiscipline(): Discipline {
    return this.model.discipline;
  }

  /** Uses another SnowTrails (the terrain's grooves) instead of the ribbon fallback. */
  setTrails(trails: SnowTrails): void {
    this.trails.clear();
    this.ribbon.mesh.visible = trails === this.ribbon;
    this.trails = trails;
  }

  /** The world's grooves while its quality level draws them, else the ribbon. */
  private pickTrails(): void {
    const want: SnowTrails = this.world.trails.enabled ? this.world.trails : this.ribbon;
    if (want !== this.trails) this.setTrails(want);
  }

  restart(): void {
    // Back at the start, which the streamed window may have left behind on a long run.
    this.sim.setNear(this.homeNear);
    // A discipline picked since the last run takes over here: the character, its
    // physics and its tracks change together.
    if (this.model.discipline !== this.discipline) {
      this.model.dispose();
      this.model = new RiderModel(this.riderAsset, this.world.renderer, this.world.sunDir, this.discipline);
      this.world.scene.add(this.model.root);
    }
    this.sim.discipline = this.discipline;
    this.sim.restart();
    this.autopilot?.reset();
    this.accumulator = 0;
    this.hud.clearCallouts();
    this.chase.reset(this.sim.rider);
    this.model.reset();
    this.spray.clear();
    // Both kinds of track, so none of the last run shows after a quality change.
    this.world.trails.clear();
    this.ribbon.clear();
    this.hitStop = 0;
    this.syncVisuals(1);
  }

  /** Advances by real elapsed seconds (fixed physics steps inside) and updates visuals. */
  frame(elapsed: number): void {
    const real = Math.min(elapsed, 0.1);
    // The world streams around the rider: ride on the physics heightmap rebuilt
    // around them, once it holds the rider (after a restart it can still be the
    // window around where the last run ended).
    const hm = this.world.physicsHeightmap();
    const r = this.sim.rider;
    if (hm && hm !== this.sim.near && hm.contains(r.pos.x, r.pos.z, STREAM_SWAP_MARGIN_M)) this.sim.setNear(hm);
    // Hit-stop: on a big landing or a crash the action holds for a few frames.
    if (this.hitStop > 0) {
      this.hitStop -= real;
      this.syncVisuals(0, real);
      return;
    }
    this.accumulator += real;
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      const input = this.autopilot ? this.autopilot.read(this.sim.rider, this.sim.ground) : this.input.read();
      const events = this.sim.step(input);
      for (const c of this.sim.callouts) this.hud.callout(c, this.sim.rider.time);
      for (const e of events) {
        if (e.type === 'land') {
          this.chase.addTrauma(e.impact * IMPACT_FEEL.traumaPerImpact);
          if (e.impact > IMPACT_FEEL.hitStopImpact) this.hitStop = Math.max(this.hitStop, IMPACT_FEEL.hitStopLanding);
        } else if (e.type === 'crash') {
          this.chase.addTrauma(IMPACT_FEEL.crashTrauma);
          this.hitStop = Math.max(this.hitStop, IMPACT_FEEL.hitStopCrash);
        } else if (e.type === 'polePlant') {
          this.stamps.length = 0;
          polePlantStamp(e.x, e.z, this.stamps);
          for (const st of this.stamps) this.trails.stamp(st);
        }
      }
      trailStamps(this.sim.rider, this.sim.rider.discipline, this.stamps);
      for (const st of this.stamps) this.trails.stamp(st);
      this.onStep?.(events, input);
      this.accumulator -= SIM_DT;
      steps++;
      if (this.hitStop > 0) {
        this.accumulator = 0;
        break;
      }
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0;
    this.syncVisuals(real, real);
  }

  /** `dt` advances the rider and effects (0 while frozen); `cameraDt` keeps the camera shaking. */
  private syncVisuals(dt: number, cameraDt: number = dt): void {
    const r = this.sim.rider;
    // Smooth the ground normal for the model so it settles over terrain facets.
    const k = 1 - Math.exp(-dt * 10);
    this.normal.lerp(new Vector3(r.normal.x, r.normal.y, r.normal.z), k).normalize();
    if (dt > 0) {
      this.model.update(r, this.normal, dt, this.sim.ground, r.mode === 'air' ? timeToLand(r, this.sim.ground) : 3);
      this.spray.update(r, this.model.contacts, dt);
      this.ribbon.tick(dt);
    }
    this.pickTrails();
    this.spray.setViewport(this.world.renderer.domElement.height, this.world.camera.fov);
    this.trails.follow(r.pos.x, r.pos.z);
    this.chase.update(this.world.camera, r, this.sim.near, cameraDt);
    this.shadowTarget.set(r.pos.x, r.pos.y, r.pos.z);
    this.world.followWithShadow(this.shadowTarget);
    this.hud.update(this.sim.speed, r.pos.y, this.sim.drop, r.time);
  }

  dispose(): void {
    this.stopDiscipline();
    this.model.dispose();
    this.spray.dispose();
    this.trails.clear();
    this.ribbon.dispose();
  }
}

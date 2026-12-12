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
import { onCorduroy } from '../environment/groomed.ts';
import { ungroomedSurface } from '../terrain/surface.ts';
import { ChaseCamera } from '../camera/camera.ts';
import { initialDiscipline, onDisciplineChange, playable, type Discipline } from './discipline.ts';
import type { FrameView } from './interfaces.ts';
import { speedOf, type RiderEvent, type RiderInput, type RiderState } from '../physics/physics.ts';
import { GameSim, SIM_DT } from '../physics/sim.ts';
import { polePlantStamp, trailStamps } from '../effects/trailStamps.ts';
import { AudioEngine } from '../effects/audio.ts';
import { crashTrauma, landingPlan, TimeWarp } from '../effects/landingFeel.ts';
import { cameraOptions } from '../camera/camera.ts';

const MAX_STEPS_PER_FRAME = 12;
/** The streamed physics heightmap is taken only when the rider is at least this far inside it, metres. */
const STREAM_SWAP_MARGIN_M = 200;
/**
 * A heightmap swap moves nothing in world space when both maps hold the same triangles under the
 * rider (the usual case). If they disagree by more than this (metres), the view snaps instead of
 * blending across the step in the ground.
 */
const SWAP_SNAP_M = 0.05;
/** A rider who moves further than this in one physics step was placed, not ridden there: snap (metres). */
const TELEPORT_M = 10;

// ---------------------------------------------------------------------------
// The frame view: the rider as the rendered frame sees it (docs/INTERFACES.md).
//
// The physics steps at a fixed 120 Hz and the display runs at whatever rate it
// runs. Drawing the latest step makes the rider advance 0, 1 or 2 steps per
// frame at 144 Hz, or 1 or 2 at 90 Hz: judder. Instead the frame draws the state
// `alpha` of the way from the previous step to the latest one, alpha being the
// leftover accumulator time over SIM_DT, so the drawn rider moves exactly as far
// as the frame's own time (Glenn Fiedler, "Fix Your Timestep!", 2004). The cost is
// at most one step (8.3 ms) of display delay.
//
// Every field is copied generically, so fields physics adds later reach the
// readers without a change here. Numbers blend by default; the sets below name
// the fields that must not.
// ---------------------------------------------------------------------------

/** How one RiderState field gets into the view. */
const KIND_LERP = 0;
const KIND_ANGLE = 1;
const KIND_CLOCK = 2;
const KIND_LATEST = 3;
const KIND_VEC = 4;
const KIND_QUAT = 5;
type FieldKind = typeof KIND_LERP | typeof KIND_ANGLE | typeof KIND_CLOCK | typeof KIND_LATEST | typeof KIND_VEC | typeof KIND_QUAT;

/** Signs, sides and values set by an event: always the latest step's, never something in between. */
const STEP_FIELDS: ReadonlySet<string> = new Set(['stance', 'takeoffStance', 'brakeSide', 'turnSide', 'poleSide', 'poleX', 'poleZ', 'landImpact']);
/** Clocks that count up and reset at an event: blended while counting, the latest value once reset. */
const CLOCK_FIELDS: ReadonlySet<string> = new Set(['time', 'airTime', 'sinceLand', 'crashTime', 'poleTime', 'grabTime', 'bestGrabTime']);
/** Angles that wrap: blended along the shorter arc. */
const ANGLE_FIELDS: ReadonlySet<string> = new Set(['heading']);
/**
 * The motion itself. On a change of mode (takeoff, landing, crash, recovery) these keep blending, so
 * the rider does not hitch forward by up to a step; every other field comes from the latest step,
 * because a mode change resets the air, spin and crash fields.
 */
const MOTION_FIELDS: ReadonlySet<string> = new Set(['pos', 'vel', 'heading', 'normal']);

interface FieldPlan {
  readonly key: string;
  readonly kind: FieldKind;
  readonly motion: boolean;
}

type Fields = Record<string, unknown>;
interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Quat extends Vec3 {
  w: number;
}

/** A rotation {x, y, z, w} (the air tilt). Checked before isVec3, which a quaternion also passes. */
function isQuat(v: unknown): v is Quat {
  return isVec3(v) && typeof (v as unknown as Record<string, unknown>)['w'] === 'number';
}

/**
 * Normalised lerp from a to b into o, through the nearer of b and -b (both are the same rotation).
 * At 120 Hz a step turns the rider a few degrees, where nlerp and slerp differ by far less than a pixel.
 */
function nlerpQuat(o: Quat, a: Quat, b: Quat, t: number): void {
  const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  const x = a.x + (s * b.x - a.x) * t;
  const y = a.y + (s * b.y - a.y) * t;
  const z = a.z + (s * b.z - a.z) * t;
  const w = a.w + (s * b.w - a.w) * t;
  const n = Math.hypot(x, y, z, w) || 1;
  o.x = x / n;
  o.y = y / n;
  o.z = z / n;
  o.w = w / n;
}

function isVec3(v: unknown): v is Vec3 {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o['x'] === 'number' && typeof o['y'] === 'number' && typeof o['z'] === 'number';
}

/** The signed difference b - a wrapped into [-pi, pi]. */
function shortArc(a: number, b: number): number {
  const d = b - a;
  return d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
}

/**
 * Builds the frame view of the rider from the last two physics states. Reuses its objects: no
 * allocation per frame or per step, only when a new rider object appears (a restart).
 *
 * Use: `remember(sim.rider)` before every physics step, then `build(sim.rider, alpha, dt)` once per
 * frame. `snap()` makes the next build show the latest step exactly (restart, teleport, a ground swap).
 */
export class RiderFrame implements FrameView<RiderState> {
  /** The blended rider: read-only for everyone else, valid until the next build. */
  rider: RiderState;
  alpha = 1;
  dt = 0;
  private prev: RiderState;
  private source: RiderState;
  private plan: FieldPlan[] = [];
  private snapNext = true;

  constructor(latest: RiderState) {
    this.source = latest;
    this.rider = this.planFor(latest);
    this.prev = this.planFor(latest);
  }

  /** The next build shows the latest step as it is and starts blending afresh from there. */
  snap(): void {
    this.snapNext = true;
  }

  /** Records the state before a physics step (call it right before every step). */
  remember(latest: RiderState): void {
    this.adopt(latest);
    this.copy(this.prev, latest);
  }

  /** Blends the remembered state and `latest` by `alpha` (0..1) into `rider`, and returns this view. */
  build(latest: RiderState, alpha: number, dt: number): this {
    this.adopt(latest);
    const prev = this.prev as unknown as Fields;
    const now = latest as unknown as Fields;
    const out = this.rider as unknown as Fields;
    const t = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
    const pp = prev['pos'];
    const np = now['pos'];
    const jumped = isVec3(pp) && isVec3(np) && Math.hypot(np.x - pp.x, np.y - pp.y, np.z - pp.z) > TELEPORT_M;
    this.dt = dt;
    if (this.snapNext || jumped) {
      this.snapNext = false;
      this.copy(this.rider, latest);
      this.copy(this.prev, latest);
      this.alpha = 1;
      return this;
    }
    this.alpha = t;
    const modeChanged = prev['mode'] !== now['mode'];
    for (const f of this.plan) {
      const a = prev[f.key];
      const b = now[f.key];
      if (f.kind === KIND_QUAT) {
        const o = out[f.key];
        if (!isQuat(o) || !isQuat(b)) continue;
        if (!isQuat(a) || t >= 1 || (modeChanged && !f.motion)) {
          o.x = b.x;
          o.y = b.y;
          o.z = b.z;
          o.w = b.w;
        } else {
          nlerpQuat(o, a, b, t);
        }
        continue;
      }
      if (f.kind === KIND_VEC) {
        const o = out[f.key];
        if (!isVec3(o) || !isVec3(b)) continue;
        if (!isVec3(a) || (modeChanged && !f.motion)) {
          o.x = b.x;
          o.y = b.y;
          o.z = b.z;
        } else {
          o.x = a.x + (b.x - a.x) * t;
          o.y = a.y + (b.y - a.y) * t;
          o.z = a.z + (b.z - a.z) * t;
        }
        continue;
      }
      if (f.kind === KIND_LATEST || (modeChanged && !f.motion) || typeof a !== 'number' || typeof b !== 'number') {
        out[f.key] = b;
      } else if (f.kind === KIND_ANGLE) {
        out[f.key] = a + shortArc(a, b) * t;
      } else if (f.kind === KIND_CLOCK && b < a) {
        out[f.key] = b;
      } else {
        out[f.key] = a + (b - a) * t;
      }
    }
    return this;
  }

  /** Takes `latest` as the rider being viewed: a new object (a restart) re-plans the fields and snaps. */
  private adopt(latest: RiderState): RiderState {
    if (latest === this.source) return latest;
    this.source = latest;
    this.rider = this.planFor(latest);
    this.prev = this.planFor(latest);
    this.snapNext = true;
    return latest;
  }

  /** Plans how each field is carried and returns a fresh state of the same shape holding `latest`'s values. */
  private planFor(latest: RiderState): RiderState {
    const src = latest as unknown as Fields;
    const plan: FieldPlan[] = [];
    const out: Fields = {};
    for (const key of Object.keys(src)) {
      const v = src[key];
      let kind: FieldKind = KIND_LATEST;
      if (isQuat(v)) kind = KIND_QUAT;
      else if (isVec3(v)) kind = KIND_VEC;
      else if (typeof v === 'number') kind = STEP_FIELDS.has(key) ? KIND_LATEST : CLOCK_FIELDS.has(key) ? KIND_CLOCK : ANGLE_FIELDS.has(key) ? KIND_ANGLE : KIND_LERP;
      plan.push({ key, kind, motion: MOTION_FIELDS.has(key) });
      out[key] = isQuat(v) ? { x: v.x, y: v.y, z: v.z, w: v.w } : isVec3(v) ? { x: v.x, y: v.y, z: v.z } : v;
    }
    this.plan = plan;
    return out as unknown as RiderState;
  }

  /** Copies every planned field of `from` into `to` (vectors by value). */
  private copy(to: RiderState, from: RiderState): void {
    const dst = to as unknown as Fields;
    const src = from as unknown as Fields;
    for (const f of this.plan) {
      const v = src[f.key];
      if (f.kind === KIND_QUAT) {
        const o = dst[f.key];
        if (isQuat(o) && isQuat(v)) {
          o.x = v.x;
          o.y = v.y;
          o.z = v.z;
          o.w = v.w;
        }
      } else if (f.kind === KIND_VEC) {
        const o = dst[f.key];
        if (isVec3(o) && isVec3(v)) {
          o.x = v.x;
          o.y = v.y;
          o.z = v.z;
        }
      } else {
        dst[f.key] = v;
      }
    }
  }
}

/**
 * Game feel on impacts. Every landing adds camera trauma per m/s of impact (the camera caps a landing's
 * shake; the dip carries the weight). The reward on top (a hit-stop or slow-motion, the sting, the snow burst
 * and a shake by size) goes to good landings only, and a sketchy one gets a scrape and a stagger shake: the
 * plan and its numbers are src/effects/landingFeel.ts. A crash shakes but never freezes the game.
 */
export const IMPACT_FEEL = {
  traumaPerImpact: 0.07,
} as const;

export interface InputSource {
  /**
   * One physics step of input for `rider`, the rider it will move. Its mode decides what up and down
   * mean (a tuck on the snow, a flip in the air), so the controls read it here rather than one frame late.
   */
  read(rider?: Readonly<RiderState>): RiderInput;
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
  private readonly normalTarget = new Vector3(0, 1, 0);
  private readonly shadowTarget = new Vector3();
  /** The rider as this frame draws it: the last two physics steps blended (docs/INTERFACES.md, FrameView). */
  private readonly view: RiderFrame;
  private accumulator = 0;
  /** Hit-stops and slow-motion on good landings (src/effects/landingFeel.ts). */
  private readonly warp = new TimeWarp();
  /** Physics steps taken by the last frame (the perf probe reads it). */
  lastSteps = 0;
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
    const contact = { x: 0, y: 1, z: 0 };
    this.sim.setSurfaces((x, z) => {
      if (onCorduroy(x, z)) return 'groomed';
      return ungroomedSurface(x, z, this.sim.near.normalAt(x, z, contact).y);
    });
    this.view = new RiderFrame(this.sim.rider);
    this.autopilot = autopilot ? new Autopilot() : null;
    // The autopilot plans its speeds with the same physics tuning the sim rides on.
    if (this.autopilot) this.autopilot.tuning = this.sim.tuning;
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

  /** The rider model on screen (the perf probe reads its root and joints). */
  get riderModel(): RiderModel {
    return this.model;
  }

  /** The chase camera (the perf probe reads its pose before shake). */
  get camera(): ChaseCamera {
    return this.chase;
  }

  /** True while a hit-stop holds the action (the drawn rider stands still on purpose). */
  get frozen(): boolean {
    return this.warp.frozen;
  }

  /** The game clock's speed this frame: 0 in a hit-stop, below 1 in a slow-motion, else 1. */
  get timeScale(): number {
    return this.warp.speed;
  }

  /** The blended rider view drawn this frame (alpha and dt). */
  get frameView(): FrameView<RiderState> {
    return this.view;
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
    this.view.snap();
    this.view.build(this.sim.rider, 1, 0);
    this.chase.reset(this.view.rider, this.sim.ground);
    this.model.reset();
    this.spray.clear();
    // Both kinds of track, so none of the last run shows after a quality change.
    this.world.trails.clear();
    this.ribbon.clear();
    this.warp.reset();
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
    if (hm && hm !== this.sim.near && hm.contains(r.pos.x, r.pos.z, STREAM_SWAP_MARGIN_M)) {
      // Both windows hold the same triangles where they overlap, so the swap moves nothing and the
      // blend carries on; only if they disagree under the rider does the view snap.
      if (Math.abs(hm.heightAt(r.pos.x, r.pos.z) - this.sim.near.heightAt(r.pos.x, r.pos.z)) > SWAP_SNAP_M) this.view.snap();
      this.sim.setNear(hm);
    }
    // Hit-stop and slow-motion on a good landing: the warp says how much game time this frame is worth.
    // While frozen the view is not rebuilt, so the drawn rider (and alpha) stays exactly where the freeze
    // caught it; in a slow-motion the physics simply takes fewer fixed steps.
    const scaled = this.warp.advance(real);
    if (this.warp.frozen && scaled === 0) {
      this.lastSteps = 0;
      this.syncVisuals(0, real);
      return;
    }
    this.accumulator += scaled;
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      this.view.remember(this.sim.rider);
      const input = this.autopilot ? this.autopilot.read(this.sim.rider, this.sim.ground) : this.input.read(this.sim.rider);
      const events = this.sim.step(input);
      const reduced = cameraOptions().reducedMotion;
      for (const c of this.sim.callouts) {
        this.hud.callout(c, this.sim.rider.time);
        this.feelLanding(c, reduced);
      }
      for (const e of events) {
        if (e.type === 'land') {
          this.chase.addTrauma(e.impact * IMPACT_FEEL.traumaPerImpact * (reduced ? 0.4 : 1));
        } else if (e.type === 'crash') {
          this.chase.addTrauma(crashTrauma(reduced));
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
      if (this.warp.frozen) {
        this.accumulator = 0;
        break;
      }
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0;
    this.lastSteps = steps;
    // A freeze that began this frame shows the step that caused it (the impact), not the one before.
    // The rider and effects move on game time (slow in a slow-motion); the camera keeps real time.
    this.view.build(this.sim.rider, this.warp.frozen ? 1 : this.accumulator / SIM_DT, scaled);
    this.syncVisuals(this.warp.frozen ? 0 : scaled, real);
  }

  /** The landing moment of a trick callout: time warp, shake, snow burst and the sting or scrape. */
  private feelLanding(c: Parameters<Hud['callout']>[0], reduced: boolean): void {
    const plan = landingPlan(c, reduced);
    this.warp.trigger(plan.warp, plan.freeze);
    if (plan.trauma > 0) this.chase.addTrauma(plan.trauma);
    if (plan.burst > 0) this.spray.burst(this.sim.rider, plan.burst);
    const audio = AudioEngine.current;
    if (plan.sting > 0) audio?.sting(plan.sting);
    if (plan.scrape) audio?.scrape(0.7);
  }

  /** `dt` advances the rider and effects (0 while frozen); `cameraDt` keeps the camera shaking. */
  private syncVisuals(dt: number, cameraDt: number = dt): void {
    // Every per-frame reader sees the blended view, never the physics step itself.
    if (dt === 0) this.view.dt = 0;
    const r = this.view.rider;
    // Smooth the ground normal for the model so it settles over terrain facets.
    const k = 1 - Math.exp(-dt * 10);
    this.normalTarget.set(r.normal.x, r.normal.y, r.normal.z);
    this.normal.lerp(this.normalTarget, k).normalize();
    const landIn = r.mode === 'air' ? timeToLand(r, this.sim.ground) : 3;
    if (dt > 0) {
      this.model.update(r, this.normal, dt, this.sim.ground, landIn);
      this.spray.update(r, this.model.contacts, dt);
      this.ribbon.tick(dt);
    }
    this.pickTrails();
    this.spray.setViewport(this.world.renderer.domElement.height, this.world.camera.fov);
    this.trails.follow(r.pos.x, r.pos.z);
    this.chase.update(this.world.camera, r, this.sim.ground, cameraDt, landIn);
    this.shadowTarget.set(r.pos.x, r.pos.y, r.pos.z);
    this.world.followWithShadow(this.shadowTarget);
    this.world.setSpeed(speedOf(r));
    this.hud.update(speedOf(r), r.pos.y, this.sim.start.y - r.pos.y, r.time);
    this.hud.air(this.sim.rider);
  }

  dispose(): void {
    this.stopDiscipline();
    this.model.dispose();
    this.spray.dispose();
    this.trails.clear();
    this.ribbon.dispose();
  }
}

// A run in the browser: the shared simulation plus rendering, camera and HUD.

import { Vector3 } from 'three';
import type { LoadedSpot, World } from '../render/world.ts';
import { RiderModel } from '../render/rider.ts';
import type { StartSpot } from '../terrain/startPoint.ts';
import type { Hud } from '../ui/hud.ts';
import { Autopilot } from './autopilot.ts';
import { ChaseCamera } from './camera.ts';
import type { RiderEvent, RiderInput } from './physics.ts';
import { GameSim, SIM_DT } from './sim.ts';

const MAX_STEPS_PER_FRAME = 12;

export interface InputSource {
  read(): RiderInput;
}

export class Game {
  readonly sim: GameSim;
  readonly autopilot: Autopilot | null;
  private readonly world: World;
  private readonly hud: Hud;
  private readonly input: InputSource;
  private readonly model = new RiderModel();
  private readonly chase = new ChaseCamera();
  private readonly normal = new Vector3(0, 1, 0);
  private readonly shadowTarget = new Vector3();
  private accumulator = 0;
  /** Called after every physics step with its events (race rules, audio, onboarding). */
  onStep: ((events: readonly RiderEvent[], input: RiderInput) => void) | null = null;

  constructor(world: World, spot: LoadedSpot, start: StartSpot, hud: Hud, input: InputSource, autopilot: boolean) {
    this.world = world;
    this.hud = hud;
    this.input = input;
    this.sim = new GameSim(spot.terrain.near, start, spot.treeIndex);
    this.autopilot = autopilot ? new Autopilot() : null;
    world.scene.add(this.model.root);
    this.restart();
  }

  restart(): void {
    this.sim.restart();
    this.autopilot?.reset();
    this.accumulator = 0;
    this.hud.clearCallouts();
    this.chase.reset(this.sim.rider);
    this.syncVisuals(1);
  }

  /** Advances by real elapsed seconds (fixed physics steps inside) and updates visuals. */
  frame(elapsed: number): void {
    this.accumulator += Math.min(elapsed, 0.1);
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      const input = this.autopilot ? this.autopilot.read(this.sim.rider, this.sim.ground) : this.input.read();
      const events = this.sim.step(input);
      for (const c of this.sim.callouts) this.hud.callout(c, this.sim.rider.time);
      this.onStep?.(events, input);
      this.accumulator -= SIM_DT;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0;
    this.syncVisuals(Math.min(elapsed, 0.1));
  }

  private syncVisuals(dt: number): void {
    const r = this.sim.rider;
    // Smooth the ground normal for the model so it settles over terrain facets.
    const k = 1 - Math.exp(-dt * 10);
    this.normal.lerp(new Vector3(r.normal.x, r.normal.y, r.normal.z), k).normalize();
    this.model.update(r, this.normal, dt);
    this.chase.update(this.world.camera, r, this.sim.near, dt);
    this.shadowTarget.set(r.pos.x, r.pos.y, r.pos.z);
    this.world.followWithShadow(this.shadowTarget);
    this.hud.update(this.sim.speed, r.pos.y, this.sim.drop, r.time);
  }

  dispose(): void {
    this.world.scene.remove(this.model.root);
    this.model.root.traverse((o) => {
      const mesh = o as { geometry?: { dispose(): void } };
      mesh.geometry?.dispose();
    });
  }
}

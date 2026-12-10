// Speed effects: how fast the view is moving, and what the frame does about it.
//
//   - a radial blur from the point the camera is heading for (the focus of expansion), growing towards
//     the frame's edges so the rider in the middle stays sharp (the grade pass, post.ts);
//   - a vignette that closes in a little;
//   - a field-of-view kick on top of the camera's own widening (src/camera/camera.ts widens 6 degrees
//     by 108 km/h and holds the rider's size through it): only a short push when the rider gains speed
//     quickly (a steep roll-over, a landing down a slope).
//
// The speed comes from `setSpeed(mps)` when the game supplies the rider's speed, else from the camera's
// own motion between frames (a jump of more than TELEPORT_M in one frame, a respawn or a view cut, is
// not motion). Everything here is plain TypeScript, unit tested in Node; world.ts drives it and
// post.ts draws it. Off per quality preset (quality.ts `speedFx`), and by the player (`setSpeedEffects`,
// the `steez:speed-fx` window event or `?speedfx=0`); under reduced motion (the system's
// prefers-reduced-motion or the game's own setting) there is no blur and no kick, and half the vignette.

/** Tuning, in metres per second and degrees. */
export const SPEED_FX = {
  /** Below this speed nothing shows (36 km/h). */
  startMps: 10,
  /** Blur and vignette are full here (90 km/h). */
  fullMps: 25,
  /** Longest blur streak at the frame's edge, as a fraction of the way to the focus. */
  maxBlur: 0.09,
  /** Extra vignette at full speed (fraction of light taken from the corners). */
  vignette: 0.22,
  /** Field-of-view kick for speed past the camera's own widening: starts, full, degrees. */
  fovFromMps: 30,
  fovFullMps: 50,
  /** None: the camera widens 55 to 61 degrees with speed itself, and holds the rider's size through it. */
  fovSpeedDeg: 0,
  /** Field-of-view push while gaining speed: the acceleration (m/s^2) for the full push, and its degrees. */
  fovAccelFull: 10,
  fovAccelDeg: 2,
  /** Time constants (s): the speed, the acceleration, and the focus point. */
  speedTau: 0.18,
  accelTau: 0.35,
  focusTau: 0.25,
  /** A camera move longer than this in one frame is a cut, not motion (m). */
  teleportM: 40,
  /** Frames further apart than this are a pause, not motion (s). */
  maxGapS: 0.25,
} as const;

/** The per-preset tier (QualitySettings.speedFx). */
export interface SpeedFxTier {
  /** Radial-blur samples in the grade pass; 0 turns the blur off. */
  readonly blurTaps: number;
  /** Speed vignette (needs the grade pass). */
  readonly vignette: boolean;
  /** Field-of-view kick (free: works on every path, the direct one included). */
  readonly fovKick: boolean;
}

export interface SpeedFxState {
  /** The speed the effects follow (m/s, smoothed). */
  readonly speed: number;
  /** Where it came from: `setSpeed` (the game, or a test), or the camera's own motion. */
  readonly source: 'game' | 'camera';
  /** Blur and vignette amount, 0..1. */
  readonly amount: number;
  /** The blur streak drawn this frame (0 when the tier or reduced motion has none). */
  readonly blur: number;
  /** Degrees added to the camera's field of view this frame. */
  readonly fovKickDeg: number;
  /** The focus of expansion in uv (0..1, y up). */
  readonly focus: readonly [number, number];
  /** False when the player, the preset or reduced motion turned the effects off. */
  readonly enabled: boolean;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Blur and vignette amount (0..1) at `speed` m/s: none below startMps, full at fullMps, eased. */
export function speedAmount(speed: number): number {
  return smoothstep(SPEED_FX.startMps, SPEED_FX.fullMps, speed);
}

/** Degrees of field-of-view kick at `speed` m/s while gaining `accel` m/s^2. */
export function fovKick(speed: number, accel: number): number {
  const fromSpeed = smoothstep(SPEED_FX.fovFromMps, SPEED_FX.fovFullMps, speed) * SPEED_FX.fovSpeedDeg;
  // The push only while going fast enough to feel it, and only for gaining speed (braking does not pull in).
  const fromAccel = clamp01(accel / SPEED_FX.fovAccelFull) * SPEED_FX.fovAccelDeg * smoothstep(SPEED_FX.startMps, SPEED_FX.fullMps, speed);
  return fromSpeed + fromAccel;
}

/** Exponential smoothing factor for a time step `dt` and time constant `tau` (s). */
export function follow(dt: number, tau: number): number {
  return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
}

type V3 = readonly [number, number, number];

/**
 * Tracks the view's speed and turns it into effect amounts. `update` is called once a frame with the
 * camera position and a clock in seconds; `project` maps a world point to normalised device coordinates
 * (x, y in -1..1, and w < 0 behind the camera), so this file needs no three.js.
 */
export class SpeedFxTracker {
  private gameSpeed: number | null = null;
  // Per-frame state is kept in place: this runs every frame and allocates nothing.
  private readonly lastPos: [number, number, number] = [0, 0, 0];
  private hasLast = false;
  private readonly ahead: [number, number, number] = [0, 0, 0];
  private lastT = -1;
  private speed = 0;
  private accel = 0;
  private readonly vel: [number, number, number] = [0, 0, 0];
  private readonly focusUv: [number, number] = [0.5, 0.5];
  private amountNow = 0;
  private kickNow = 0;
  private userOn = true;
  private reduced = false;
  private tier: SpeedFxTier = { blurTaps: 0, vignette: false, fovKick: false };

  /** The rider's speed from the game (m/s), or null to follow the camera's own motion. */
  setSpeed(mps: number | null): void {
    if (mps !== null && !Number.isFinite(mps)) throw new Error(`Speed must be finite, got ${String(mps)}`);
    this.gameSpeed = mps === null ? null : Math.max(0, mps);
  }

  /** The player's switch. */
  setEnabled(on: boolean): void {
    this.userOn = on;
  }

  /** Reduced motion (the system's or the game's setting): no blur and no kick, half the vignette. */
  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
  }

  setTier(tier: SpeedFxTier): void {
    this.tier = tier;
  }

  get enabled(): boolean {
    return this.userOn && (this.tier.blurTaps > 0 || this.tier.vignette || this.tier.fovKick);
  }

  /** Advances one frame. `project` gives NDC (x, y) and the clip w for a world point (it may reuse its array). */
  update(pos: V3, t: number, project: (p: V3) => readonly [number, number, number]): void {
    const dt = this.lastT < 0 ? 0 : t - this.lastT;
    this.lastT = t;
    let measured: number | null = null;
    if (this.hasLast && dt > 1e-4 && dt <= SPEED_FX.maxGapS) {
      const dx = pos[0] - this.lastPos[0];
      const dy = pos[1] - this.lastPos[1];
      const dz = pos[2] - this.lastPos[2];
      const d = Math.hypot(dx, dy, dz);
      if (d <= SPEED_FX.teleportM) {
        measured = d / dt;
        const k = follow(dt, SPEED_FX.focusTau);
        this.vel[0] += (dx / dt - this.vel[0]) * k;
        this.vel[1] += (dy / dt - this.vel[1]) * k;
        this.vel[2] += (dz / dt - this.vel[2]) * k;
      } else {
        // A cut: start again from rest at the new place, so nothing streaks.
        this.speed = 0;
        this.accel = 0;
        this.vel.fill(0);
      }
    }
    this.lastPos[0] = pos[0];
    this.lastPos[1] = pos[1];
    this.lastPos[2] = pos[2];
    this.hasLast = true;
    const target = this.gameSpeed ?? measured;
    if (target !== null && dt > 0) {
      const before = this.speed;
      this.speed += (target - this.speed) * follow(dt, SPEED_FX.speedTau);
      this.accel += ((this.speed - before) / dt - this.accel) * follow(dt, SPEED_FX.accelTau);
    } else if (dt > SPEED_FX.maxGapS) {
      // A pause (a hidden tab, a menu): the effects stop rather than freeze.
      this.speed = 0;
      this.accel = 0;
    }
    // Focus of expansion: where the view is heading, on screen; the frame centre when heading off it.
    const vl = Math.hypot(this.vel[0], this.vel[1], this.vel[2]);
    let fx = 0.5;
    let fy = 0.5;
    if (vl > 1) {
      const ahead = this.ahead;
      ahead[0] = pos[0] + (this.vel[0] / vl) * 100;
      ahead[1] = pos[1] + (this.vel[1] / vl) * 100;
      ahead[2] = pos[2] + (this.vel[2] / vl) * 100;
      const [nx, ny, w] = project(ahead);
      if (w > 0 && Math.abs(nx) < 1.4 && Math.abs(ny) < 1.4) {
        fx = 0.5 + 0.5 * Math.max(-1, Math.min(1, nx));
        fy = 0.5 + 0.5 * Math.max(-1, Math.min(1, ny));
      }
    }
    const kf = dt > 0 ? follow(dt, SPEED_FX.focusTau) : 1;
    this.focusUv[0] += (fx - this.focusUv[0]) * kf;
    this.focusUv[1] += (fy - this.focusUv[1]) * kf;
    const on = this.userOn;
    this.amountNow = on ? speedAmount(this.speed) : 0;
    this.kickNow = on && this.tier.fovKick && !this.reduced ? fovKick(this.speed, this.accel) : 0;
  }

  /** Blur strength for the grade pass (0 when the tier or reduced motion has no blur). */
  get blur(): number {
    return this.tier.blurTaps > 0 && !this.reduced ? this.amountNow * SPEED_FX.maxBlur : 0;
  }

  /** Speed vignette strength for the grade pass. */
  get vignette(): number {
    return this.tier.vignette ? this.amountNow * SPEED_FX.vignette * (this.reduced ? 0.5 : 1) : 0;
  }

  get fovKickDeg(): number {
    return this.kickNow;
  }

  get focus(): readonly [number, number] {
    return this.focusUv;
  }

  state(): SpeedFxState {
    return {
      speed: this.speed,
      source: this.gameSpeed === null ? 'camera' : 'game',
      amount: this.amountNow,
      blur: this.blur,
      fovKickDeg: this.kickNow,
      focus: [this.focusUv[0], this.focusUv[1]],
      enabled: this.enabled,
    };
  }
}

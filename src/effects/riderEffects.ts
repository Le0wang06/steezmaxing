// Snow thrown up by the rider: spray off the edge in carves and skids, and a
// powder puff on landings. One pooled particle system, one draw call.
//
// How much spray: proportional to the lateral slip speed, the rider's speed across
// the gear (the velocity against the board's or skis' heading), plus a rooster tail
// in a loaded carve. The physics' carve barely slips (0 to 0.7 m/s in a hard carve at
// 15 m/s, against 5 to 12 m/s in a skid or hockey stop), so the carve's spray comes
// from its load, as it always has. Its shape follows the slip angle: under 7 degrees
// a thin rooster tail off the tail of the edge, past 26 a wide sheet off the whole
// edge, blended between.

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { GearContact } from '../character/animatorCore.ts';
import type { RiderState } from '../physics/physics.ts';

export const SPRAY = {
  /** Particles in the pool. */
  pool: 640,
  /** Particles per second per m/s of lateral slip (a hockey stop at 12 m/s of slip throws about 380 a second). */
  perSlip: 32,
  /** The rooster tail: particles per second at full carve load, fading out as the slip turns it into a sheet. */
  carveRate: 120,
  /** Carve load (g) that counts as full. */
  fullCarveG: 1.6,
  /** Slip angle (rad) below which the spray is a rooster tail and past which it is a sheet (7 and 26 degrees). */
  sheetFrom: 0.12,
  sheetFull: 0.45,
  /**
   * Rooster tail, then sheet: half-width of the fan the spray is thrown in, in the ground plane (rad);
   * share of the edge it leaves from, back from the tail (the sheet's runs to the nose); rise (m/s) at most,
   * share of the rider's velocity kept, and size scale.
   */
  tailFan: 0.12,
  sheetFan: 0.7,
  tailSpan: 0.3,
  sheetLift: 1.8,
  sheetCarry: 0.45,
  sheetSize: 1.2,
  /** Spread of the launch speed about its mean (share): even in a rooster tail so it flies as one jet, ragged in a sheet. */
  tailJitter: 0.12,
  sheetJitter: 0.5,
  /** Spray life (s), size (m), launch speed share of the rider's speed, drag (1/s). */
  life: 0.7,
  size: 0.13,
  launch: 0.35,
  drag: 2.6,
  gravity: 6,
  /** Share of the rider's velocity edge spray keeps, so it falls behind; its rise (m/s) at most. */
  carry: 0.3,
  lift: 1.8,
  /** Landing puff: particles per m/s of impact, cap, and size. */
  puffPerImpact: 10,
  puffMax: 110,
  puffSize: 0.3,
  /** Good-landing reward burst (SnowSpray.burst): particles at strength 0 and 1. */
  burstMin: 24,
  burstMax: 80,
} as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The rider's sideways slide across the gear. */
export interface Slip {
  /** Horizontal speed across the heading (m/s). */
  speed: number;
  /** Angle between the travel line and the gear's long axis (rad, 0 to pi/2; riding switch counts as straight). */
  angle: number;
}

/** The lateral slip: the rider's horizontal velocity against the gear's heading. */
export function lateralSlip(s: Pick<RiderState, 'vel' | 'heading'>): Slip {
  const horiz = Math.hypot(s.vel.x, s.vel.z);
  const across = Math.abs(-Math.sin(s.heading) * s.vel.x + Math.cos(s.heading) * s.vel.z);
  if (!Number.isFinite(across) || !(horiz > 1e-6)) return { speed: 0, angle: 0 };
  return { speed: across, angle: Math.asin(Math.min(1, across / horiz)) };
}

/** 0 for a rooster tail, 1 for a wide sheet, from the slip angle (rad). */
export function sheetShare(slipAngle: number): number {
  return smoothstep(SPRAY.sheetFrom, SPRAY.sheetFull, slipAngle);
}

/**
 * Edge spray particles per second on the snow: SPRAY.perSlip for each m/s of lateral slip, plus the
 * rooster tail of a loaded carve (which fades as the slip turns the spray into a sheet).
 */
export function sprayRate(s: Pick<RiderState, 'vel' | 'heading' | 'carveG'>): number {
  const slip = lateralSlip(s);
  const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
  const carve = Math.min(1, Math.abs(s.carveG) / SPRAY.fullCarveG);
  const tail = SPRAY.carveRate * carve * carve * (1 - sheetShare(slip.angle)) * Math.min(1, speed / 8);
  return SPRAY.perSlip * slip.speed + (Number.isFinite(tail) ? tail : 0);
}

const VERT = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
varying float vAlpha;
uniform float uScale;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale / max(0.1, -mv.z);
  vAlpha = aAlpha;
}`;

const FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uShade;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  float a = (1.0 - r) * (1.0 - r) * vAlpha;
  // Lit from above-left: the lower right of each puff is a touch bluer.
  vec3 col = mix(uColor, uShade, clamp(0.5 + 0.5 * (d.x - d.y) * 0.7, 0.0, 1.0) * 0.6);
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}`;

export class SnowSpray {
  readonly points: Points;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly size0: Float32Array;
  private readonly alpha: Float32Array;
  private readonly size: Float32Array;
  private readonly geo: BufferGeometry;
  private readonly material: ShaderMaterial;
  private next = 0;
  private carry = 0;
  private wasAir = false;
  private seed = 1;
  private readonly edge = new Vector3();
  private readonly side = new Vector3();

  constructor() {
    const n = SPRAY.pool;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.age = new Float32Array(n).fill(1e9);
    this.life = new Float32Array(n).fill(1);
    this.size0 = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.size = new Float32Array(n);
    this.geo = new BufferGeometry();
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1).setUsage(DynamicDrawUsage));
    this.geo.setAttribute('aSize', new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.material = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
      uniforms: {
        uScale: { value: 600 },
        uColor: { value: new Color('#ffffff') },
        uShade: { value: new Color('#b9c9e0') },
      },
    });
    this.points = new Points(this.geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.points.name = 'snow-spray';
  }

  /** Viewport height in pixels times the projection's focal factor, so sizes are in metres. */
  setViewport(heightPx: number, fovDeg: number): void {
    const uScale = this.material.uniforms['uScale'];
    if (uScale) uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  private rand(): number {
    // Deterministic, so recorded runs are repeatable.
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number): void {
    const i = this.next;
    this.next = (this.next + 1) % SPRAY.pool;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.age[i] = 0;
    this.life[i] = life;
    this.size0[i] = size;
  }

  /**
   * The reward burst of a good landing (src/effects/landingFeel.ts landingPlan): a crown of powder thrown up
   * and out around the board, on top of the landing puff. `strength` 0..1 scales the count, height and reach.
   * Particles go into the shared pool, so a burst costs no allocation and no extra draw call. They live
   * under 0.6 s: the chase camera reaches the landing spot in about that, and puffs it flies through wash
   * the whole frame white.
   */
  burst(s: Pick<RiderState, 'pos' | 'vel'>, strength: number): void {
    const k = Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0));
    if (k <= 0) return;
    const count = Math.round(SPRAY.burstMin + (SPRAY.burstMax - SPRAY.burstMin) * k);
    for (let i = 0; i < count; i++) {
      const a = this.rand() * Math.PI * 2;
      const r = 0.3 + this.rand() * 0.5;
      const out = (0.8 + this.rand() * 1.6) * (0.7 + 0.6 * k);
      const up = (1.4 + this.rand() * 2.2) * (0.7 + 0.6 * k);
      this.emit(
        s.pos.x + Math.cos(a) * r,
        s.pos.y + 0.1,
        s.pos.z + Math.sin(a) * r,
        Math.cos(a) * out + s.vel.x * 0.7,
        up,
        Math.sin(a) * out + s.vel.z * 0.7,
        SPRAY.puffSize * (0.5 + this.rand() * 0.6) * (0.8 + 0.4 * k),
        SPRAY.life * (0.5 + this.rand() * 0.3),
      );
    }
  }

  clear(): void {
    this.age.fill(1e9);
    this.carry = 0;
    this.wasAir = false;
  }

  /**
   * Emits from the rider's state and moves every particle. `contacts` are the
   * board, or each ski, relative to the rider position (from the animator):
   * spray leaves the cutting edge of each.
   */
  update(s: RiderState, contacts: readonly GearContact[], dt: number): void {
    const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    if (s.mode === 'ground') {
      // Landing: a ring of powder thrown out around the board.
      if (this.wasAir && s.landImpact > 2) {
        const count = Math.min(SPRAY.puffMax, Math.round(s.landImpact * SPRAY.puffPerImpact));
        for (let k = 0; k < count; k++) {
          const a = this.rand() * Math.PI * 2;
          const r = 0.4 + this.rand() * 0.6;
          const out = 1.2 + this.rand() * 2.2 + s.landImpact * 0.15;
          this.emit(
            s.pos.x + Math.cos(a) * r,
            s.pos.y + 0.05,
            s.pos.z + Math.sin(a) * r,
            Math.cos(a) * out + s.vel.x * 0.5,
            0.8 + this.rand() * 1.8,
            Math.sin(a) * out + s.vel.z * 0.5,
            SPRAY.puffSize * (0.6 + this.rand() * 0.8),
            SPRAY.life * (0.9 + this.rand() * 0.8),
          );
        }
      }
      // Edge spray: the cutting edge is on the inside of the turn, where the rider leans. The base
      // throws the snow it cuts out of the turn, the other way, low; and keeping only a little of
      // the rider's speed it drops behind. (It used to fly inwards and up at half the rider's
      // speed, so on hard turns it ran along with the rider and hid the body.) A carve throws a thin
      // rooster tail off the tail of the edge; a skid a wide sheet off the whole edge.
      // Deep snow leaves a wake even on a flat base. Hard crust sheds only a fine mist.
      const powder = s.surface === 'powder';
      const hard = s.surface === 'ice' || s.surface === 'rock';
      const wake = powder ? Math.min(95, speed * 4) : 0;
      const rate = sprayRate(s) * (hard ? 0.32 : powder ? 1.45 : 1);
      this.carry += (rate + wake) * dt;
      if (this.carry >= 1 && contacts.length > 0) {
        const sign = s.edge >= 0 ? 1 : -1;
        const sheet = sheetShare(lateralSlip(s).angle);
        const fan = SPRAY.tailFan + (SPRAY.sheetFan - SPRAY.tailFan) * sheet;
        const lift = SPRAY.lift + (SPRAY.sheetLift - SPRAY.lift) * sheet;
        const carry = SPRAY.carry + (SPRAY.sheetCarry - SPRAY.carry) * sheet;
        const grow = (1 + (SPRAY.sheetSize - 1) * sheet) * (powder ? 1.55 : hard ? 0.7 : 1);
        const jitter = SPRAY.tailJitter + (SPRAY.sheetJitter - SPRAY.tailJitter) * sheet;
        while (this.carry >= 1) {
          this.carry -= 1;
          const c = contacts[Math.min(contacts.length - 1, Math.floor(this.rand() * contacts.length))] as GearContact;
          // Out of the turn: across the gear away from the cutting edge, level, turned within the fan.
          this.side.set(0, 0, -sign).applyQuaternion(c.q);
          this.side.y = 0;
          if (this.side.lengthSq() < 1e-6) this.side.set(-s.vel.z, 0, s.vel.x);
          this.side.normalize();
          const turn = (this.rand() * 2 - 1) * fan;
          const ct = Math.cos(turn);
          const st = Math.sin(turn);
          const ox = this.side.x * ct - this.side.z * st;
          const oz = this.side.x * st + this.side.z * ct;
          // Off the cutting edge: from the tail along the rooster tail's span, or anywhere along it for a sheet.
          // (A sheet thrown from the leading edge instead put 6% of a board's hockey stop on the torso, against
          // 0.4% from the cutting edge, both with the earlier 2.6 m/s rise: tests/unit/spray.test.ts.)
          const span = c.back * SPRAY.tailSpan + (c.back * (1 - SPRAY.tailSpan) + c.front) * sheet;
          const along = -c.back + this.rand() * span;
          this.edge.set(along, 0.01, sign * (c.halfWidth + 0.005)).applyQuaternion(c.q).add(c.pos);
          const out = SPRAY.launch * speed * 0.8 * (1 + (this.rand() * 2 - 1) * jitter);
          this.emit(
            s.pos.x + this.edge.x,
            s.pos.y + this.edge.y,
            s.pos.z + this.edge.z,
            ox * out + s.vel.x * carry,
            lift * (0.3 + this.rand() * 0.7),
            oz * out + s.vel.z * carry,
            SPRAY.size * (0.5 + this.rand()) * grow,
            SPRAY.life * (0.6 + this.rand() * 0.6),
          );
        }
      }
    } else {
      this.carry = 0;
    }
    this.wasAir = s.mode === 'air';

    const drag = Math.exp(-SPRAY.drag * dt);
    for (let i = 0; i < SPRAY.pool; i++) {
      const age = (this.age[i] ?? 1e9) + dt;
      this.age[i] = age;
      const t = age / (this.life[i] ?? 1);
      if (t >= 1) {
        this.alpha[i] = 0;
        this.size[i] = 0;
        continue;
      }
      const k = i * 3;
      const vy = ((this.vel[k + 1] ?? 0) - SPRAY.gravity * dt) * drag;
      const vx = (this.vel[k] ?? 0) * drag;
      const vz = (this.vel[k + 2] ?? 0) * drag;
      this.vel[k] = vx;
      this.vel[k + 1] = vy;
      this.vel[k + 2] = vz;
      this.pos[k] = (this.pos[k] ?? 0) + vx * dt;
      this.pos[k + 1] = (this.pos[k + 1] ?? 0) + vy * dt;
      this.pos[k + 2] = (this.pos[k + 2] ?? 0) + vz * dt;
      // Puffs grow as they spread and fade out.
      this.size[i] = (this.size0[i] ?? 0) * (1 + 1.1 * t);
      this.alpha[i] = 0.5 * Math.min(1, t * 8) * (1 - t) * (1 - t);
    }
    for (const name of ['position', 'aAlpha', 'aSize']) {
      const a = this.geo.getAttribute(name) as BufferAttribute;
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }
}

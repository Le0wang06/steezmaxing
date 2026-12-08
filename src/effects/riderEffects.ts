// Snow thrown up by the rider: spray off the edge in carves and skids, and a
// powder puff on landings. One pooled particle system, one draw call.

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
  pool: 520,
  /** Particles per second at full carve load and full skid. */
  carveRate: 120,
  skidRate: 240,
  /** Carve load (g) that counts as full. */
  fullCarveG: 1.6,
  /** Spray life (s), size (m), launch speed share of the rider's speed, drag (1/s). */
  life: 0.7,
  size: 0.13,
  launch: 0.35,
  drag: 2.6,
  gravity: 6,
  /** Share of the rider's velocity edge spray keeps, so it falls behind; its rise (m/s) at most. */
  carry: 0.3,
  lift: 1.8,
  /** Edge spray leaves the rear of each contact: the tail and this share of the front half. */
  frontShare: 0.35,
  /** Landing puff: particles per m/s of impact, cap, and size. */
  puffPerImpact: 10,
  puffMax: 110,
  puffSize: 0.3,
} as const;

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
      // speed, so on hard turns it ran along with the rider and hid the body.)
      const carve = Math.min(1, Math.abs(s.carveG) / SPRAY.fullCarveG);
      const rate = (SPRAY.carveRate * carve * carve + SPRAY.skidRate * s.skid) * Math.min(1, speed / 8);
      this.carry += rate * dt;
      if (this.carry >= 1 && contacts.length > 0) {
        const sign = s.edge >= 0 ? 1 : -1;
        while (this.carry >= 1) {
          this.carry -= 1;
          // Each particle leaves one contact's cutting edge, from its tail to just ahead of its middle.
          const c = contacts[Math.min(contacts.length - 1, Math.floor(this.rand() * contacts.length))] as GearContact;
          // Out of the turn: across the gear away from the cutting edge, level.
          this.side.set(0, 0, -sign).applyQuaternion(c.q);
          this.side.y = 0;
          if (this.side.lengthSq() < 1e-6) this.side.set(-s.vel.z, 0, s.vel.x);
          this.side.normalize();
          const along = -c.back + this.rand() * (c.back + c.front * SPRAY.frontShare);
          this.edge.set(along, 0.01, sign * (c.halfWidth + 0.005)).applyQuaternion(c.q).add(c.pos);
          const out = SPRAY.launch * speed * (0.4 + this.rand() * 0.8);
          this.emit(
            s.pos.x + this.edge.x,
            s.pos.y + this.edge.y,
            s.pos.z + this.edge.z,
            this.side.x * out + s.vel.x * SPRAY.carry,
            SPRAY.lift * (0.3 + this.rand() * 0.7),
            this.side.z * out + s.vel.z * SPRAY.carry,
            SPRAY.size * (0.5 + this.rand() + s.skid * 0.4),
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

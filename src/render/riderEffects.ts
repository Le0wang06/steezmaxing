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
  type Quaternion,
} from 'three';
import type { RiderState } from '../game/physics.ts';

export const SPRAY = {
  /** Particles in the pool. */
  pool: 520,
  /** Particles per second at full carve load and full skid. */
  carveRate: 160,
  skidRate: 420,
  /** Carve load (g) that counts as full. */
  fullCarveG: 1.6,
  /** Spray life (s), size (m), launch speed share of the rider's speed, drag (1/s). */
  life: 0.9,
  size: 0.22,
  launch: 0.35,
  drag: 2.6,
  gravity: 6,
  /** Landing puff: particles per m/s of impact, cap, and size. */
  puffPerImpact: 14,
  puffMax: 140,
  puffSize: 0.45,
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
   * Emits from the rider's state and moves every particle. `boardQ`/`boardPos`
   * are the board's pose relative to the rider position (from the animator).
   */
  update(s: RiderState, boardQ: Quaternion, boardPos: Vector3, dt: number): void {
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
      // Edge spray: thrown off the edge in contact, outwards and back along the turn.
      const carve = Math.min(1, Math.abs(s.carveG) / SPRAY.fullCarveG);
      const rate = (SPRAY.carveRate * carve * carve + SPRAY.skidRate * s.skid) * Math.min(1, speed / 8);
      this.carry += rate * dt;
      if (this.carry >= 1) {
        const sign = s.edge >= 0 ? 1 : -1;
        this.side.set(0, 0, sign).applyQuaternion(boardQ);
        this.side.y = Math.max(0.15, this.side.y);
        while (this.carry >= 1) {
          this.carry -= 1;
          const along = (this.rand() - 0.35) * 1.1;
          this.edge.set(along, 0.01, sign * 0.13).applyQuaternion(boardQ).add(boardPos);
          const out = SPRAY.launch * speed * (0.4 + this.rand() * 0.8);
          this.emit(
            s.pos.x + this.edge.x,
            s.pos.y + this.edge.y,
            s.pos.z + this.edge.z,
            this.side.x * out + s.vel.x * 0.55,
            this.side.y * out * 0.8 + 0.6 + this.rand() * 1.4,
            this.side.z * out + s.vel.z * 0.55,
            SPRAY.size * (0.5 + this.rand() + s.skid * 0.6),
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
      this.size[i] = (this.size0[i] ?? 0) * (1 + 1.6 * t);
      this.alpha[i] = 0.75 * Math.min(1, t * 8) * (1 - t) * (1 - t);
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

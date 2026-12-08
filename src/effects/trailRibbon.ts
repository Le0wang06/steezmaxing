// Fallback tracks: a ribbon laid on the snow along each line of stamps that
// darkens the lit snow under it (multiply blend) a little towards blue,
// fading with age. It implements the
// same SnowTrails interface as the terrain's pressed-in grooves, so either can
// be wired into the game.

import { BufferAttribute, BufferGeometry, Color, CustomBlending, DstColorFactor, DynamicDrawUsage, Mesh, ShaderMaterial, ZeroFactor } from 'three';
import type { SnowTrails, TrailStamp } from './snowTrailsApi.ts';

export const RIBBON = {
  /** Points kept per line (ring buffer) and lines kept at once. */
  points: 420,
  lines: 4,
  /** A new point every this many metres along the line. */
  spacing: 0.35,
  /** A stamp further than this from every line's end starts a new line (m). */
  join: 1.6,
  /** Lift above the snow surface to avoid z-fighting (m). */
  lift: 0.025,
  /** Seconds a track takes to fade out. */
  fade: 40,
} as const;

interface Line {
  /** Ring of points: x, y, z, dirX, dirZ, width, depth, time. */
  readonly data: Float32Array;
  head: number;
  count: number;
  lastX: number;
  lastZ: number;
  lastStamp: number;
}

const STRIDE = 8;

const VERT = /* glsl */ `
attribute float aShade;
varying float vShade;
varying float vEdge;
attribute float aEdge;
void main() {
  vShade = aShade;
  vEdge = aEdge;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vShade;
varying float vEdge;
void main() {
  // Darkest in the middle of the groove, a light lip at each side.
  // Multiplied onto the snow: 1 leaves it as it is, uColor is the deepest groove.
  float x = abs(vEdge);
  float groove = (1.0 - smoothstep(0.5, 1.0, x)) * vShade;
  gl_FragColor = vec4(mix(vec3(1.0), uColor, groove), 1.0);
}`;

export class RibbonTrails implements SnowTrails {
  readonly mesh: Mesh;
  private readonly lines: Line[] = [];
  private readonly geo = new BufferGeometry();
  private readonly pos: Float32Array;
  private readonly shade: Float32Array;
  private readonly edge: Float32Array;
  private readonly material: ShaderMaterial;
  private readonly heightAt: (x: number, z: number) => number;
  private time = 0;
  private dirty = false;

  constructor(heightAt: (x: number, z: number) => number) {
    this.heightAt = heightAt;
    const verts = RIBBON.lines * RIBBON.points * 2;
    this.pos = new Float32Array(verts * 3);
    this.shade = new Float32Array(verts);
    this.edge = new Float32Array(verts);
    const index: number[] = [];
    for (let l = 0; l < RIBBON.lines; l++) {
      for (let i = 0; i < RIBBON.points - 1; i++) {
        const a = (l * RIBBON.points + i) * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    this.geo.setIndex(index);
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.geo.setAttribute('aShade', new BufferAttribute(this.shade, 1).setUsage(DynamicDrawUsage));
    this.geo.setAttribute('aEdge', new BufferAttribute(this.edge, 1).setUsage(DynamicDrawUsage));
    this.material = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: CustomBlending,
      // result = src * dst: a multiply.
      blendSrc: DstColorFactor,
      blendDst: ZeroFactor,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: { uColor: { value: new Color(0.8, 0.84, 0.93) } },
    });
    this.mesh = new Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.name = 'snow-tracks';
    for (let l = 0; l < RIBBON.lines; l++) {
      this.lines.push({ data: new Float32Array(RIBBON.points * STRIDE), head: 0, count: 0, lastX: 0, lastZ: 0, lastStamp: -1e9 });
    }
  }

  /** Advances the fade clock (seconds); call once per frame with the frame time. */
  tick(dt: number): void {
    this.time += dt;
  }

  stamp(s: TrailStamp): void {
    // Join the nearest line whose end is close; otherwise reuse the stalest line.
    let best: Line | null = null;
    let bestD: number = RIBBON.join;
    for (const l of this.lines) {
      if (l.count === 0 || this.time - l.lastStamp > 0.25) continue;
      const d = Math.hypot(s.x - l.lastX, s.z - l.lastZ);
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    }
    if (!best) {
      best = this.lines.reduce((a, b) => (a.lastStamp <= b.lastStamp ? a : b));
      best.count = 0;
      best.head = 0;
    } else if (bestD < RIBBON.spacing) {
      best.lastStamp = this.time;
      return;
    }
    const i = best.head;
    best.data.set([s.x, this.heightAt(s.x, s.z), s.z, s.dirX, s.dirZ, s.width, s.depth, this.time], i * STRIDE);
    best.head = (best.head + 1) % RIBBON.points;
    best.count = Math.min(RIBBON.points, best.count + 1);
    best.lastX = s.x;
    best.lastZ = s.z;
    best.lastStamp = this.time;
    this.dirty = true;
  }

  follow(): void {
    // The ribbon lives in world space; it only needs rebuilding when stamps arrive or fade.
    this.rebuild();
  }

  clear(): void {
    for (const l of this.lines) {
      l.count = 0;
      l.head = 0;
      l.lastStamp = -1e9;
    }
    this.dirty = true;
    this.rebuild();
  }

  private rebuild(): void {
    if (!this.dirty && Math.floor(this.time * 4) === Math.floor((this.time - 0.016) * 4)) return;
    this.dirty = false;
    this.shade.fill(0);
    this.lines.forEach((l, li) => {
      const base = li * RIBBON.points * 2;
      for (let k = 0; k < RIBBON.points; k++) {
        const v = base + k * 2;
        if (k >= l.count) {
          // Collapse unused vertices onto the last point so they draw nothing.
          this.shade[v] = 0;
          this.shade[v + 1] = 0;
          continue;
        }
        // Oldest first.
        const ri = (l.head - l.count + k + RIBBON.points) % RIBBON.points;
        const o = ri * STRIDE;
        const x = l.data[o] ?? 0;
        const y = (l.data[o + 1] ?? 0) + RIBBON.lift;
        const z = l.data[o + 2] ?? 0;
        const dx = l.data[o + 3] ?? 1;
        const dz = l.data[o + 4] ?? 0;
        const hw = (l.data[o + 5] ?? 0.2) / 2;
        const depth = l.data[o + 6] ?? 0;
        const age = this.time - (l.data[o + 7] ?? 0);
        const fade = Math.max(0, 1 - age / RIBBON.fade) * Math.min(1, depth / 0.03);
        // Across the line: perpendicular to its direction in the ground plane.
        this.pos.set([x - dz * hw, y, z + dx * hw, x + dz * hw, y, z - dx * hw], v * 3);
        const ends = k === 0 || k === l.count - 1 ? 0 : 1;
        this.shade[v] = fade * ends;
        this.shade[v + 1] = fade * ends;
        this.edge[v] = -1;
        this.edge[v + 1] = 1;
      }
      // Unused tail: copy the last used vertex pair so the strip has no stray triangles.
      if (l.count > 0) {
        for (let k = l.count; k < RIBBON.points; k++) {
          const v = base + k * 2;
          const last = base + (l.count - 1) * 2;
          this.pos.copyWithin(v * 3, last * 3, last * 3 + 6);
        }
      } else {
        this.pos.fill(0, base * 3, (base + RIBBON.points * 2) * 3);
      }
    });
    for (const name of ['position', 'aShade', 'aEdge']) (this.geo.getAttribute(name) as BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }
}

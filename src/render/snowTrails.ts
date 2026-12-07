// Tracks in the snow (after SNOWFLOW's trail map): a 2048 x 2048 half-float
// "press" map over 80 m around the rider holds how deep the snow is pushed
// down (metres) at each 4 cm texel. Contacts are drawn into it as soft
// oriented quads with MAX blending, so overlapping stamps never dig deeper
// than the deepest one. When the rider moves on, the map is scrolled by whole
// texels so existing tracks stay put in the world, and every so often the
// whole map decays a little (about 70% of a track's depth is left after a
// minute).
//
// The terrain shader reads the map near the camera: the groove floor is a
// slightly darker, bluer snow, its walls and the small raised berms either
// side come from the map's gradient as a normal perturbation. The terrain mesh
// is 13 m between vertices, far too coarse to displace 10 cm grooves, and the
// physics keeps sampling the exact triangles.

import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  MaxEquation,
  Mesh,
  OneFactor,
  OrthographicCamera,
  RawShaderMaterial,
  RedFormat,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from 'three';
import type { SnowTrails, TrailStamp } from './snowTrailsApi.ts';

export const TRAIL_RES = 2048;
export const TRAIL_SIZE_M = 80;
/** Fraction of depth kept per second: 0.7 after 60 s. */
export const TRAIL_KEEP_PER_S = Math.pow(0.7, 1 / 60);
/** The map recentres once the rider is this far (m) from its centre. */
const RECENTRE_M = 12;
const DECAY_EVERY_S = 0.5;
const MAX_STAMPS = 512;
const MIN_LENGTH_M = 0.35;
/** Soft edge drawn past each stamp's half width (two texels), faded out in the stamp shader. */
const EDGE_MARGIN_M = (TRAIL_SIZE_M / TRAIL_RES) * 2;

/** Uniforms the terrain shader reads; shared objects, updated in place. */
export const trailUniforms = {
  uTrail: { value: null as Texture | null },
  /** World x, z of the map's (0, 0) corner. */
  uTrailOrigin: { value: new Vector2() },
  uTrailSize: { value: TRAIL_SIZE_M },
  /** 1 while tracks are drawn, 0 when the quality level turns them off. */
  uTrailOn: { value: 0 },
};

export interface SnowTrailsRenderer {
  /** Draws pending stamps and scrolls or decays the map; once per rendered frame, before the scene. */
  update(): void;
  setEnabled(on: boolean): void;
  readonly enabled: boolean;
  /** Stamps drawn since the start, for tests. */
  readonly stampCount: number;
}

/** Texel-snapped origin for a map centred near (x, z). */
export function trailOriginFor(x: number, z: number): [number, number] {
  const texel = TRAIL_SIZE_M / TRAIL_RES;
  // Snap to 8-texel steps so scrolling copies whole texels.
  const step = texel * 8;
  return [Math.round((x - TRAIL_SIZE_M / 2) / step) * step, Math.round((z - TRAIL_SIZE_M / 2) / step) * step];
}

/** The four corners (world x, z) of a stamp quad: `length` along the direction, `width` across. */
export function stampCorners(s: TrailStamp, length: number): Array<[number, number]> {
  const dl = Math.hypot(s.dirX, s.dirZ) || 1;
  const ax = s.dirX / dl;
  const az = s.dirZ / dl;
  // Across: perpendicular in the ground plane. A margin of soft edge is added either side.
  const px = -az;
  const pz = ax;
  const hl = length / 2;
  const hw = s.width / 2;
  return [
    [s.x - ax * hl - px * hw, s.z - az * hl - pz * hw],
    [s.x + ax * hl - px * hw, s.z + az * hl - pz * hw],
    [s.x + ax * hl + px * hw, s.z + az * hl + pz * hw],
    [s.x - ax * hl + px * hw, s.z - az * hl + pz * hw],
  ];
}

const STAMP_VERT = /* glsl */ `
precision highp float;
attribute vec2 position;
attribute vec4 stamp; // across (m from the centre line), along (-1..1), depth (m), half width (m)
varying vec4 vStamp;
uniform vec2 uOrigin;
uniform float uSize;
void main() {
  vStamp = stamp;
  vec2 uv = (position - uOrigin) / uSize;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const STAMP_FRAG = /* glsl */ `
precision highp float;
varying vec4 vStamp;
void main() {
  // A rounded U-shaped groove across the contact, soft at its ends. Its edge is widened to at
  // least a texel and a half, so a ski's 8 cm groove (two texels) comes out as a smooth line
  // instead of a row of beads where the quads catch the texel grid.
  float hw = vStamp.w;
  float soft = ${((TRAIL_SIZE_M / TRAIL_RES) * 1.5).toFixed(4)};
  float d = abs(vStamp.x);
  float u = sqrt(max(1.0 - (d * d) / (hw * hw), 0.0));
  float edge = 1.0 - smoothstep(max(hw - soft, 0.0), hw + soft * 0.5, d);
  float across = max(u, edge * 0.85);
  float along = 1.0 - smoothstep(0.75, 1.0, abs(vStamp.y));
  gl_FragColor = vec4(vStamp.z * across * along, 0.0, 0.0, 1.0);
}`;

const COPY_VERT = /* glsl */ `
precision highp float;
attribute vec2 position;
varying vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const COPY_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uPrev;
uniform vec2 uShift;
uniform float uKeep;
varying vec2 vUv;
void main() {
  vec2 uv = vUv + uShift;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  gl_FragColor = vec4(texture2D(uPrev, uv).r * uKeep * inside, 0.0, 0.0, 1.0);
}`;

class TrailMap implements SnowTrails, SnowTrailsRenderer {
  private readonly renderer: WebGLRenderer;
  private targets: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private current = 0;
  private readonly origin = new Vector2();
  private readonly pendingOrigin = new Vector2();
  private readonly pending: TrailStamp[] = [];
  private readonly stampScene = new Scene();
  private readonly stampMesh: Mesh;
  private readonly stampGeo: BufferGeometry;
  private readonly stampMat: RawShaderMaterial;
  private readonly copyScene = new Scene();
  private readonly copyMat: RawShaderMaterial;
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private lastDecay = -1;
  private needsClear = true;
  private on = false;
  private stamps = 0;

  constructor(renderer: WebGLRenderer) {
    this.renderer = renderer;
    this.stampGeo = new BufferGeometry();
    this.stampGeo.setAttribute('position', new BufferAttribute(new Float32Array(MAX_STAMPS * 4 * 2), 2));
    this.stampGeo.setAttribute('stamp', new BufferAttribute(new Float32Array(MAX_STAMPS * 4 * 4), 4));
    const idx = new Uint16Array(MAX_STAMPS * 6);
    for (let k = 0; k < MAX_STAMPS; k++) idx.set([k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3], k * 6);
    this.stampGeo.setIndex(new BufferAttribute(idx, 1));
    // 2D clip-space helpers: the renderer would compute (NaN) bounds from 2-component positions for sorting.
    this.stampGeo.boundingSphere = new Sphere(new Vector3(), Infinity);
    this.stampMat = new RawShaderMaterial({
      vertexShader: STAMP_VERT,
      fragmentShader: STAMP_FRAG,
      uniforms: { uOrigin: { value: this.origin }, uSize: { value: TRAIL_SIZE_M } },
      blending: CustomBlending,
      blendEquation: MaxEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      depthTest: false,
      depthWrite: false,
    });
    this.stampMesh = new Mesh(this.stampGeo, this.stampMat);
    this.stampMesh.frustumCulled = false;
    this.stampScene.add(this.stampMesh);
    const quad = new BufferGeometry();
    quad.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), 2));
    quad.boundingSphere = new Sphere(new Vector3(), Infinity);
    this.copyMat = new RawShaderMaterial({
      vertexShader: COPY_VERT,
      fragmentShader: COPY_FRAG,
      uniforms: { uPrev: { value: null }, uShift: { value: new Vector2() }, uKeep: { value: 1 } },
      depthTest: false,
      depthWrite: false,
    });
    const copy = new Mesh(quad, this.copyMat);
    copy.frustumCulled = false;
    this.copyScene.add(copy);
  }

  get enabled(): boolean {
    return this.on;
  }

  get stampCount(): number {
    return this.stamps;
  }

  setEnabled(on: boolean): void {
    this.on = on;
    trailUniforms.uTrailOn.value = on ? 1 : 0;
    if (on && !this.targets) {
      const make = (): WebGLRenderTarget => {
        const t = new WebGLRenderTarget(TRAIL_RES, TRAIL_RES, { type: HalfFloatType, format: RedFormat, depthBuffer: false });
        t.texture.minFilter = LinearFilter;
        t.texture.magFilter = LinearFilter;
        t.texture.generateMipmaps = false;
        return t;
      };
      this.targets = [make(), make()];
      this.needsClear = true;
    }
    if (!on && this.targets) {
      for (const t of this.targets) t.dispose();
      this.targets = null;
      trailUniforms.uTrail.value = null;
    }
    this.pending.length = 0;
  }

  stamp(s: TrailStamp): void {
    if (!this.on) return;
    if (!Number.isFinite(s.x) || !Number.isFinite(s.z) || !(s.width > 0)) return;
    if (this.pending.length >= MAX_STAMPS) this.pending.shift();
    this.pending.push({ ...s, depth: Math.min(0.15, Math.max(0, s.depth)) });
  }

  follow(x: number, z: number): void {
    const cx = this.pendingOrigin.x + TRAIL_SIZE_M / 2;
    const cz = this.pendingOrigin.y + TRAIL_SIZE_M / 2;
    if (this.needsClear || Math.hypot(x - cx, z - cz) > RECENTRE_M) {
      const [ox, oz] = trailOriginFor(x, z);
      this.pendingOrigin.set(ox, oz);
    }
  }

  clear(): void {
    this.needsClear = true;
    this.pending.length = 0;
  }

  update(): void {
    const targets = this.targets;
    if (!this.on || !targets) return;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    const now = performance.now() / 1000;
    if (this.needsClear) {
      for (const t of targets) {
        r.setRenderTarget(t);
        r.setClearColor(0x000000, 0);
        r.clear(true, false, false);
      }
      this.origin.copy(this.pendingOrigin);
      this.needsClear = false;
      this.lastDecay = now;
    }
    const shifted = !this.pendingOrigin.equals(this.origin);
    const decayDue = now - this.lastDecay > DECAY_EVERY_S;
    if (shifted || decayDue) {
      // Copy into the other target, shifted to the new origin and decayed for the time since the last copy.
      const src = targets[this.current];
      const dst = targets[1 - this.current];
      if (src && dst) {
        (this.copyMat.uniforms['uPrev'] as { value: Texture | null }).value = src.texture;
        (this.copyMat.uniforms['uShift'] as { value: Vector2 }).value.set(
          (this.pendingOrigin.x - this.origin.x) / TRAIL_SIZE_M,
          (this.pendingOrigin.y - this.origin.y) / TRAIL_SIZE_M,
        );
        (this.copyMat.uniforms['uKeep'] as { value: number }).value = Math.pow(TRAIL_KEEP_PER_S, now - this.lastDecay);
        r.setRenderTarget(dst);
        r.render(this.copyScene, this.camera);
        this.current = 1 - this.current;
        this.origin.copy(this.pendingOrigin);
        this.lastDecay = now;
      }
    }
    if (this.pending.length > 0) {
      const pos = this.stampGeo.getAttribute('position') as BufferAttribute;
      const st = this.stampGeo.getAttribute('stamp') as BufferAttribute;
      const n = this.pending.length;
      for (let k = 0; k < n; k++) {
        const s = this.pending[k];
        if (!s) continue;
        // The quad reaches a soft margin past the groove's edge, which the fragment shader fades out.
        const hw = s.width / 2;
        const reach = hw + EDGE_MARGIN_M;
        const corners = stampCorners({ ...s, width: reach * 2 }, Math.max(MIN_LENGTH_M, s.width));
        const across = [-reach, -reach, reach, reach];
        const along = [-1, 1, 1, -1];
        corners.forEach(([x, z], c) => {
          pos.setXY(k * 4 + c, x, z);
          st.setXYZW(k * 4 + c, across[c] ?? 0, along[c] ?? 0, s.depth, hw);
        });
      }
      pos.needsUpdate = true;
      st.needsUpdate = true;
      pos.addUpdateRange(0, n * 4 * 2);
      st.addUpdateRange(0, n * 4 * 4);
      this.stampGeo.setDrawRange(0, n * 6);
      const target = targets[this.current];
      if (target) {
        r.setRenderTarget(target);
        r.render(this.stampScene, this.camera);
      }
      this.stamps += n;
      this.pending.length = 0;
    }
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;
    trailUniforms.uTrail.value = targets[this.current]?.texture ?? null;
    trailUniforms.uTrailOrigin.value.copy(this.origin);
  }
}

export function createSnowTrails(renderer: WebGLRenderer): SnowTrails & SnowTrailsRenderer {
  return new TrailMap(renderer);
}

// Instanced rocks for streamed tiles (placed by rockPlacement.ts in the terrain worker).
//
// One unit rock, lumpy and faceted, in two levels of detail: a near mesh (a once-subdivided icosahedron, eighty
// triangles) and a far one (twenty). They cross-fade with complementary screen-door dither, as the
// trees do, and the far one fades out with distance. Each tile's rocks are split into quarters so distance
// and frustum culling work per quarter.
//
// Shading matches the terrain's rock (src/terrain/terrainStyle.ts): flat-shaded cut faces, each painted its
// own tone from the shared palette (artStyle.ts), warmer turned to the sun and cooler away, whole faces of
// snow on the ones turned up, the tile's baked sun visibility (a rock in a mountain's shadow is in shadow)
// and the shared aerial perspective.

import {
  DynamicDrawUsage,
  MeshDepthMaterial,
  RGBADepthPacking,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshStandardMaterial,
  Sphere,
  Vector3,
  Vector4,
  type BufferGeometry,
} from 'three';
import { mulberry32 } from '../core/rng.ts';
import { AERIAL_GLSL, sceneUniforms } from '../rendering/sceneUniforms.ts';
import { FACET_LIGHT_TINT, PALETTE, glslRgb } from './artStyle.ts';
import { ROCK_SPLIT, type RockInstances } from './rockPlacement.ts';
import type { TreeTileInputs } from './trees.ts';
import { ROCK_DETAIL_GLSL, loadRockDetail, rockDetailUniforms } from './rockDetail.ts';

/** A lumpy unit rock (radius about 1, bottom near y = -1): an icosahedron pushed about by a few seeded lumps. */
export function rockGeometry(detail: number, seed = 7): BufferGeometry {
  const g = new IcosahedronGeometry(1, detail);
  const pos = g.getAttribute('position');
  const rand = mulberry32(seed);
  // A few planes cut the rock (flattened faces read as fractured stone), plus low-frequency lumps.
  const cuts: Array<[number, number, number, number]> = [];
  // Nine planes cut deep: big flat faces and hard edges, the fractured block the flat shading shows off.
  for (let k = 0; k < 9; k++) {
    const a = rand() * Math.PI * 2;
    const b = (rand() - 0.3) * Math.PI;
    cuts.push([Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b), 0.5 + rand() * 0.26]);
  }
  const lumps: Array<[number, number, number, number]> = [];
  for (let k = 0; k < 5; k++) lumps.push([rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1, 0.1 + rand() * 0.12]);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    let r = 1;
    for (const [lx, ly, lz, amp] of lumps) r += amp * Math.max(0, x * lx + y * ly + z * lz);
    x *= r;
    y *= r;
    z *= r;
    for (const [cx, cy, cz, d] of cuts) {
      const s = x * cx + y * cy + z * cz;
      if (s > d) {
        x -= (s - d) * cx;
        y -= (s - d) * cy;
        z -= (s - d) * cz;
      }
    }
    // The bottom is flatter (it sits in the ground).
    if (y < -0.55) y = -0.55 + (y + 0.55) * 0.4;
    pos.setXYZ(i, x, y, z);
  }
  // Renormalise to radius ~1 vertically: bottom at -1 after the instance's lift (see rockInstances).
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    minY = Math.min(minY, pos.getY(i));
    maxY = Math.max(maxY, pos.getY(i));
  }
  const sy = 2 / (maxY - minY);
  for (let i = 0; i < pos.count; i++) pos.setY(i, (pos.getY(i) - minY) * sy - 1);
  g.computeVertexNormals();
  return g;
}

/**
 * Fade distances shared by every rock material: x, y fade in, z, w fade out (metres). The near mesh fades
 * out where the far one fades in.
 */
export const rockRanges = {
  near: { value: new Vector4(-1, 0, 200, 260) },
  far: { value: new Vector4(200, 260, 1400, 1800) },
};

export function setRockRanges(nearEnd: number, farEnd: number): void {
  const band = Math.max(15, nearEnd * 0.2);
  if (nearEnd <= 0) {
    rockRanges.near.value.set(-1, 0, -1, 0);
    rockRanges.far.value.set(-1, 0, farEnd * 0.8, farEnd);
    return;
  }
  rockRanges.near.value.set(-1, 0, nearEnd - band, nearEnd);
  rockRanges.far.value.set(nearEnd - band, nearEnd, farEnd * 0.8, farEnd);
}

/**
 * Every rock its own shape from the one unit rock, at no cost in draw calls: the vertex shader swells it
 * on one side and pinches it on another, stretches it along a seeded horizontal axis and squats it into
 * a slab or stands it up as a block, all seeded by where the rock stands (so near and far agree). The
 * bottom stays at y = -1, in the ground. Flat shading takes its faces from the moved positions.
 */
const ROCK_SHAPE_GLSL = /* glsl */ `
{
  vec3 o = instanceMatrix[3].xyz;
  float s1 = fract(sin(dot(o.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float s2 = fract(s1 * 7.13 + 0.37);
  float s3 = fract(s1 * 13.7 + 0.71);
  vec3 dir = normalize(transformed + vec3(0.0, 1e-4, 0.0));
  vec3 a1 = normalize(vec3(s1 - 0.5, s2 - 0.3, s3 - 0.5));
  vec3 a2 = normalize(vec3(s3 - 0.5, 0.4 - s1, s2 - 0.5));
  float r = 1.0 + 0.3 * max(0.0, dot(dir, a1)) - 0.2 * max(0.0, dot(dir, a2));
  transformed.xz *= r;
  transformed.y = (transformed.y + 1.0) * mix(0.6, 1.25, s2) * r - 1.0;
  float ang = s3 * 6.2832;
  vec2 ax = vec2(cos(ang), sin(ang));
  transformed.xz += ax * dot(transformed.xz, ax) * mix(-0.1, 0.3, s1);
}`;

/** Share of the sun the snow round a rock throws back onto its sides and underside. */
export const ROCK_BOUNCE = 0.07;

/** The shadow pass draws the same shapes (the default depth material would cast the unshaped rock). */
function rockDepthMaterial(): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
${ROCK_SHAPE_GLSL}`);
  };
  material.customProgramCacheKey = () => 'steez-rock-depth-v1';
  return material;
}

const ROCK_COLOUR_GLSL = /* glsl */ `
float stzRockHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float stzRockNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(stzRockHash(i), stzRockHash(i + vec3(1, 0, 0)), f.x),
                 mix(stzRockHash(i + vec3(0, 1, 0)), stzRockHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(stzRockHash(i + vec3(0, 0, 1)), stzRockHash(i + vec3(1, 0, 1)), f.x),
                 mix(stzRockHash(i + vec3(0, 1, 1)), stzRockHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/**
 * The rock material. Near: one mesh for the rocks around the camera from every tile, its baked sun visibility
 * per instance (instance colour b). Far: per tile, the baked sun read from the tile's detail texture.
 */
function rockMaterial(lod: 'near' | 'far', tile: TreeTileInputs | null): MeshStandardMaterial {
  // Flat shaded: each cut face lit as one plane, the stylised look (and the colour reads the face too).
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0, flatShading: true });
  material.fog = false;
  void loadRockDetail(null);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sceneUniforms, rockDetailUniforms);
    shader.uniforms['uRange'] = lod === 'near' ? rockRanges.near : rockRanges.far;
    if (tile) {
      shader.uniforms['uDetail'] = { value: tile.detail };
      shader.uniforms['uTileOrigin'] = { value: tile.origin };
      shader.uniforms['uInvSpacing'] = { value: 1 / tile.spacing };
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform vec4 uRange;
varying float vStzFade;
varying vec3 vStzWorldPos;
varying vec3 vStzWorldNormal;
varying vec2 vStzBase;
varying vec3 vStzLook;`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${ROCK_SHAPE_GLSL}`)
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
{
  vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vStzBase = base.xz;
  vStzLook = instanceColor;
  float d = distance(base, cameraPosition);
  float fade = smoothstep(uRange.x, uRange.y, d) * (1.0 - smoothstep(uRange.z, uRange.w, d));
  vStzFade = fade;
  vStzWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vStzWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
  if (fade <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying float vStzFade;
varying vec3 vStzWorldPos;
varying vec3 vStzWorldNormal;
varying vec2 vStzBase;
varying vec3 vStzLook;
${tile ? 'uniform sampler2D uDetail;\nuniform vec2 uTileOrigin;\nuniform float uInvSpacing;' : ''}
uniform float uSunScale;
uniform vec3 uSunDir;
float stzRockSnow = 0.0;
float stzRockFaceY = 0.0;
vec3 stzRockBent = vec3(0.0);
${ROCK_COLOUR_GLSL}
${ROCK_DETAIL_GLSL}
${AERIAL_GLSL}
float stzBayerR(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.0));
  int i = q.x + q.y * 4;
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[i]) + 0.5) / 16.0;
}`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        /* glsl */ `#include <clipping_planes_fragment>
{
  float b = stzBayerR(gl_FragCoord.xy);
  ${lod === 'far' ? 'b = 1.0 - b;' : ''}
  if (vStzFade < b) discard;
}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
  vec3 p = vStzWorldPos;
  // The cut face under this pixel (flat shading), turned to agree with the smooth normal.
  vec3 fn = normalize(cross(dFdx(p), dFdy(p)));
  if (dot(fn, vStzWorldNormal) < 0.0) fn = -fn;
  // Each face takes its own tone and hue from the palette (artStyle.ts), as the terrain's rock blocks do.
  float facet = stzRockHash(floor(fn * 7.0) + floor(vStzLook.x * 13.0));
  float grain = stzRockNoise(p * 1.3) - 0.5;
  // The scanned rock face within ~140 m: its relief bends the normal, its light and dark mark the stone.
  vec4 scan = stzRockDetail(p, fn, 1.0 - smoothstep(70.0, 140.0, distance(p, cameraPosition)));
  stzRockBent = scan.xyz;
  stzRockFaceY = fn.y;
  float tone = clamp(0.42 + (facet - 0.5) * 0.6 + (vStzLook.x - 0.5) * 0.35 + grain * 0.18, 0.0, 1.0);
  float hue = fract(facet * 7.31 + vStzLook.x * 3.17);
  vec3 rock = tone < 0.5 ? mix(${glslRgb(PALETTE.rockDark)}, ${glslRgb(PALETTE.rockMid)}, tone * 2.0) : mix(${glslRgb(PALETTE.rockMid)}, ${glslRgb(PALETTE.rockLight)}, tone * 2.0 - 1.0);
  rock = mix(rock, ${glslRgb(PALETTE.rockWarm)} * (0.55 + 0.6 * tone), smoothstep(0.78, 0.95, hue) * 0.7);
  rock = mix(rock, ${glslRgb(PALETTE.rockCool)} * (0.6 + 0.6 * tone), (1.0 - smoothstep(0.1, 0.3, hue)) * 0.7);
  rock *= clamp(1.0 + scan.w * 1.7, 0.3, 1.7);
  rock *= mix(${glslRgb(FACET_LIGHT_TINT.cool)}, ${glslRgb(FACET_LIGHT_TINT.warm)}, smoothstep(-0.15, 0.55, dot(fn, uSunDir)));
  // A snow cap: on the faces turned up, its edge wandering across them (noise, and the smooth normal, so a
  // cap drapes over several facets rather than filling whole ones), more in the scan's cracks, more on rocks
  // that hold more.
  float drape = mix(fn.y, normalize(vStzWorldNormal).y, 0.4);
  float load = drape + (vStzLook.y - 0.4) * 0.8 + (stzRockNoise(p * 0.9 + 7.0) - 0.5) * 0.3 - scan.w * 0.35;
  float lw = 0.015 + fwidth(load) * 0.5;
  stzRockSnow = smoothstep(0.5 - lw, 0.5 + lw, load);
  diffuseColor.rgb = mix(rock, ${glslRgb(PALETTE.ledgeSnow)}, stzRockSnow);
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
normal = normalize(mix(normal, (viewMatrix * vec4(stzRockBent, 0.0)).xyz, 1.0 - stzRockSnow));`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(0.9, 0.72, stzRockSnow);`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
{
${
  tile
    ? `  vec2 px = (vStzBase - uTileOrigin) * uInvSpacing;
  vec4 det = texture2D(uDetail, (px + 0.5) / 257.0);
  float sunVis = det.a;
  float ao = det.b;`
    : `  float sunVis = vStzLook.z;
  float ao = 1.0;`
}
  reflectedLight.directDiffuse *= sunVis * uSunScale;
  reflectedLight.directSpecular *= sunVis * uSunScale;
  reflectedLight.indirectDiffuse *= mix(1.0, ao, 0.7);
#if NUM_DIR_LIGHTS > 0
  // Sunlight thrown back up off the snow round the rock onto its sides and undersides: rock in a snowfield
  // is never as dark as rock against rock.
  reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[0].color * (0.5 - 0.5 * stzRockFaceY) * ${ROCK_BOUNCE.toFixed(3)} * (1.0 - stzRockSnow) * mix(0.4, 1.0, sunVis) * uSunScale;
#endif
}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = stzAerial(outgoingLight, vStzWorldPos);
#include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => `steez-rock-v3-${lod}`;
  return material;
}

let nearGeometry: BufferGeometry | null = null;
let farGeometry: BufferGeometry | null = null;

/** Shared rock geometries (built once, while loading). */
export function rockGeometries(): { near: BufferGeometry; far: BufferGeometry } {
  nearGeometry ??= rockGeometry(1);
  farGeometry ??= rockGeometry(0);
  return { near: nearGeometry, far: farGeometry };
}

interface RockChunk {
  readonly far: InstancedMesh;
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
}

export interface TileRocks {
  readonly group: Group;
  readonly chunks: RockChunk[];
  readonly material: MeshStandardMaterial;
}

/**
 * A tile's far rocks: per quarter, its rocks of at least ROCK.farMinSizeM (they come first in each quarter),
 * twenty triangles each. Small rocks are drawn only by NearRocks.
 */
export function createTileRocks(draw: RockInstances, tile: TreeTileInputs, tileMetres: number, yRange: readonly [number, number]): TileRocks {
  const group = new Group();
  group.name = 'rocks';
  const { far: gFar } = rockGeometries();
  const material = rockMaterial('far', tile);
  const chunks: RockChunk[] = [];
  const half = tileMetres / ROCK_SPLIT / 2;
  for (let q = 0; q < ROCK_SPLIT * ROCK_SPLIT; q++) {
    const from = draw.offsets[q] ?? 0;
    const n = draw.farCounts[q] ?? 0;
    if (n <= 0) continue;
    const far = new InstancedMesh(gFar, material, 0);
    far.instanceMatrix = new InstancedBufferAttribute(draw.matrices.subarray(from * 16, (from + n) * 16), 16);
    // The looks ride in the instance colour; the material reads them and sets its own colour.
    far.instanceColor = new InstancedBufferAttribute(draw.looks.subarray(from * 3, (from + n) * 3), 3);
    far.count = n;
    far.receiveShadow = true;
    far.name = 'rocks-far';
    const bi = q % ROCK_SPLIT;
    const bj = Math.floor(q / ROCK_SPLIT);
    const cx = tile.origin.x + (bi * 2 + 1) * half;
    const cz = tile.origin.y + (bj * 2 + 1) * half;
    far.boundingSphere = new Sphere(new Vector3(cx, (yRange[0] + yRange[1]) / 2, cz), Math.hypot(half * Math.SQRT2, (yRange[1] - yRange[0]) / 2 + 20));
    group.add(far);
    chunks.push({ far, cx, cz, radius: half * Math.SQRT2 });
  }
  return { group, chunks, material };
}

/** Shows each quarter's far rocks only while some of them can be inside their fade range. */
export function updateRockVisibility(t: TileRocks, camX: number, camZ: number): void {
  const farEnd = rockRanges.far.value.w;
  const farStart = rockRanges.far.value.x;
  for (const c of t.chunks) {
    const d = Math.hypot(c.cx - camX, c.cz - camZ);
    c.far.visible = d - c.radius < farEnd && d + c.radius > farStart;
  }
}

export function disposeTileRocks(t: TileRocks): void {
  for (const c of t.chunks) c.far.dispose();
  t.material.dispose();
}

/** One tile's rocks as the near set reads them. */
export interface RockSource {
  readonly draw: RockInstances;
  /** World x, z of the tile's corner and its edge, metres. */
  readonly x0: number;
  readonly z0: number;
  readonly size: number;
}

/** Rocks the near set holds at most. */
export const NEAR_ROCKS_MAX = 6000;
/** The near set is gathered again once the camera has moved this far (m). */
const NEAR_REGATHER_M = 20;

/**
 * The rocks around the camera from every tile, in one instanced mesh of the detailed rock: gathered again
 * whenever the camera has moved NEAR_REGATHER_M or the tiles changed, with each rock's baked sun visibility.
 */
export class NearRocks {
  readonly mesh: InstancedMesh;
  private readonly matrices: InstancedBufferAttribute;
  private readonly looks: InstancedBufferAttribute;
  private lastX = Number.POSITIVE_INFINITY;
  private lastZ = Number.POSITIVE_INFINITY;
  private dirty = true;

  constructor() {
    const material = rockMaterial('near', null);
    this.matrices = new InstancedBufferAttribute(new Float32Array(NEAR_ROCKS_MAX * 16), 16);
    this.looks = new InstancedBufferAttribute(new Float32Array(NEAR_ROCKS_MAX * 3), 3);
    this.matrices.setUsage(DynamicDrawUsage);
    this.looks.setUsage(DynamicDrawUsage);
    this.mesh = new InstancedMesh(rockGeometries().near, material, 0);
    this.mesh.instanceMatrix = this.matrices;
    this.mesh.instanceColor = this.looks;
    this.mesh.count = 0;
    this.mesh.castShadow = true;
    this.mesh.customDepthMaterial = rockDepthMaterial();
    this.mesh.receiveShadow = true;
    // Its instances move with the camera; the bounds are set on each gather.
    this.mesh.frustumCulled = false;
    this.mesh.name = 'rocks-near';
  }

  /** The tile set changed: gather again on the next update. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Gathers the rocks within the near range of (camX, camZ) that `keep` accepts, when due; returns true when it did. */
  update(camX: number, camZ: number, sources: Iterable<RockSource>, sunAt: (x: number, z: number) => number, keep: (x: number, z: number) => boolean): boolean {
    const end = rockRanges.near.value.w;
    if (end <= 0) {
      this.mesh.count = 0;
      this.mesh.visible = false;
      return false;
    }
    this.mesh.visible = true;
    if (!this.dirty && Math.hypot(camX - this.lastX, camZ - this.lastZ) < NEAR_REGATHER_M) return false;
    this.dirty = false;
    this.lastX = camX;
    this.lastZ = camZ;
    const reach = end + NEAR_REGATHER_M + 10;
    const m = this.matrices.array as Float32Array;
    const l = this.looks.array as Float32Array;
    let n = 0;
    for (const src of sources) {
      const qs = src.size / ROCK_SPLIT;
      for (let q = 0; q < ROCK_SPLIT * ROCK_SPLIT && n < NEAR_ROCKS_MAX; q++) {
        const qx = src.x0 + ((q % ROCK_SPLIT) + 0.5) * qs;
        const qz = src.z0 + (Math.floor(q / ROCK_SPLIT) + 0.5) * qs;
        if (Math.hypot(qx - camX, qz - camZ) - qs * Math.SQRT1_2 > reach) continue;
        const to = src.draw.offsets[q + 1] ?? 0;
        for (let k = src.draw.offsets[q] ?? 0; k < to && n < NEAR_ROCKS_MAX; k++) {
          const x = src.draw.matrices[k * 16 + 12] ?? 0;
          const z = src.draw.matrices[k * 16 + 14] ?? 0;
          if (Math.abs(x - camX) > reach || Math.abs(z - camZ) > reach || Math.hypot(x - camX, z - camZ) > reach || !keep(x, z)) continue;
          m.set(src.draw.matrices.subarray(k * 16, k * 16 + 16), n * 16);
          l[n * 3] = src.draw.looks[k * 3] ?? 0.5;
          l[n * 3 + 1] = src.draw.looks[k * 3 + 1] ?? 0.4;
          l[n * 3 + 2] = sunAt(x, z);
          n++;
        }
      }
    }
    this.mesh.count = n;
    this.matrices.clearUpdateRanges();
    this.matrices.addUpdateRange(0, n * 16);
    this.matrices.needsUpdate = true;
    this.looks.clearUpdateRanges();
    this.looks.addUpdateRange(0, n * 3);
    this.looks.needsUpdate = true;
    return true;
  }

  dispose(): void {
    (this.mesh.material as MeshStandardMaterial).dispose();
    this.mesh.dispose();
  }
}

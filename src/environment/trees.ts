// Instanced conifers for streamed tiles. Two meshes per tree:
//  - near: seven drooping, ragged tiers with snow loaded on their upper faces,
//    each tier's rim cut into branch tips and its branches shaded per pixel;
//  - far: a three-tier silhouette of a few dozen triangles.
// They cross-fade with a complementary screen-door dither (each pixel shows
// exactly one of them), and the far mesh thins out with distance per instance
// until the terrain's canopy colour, drawn from the same density, carries the
// forest on its own. Nothing pops: every change happens across a band.
// Trees also read their tile's baked sun visibility, so a forest in a
// mountain's shadow is in shadow.

import {
  BufferAttribute,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshStandardMaterial,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TREE_SPLIT, type TreeInstances } from '../terrain/bake.ts';
import type { CoursePoint, Corridor } from './corridor.ts';
import { mulberry32 } from '../core/rng.ts';
import { AERIAL_GLSL, sceneUniforms } from '../rendering/sceneUniforms.ts';
import { PALETTE, TREE_SOFT } from './artStyle.ts';

type RGB = readonly [number, number, number];

// From the shared palette (artStyle.ts): a deep teal green inside the tiers, lighter at the tips.
const FOLIAGE: RGB = PALETTE.foliageDeep;
const FOLIAGE_LIGHT: RGB = PALETTE.foliageTip;
const SNOW: RGB = PALETTE.ledgeSnow;
const BARK: RGB = PALETTE.bark;

function paint(geometry: BufferGeometry, colourAt: (x: number, y: number, z: number, ny: number) => RGB): BufferGeometry {
  const pos = geometry.getAttribute('position');
  const nrm = geometry.getAttribute('normal');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = colourAt(pos.getX(i), pos.getY(i), pos.getZ(i), nrm.getY(i));
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

function mixRGB(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** One tier: an open cone whose rim droops and frays, with a bulge halfway so it reads as a layer of branches. */
function tier(radius: number, height: number, baseY: number, segments: number, seed: number, snowAmount: number): BufferGeometry {
  const cone = new ConeGeometry(radius, height, segments, 3, true);
  cone.translate(0, baseY + height / 2, 0);
  const pos = cone.getAttribute('position');
  const rand = mulberry32(seed);
  const phase = rand() * 6.283;
  const phase2 = rand() * 6.283;
  // Where each vertex sits on its tier (0 at the rim, 1 at the apex, before the rim droops) and the
  // tier's own branch phase: the near material cuts the rim into branch tips and shades branches from it.
  const tierAt = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    tierAt[i * 2] = Math.min(1, Math.max(0, (pos.getY(i) - baseY) / height));
    tierAt[i * 2 + 1] = phase;
  }
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const a = Math.atan2(pos.getZ(i), pos.getX(i));
    if (y < baseY + 1e-4) {
      // Rim: ragged radius (a function of angle, so seam duplicates move together) and drooping tips.
      const ragged = 1 + 0.2 * Math.sin(a * 5 + phase) + 0.1 * Math.sin(a * 13 + phase2);
      pos.setXYZ(i, pos.getX(i) * ragged, baseY - height * 0.16 * Math.max(0, ragged - 0.8), pos.getZ(i) * ragged);
    } else if (y < baseY + height * 0.75) {
      // Middle ring: pushed out so the tier sags like loaded branches.
      pos.setXYZ(i, pos.getX(i) * 1.18, y - height * 0.04, pos.getZ(i) * 1.18);
    }
  }
  cone.computeVertexNormals();
  cone.setAttribute('tierAt', new BufferAttribute(tierAt, 2));
  return paint(cone, (x, y, z, ny) => {
    const t = Math.min(1, Math.max(0, (y - baseY) / height)); // 0 rim .. 1 apex
    const a = Math.atan2(z, x);
    const patch = 0.5 + 0.5 * Math.sin(a * 3 + phase) * Math.sin(a * 7 + phase2);
    // Snow sits on the upper, outer part of each layer, more on upward-facing faces.
    const s = snowAmount * Math.min(1, Math.max(0, ny * 1.4 - 0.15)) * (0.55 + 0.45 * patch) * (1 - t * 0.55);
    const green = mixRGB(FOLIAGE, FOLIAGE_LIGHT, t * 0.6 + 0.2 * patch);
    return mixRGB(green, SNOW, Math.min(0.9, s));
  });
}

/** Near conifer, 1 m tall at scale 1. */
export function coniferNearGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const trunk = new CylinderGeometry(0.02, 0.035, 0.2, 7, 1, true);
  trunk.translate(0, 0.1, 0);
  // The trunk is never cut: it sits at the top of the "tier" range.
  trunk.setAttribute('tierAt', new BufferAttribute(new Float32Array(trunk.getAttribute('position').count * 2).fill(1), 2));
  parts.push(paint(trunk, () => BARK));
  const tiers: Array<[number, number, number]> = [
    // radius, height, base y
    [0.34, 0.3, 0.1],
    [0.3, 0.28, 0.22],
    [0.26, 0.26, 0.34],
    [0.215, 0.24, 0.46],
    [0.17, 0.22, 0.58],
    [0.12, 0.2, 0.7],
    [0.07, 0.2, 0.8],
  ];
  // Snow on the near tree is drawn per pixel by its material (see NEAR_SNOW_GLSL).
  tiers.forEach(([r, h, y], k) => parts.push(tier(r, h, y, 16, 101 + k * 17, 0)));
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()));
  if (!merged) throw new Error('Could not build the near tree geometry');
  return merged;
}

/** Far conifer: three tiers of six sides, the same outline and colours at a distance. */
export function coniferFarGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const tiers: Array<[number, number, number]> = [
    [0.36, 0.42, 0.08],
    [0.25, 0.36, 0.4],
    [0.13, 0.32, 0.66],
  ];
  tiers.forEach(([r, h, y], k) => {
    const cone = new ConeGeometry(r, h, 6, 1, true);
    cone.translate(0, y + h / 2, 0);
    parts.push(
      paint(cone, (_x, yy) => {
        const t = Math.min(1, Math.max(0, (yy - y) / h));
        // Snow on the lower part of each tier, but far less than before: a forest seen from afar
        // reads dark green with a dusting, not as white cones.
        return mixRGB(mixRGB(FOLIAGE, FOLIAGE_LIGHT, 0.35), SNOW, (1 - t) * 0.24 + 0.03 * k);
      }),
    );
  });
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()));
  if (!merged) throw new Error('Could not build the far tree geometry');
  return merged;
}

/**
 * Per level-of-detail fade distances, shared by every tree material:
 * x, y: fade in from x to y metres; z, w: fade out from z to w metres.
 * thin: x = distance where thinning starts, y = fraction left at the fade-out end.
 */
export const treeRanges = {
  near: { value: new Vector4(-1, 0, 220, 280) },
  far: { value: new Vector4(220, 280, 3200, 4000) },
  thin: { value: new Vector2(1400, 0.35) },
};

export function setTreeRanges(nearEnd: number, farEnd: number): void {
  const band = Math.max(20, nearEnd * 0.2);
  treeRanges.near.value.set(-1, 0, nearEnd - band, nearEnd);
  treeRanges.far.value.set(nearEnd - band, nearEnd, farEnd * 0.8, farEnd);
  treeRanges.thin.value.set(farEnd * 0.35, 0.35);
}

/** The band (m) over which the terrain's canopy colour should take over from tree meshes. */
export function canopyBand(): Vector2 {
  const f = treeRanges.far.value;
  return new Vector2(treeRanges.thin.value.x, f.w);
}

export interface TreeTileInputs {
  readonly detail: Texture;
  /** World x, z of the tile's first pixel, and metres per pixel. */
  readonly origin: Vector2;
  readonly spacing: number;
}

/** Branches around a tier: how many and which way round, from the angle about the trunk. */
const NEAR_BRANCH_FN = /* glsl */ `
float stzBranchComb(vec3 local, vec2 tier, float seed) {
  float a = atan(local.z, local.x);
  float n = 11.0 + floor(seed * 4.0);
  float c = fract(a * n / 6.2831853 + tier.y + seed * 3.1);
  // 1 on a branch's centre line, 0 halfway between two branches.
  return 1.0 - abs(c - 0.5) * 2.0;
}`;

/**
 * Near conifer silhouette: the rim of each tier is cut back between branches,
 * so the edge reads as a row of drooping branch tips rather than a cone's hem.
 */
const NEAR_BRANCH_CUT_GLSL = /* glsl */ `
{
  float comb = stzBranchComb(vStzLocal, vStzTier, vStzSeed);
  // Between two branches the tier ends up to a third of the way in from its rim; on a branch it reaches the rim.
  float reach = 0.34 * pow(1.0 - comb, 1.6);
  if (vStzTier.x < reach) discard;
}`;

/**
 * Near conifer shading: needles bunched along each branch, darker in the gaps
 * between branches and towards the trunk, with fine streaks along the branch.
 */
const NEAR_BRANCH_SHADE_GLSL = /* glsl */ `
float stzBranch = 1.0;
{
  float comb = stzBranchComb(vStzLocal, vStzTier, vStzSeed);
  stzBranch = smoothstep(0.15, 0.75, comb);
  float a = atan(vStzLocal.z, vStzLocal.x);
  float streak = stzTreeHash3(floor(vec3(a * 60.0, vStzTier.x * 9.0, vStzSeed * 50.0)));
  float shade = mix(0.5, 1.12, stzBranch) * mix(0.82, 1.08, streak) * mix(0.75, 1.0, smoothstep(0.0, 0.5, 1.0 - vStzTier.x));
  diffuseColor.rgb *= shade;
  // A little warmer and lighter at the branch tips, where new growth catches the light.
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.25, 1.3, 1.05), stzBranch * (1.0 - vStzTier.x) * 0.5);
}`;

/**
 * Snow lodged on the near conifer's branches: on faces turned up, broken
 * into clumps by noise in the tree's own frame (so each tree keeps its
 * clumps as the camera moves), never on the undersides.
 */
const NEAR_SNOW_GLSL = /* glsl */ `
{
  vec3 wn = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 q = vStzLocal * vec3(14.0, 9.0, 14.0) + vStzSeed * 31.0;
  vec3 i = floor(q);
  vec3 f = fract(q);
  f = f * f * (3.0 - 2.0 * f);
  float n = mix(mix(mix(stzTreeHash3(i), stzTreeHash3(i + vec3(1, 0, 0)), f.x),
                    mix(stzTreeHash3(i + vec3(0, 1, 0)), stzTreeHash3(i + vec3(1, 1, 0)), f.x), f.y),
                mix(mix(stzTreeHash3(i + vec3(0, 0, 1)), stzTreeHash3(i + vec3(1, 0, 1)), f.x),
                    mix(stzTreeHash3(i + vec3(0, 1, 1)), stzTreeHash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  // A finer, smooth second octave breaks the clumps' edges, and the snow sits on the branches, not in the gaps.
  vec3 q2 = q * 2.9 + 5.0;
  float n2 = 0.5 + 0.25 * sin(q2.x + 1.7 * sin(q2.z)) + 0.25 * sin(q2.y * 1.3 + 1.9 * sin(q2.x * 0.7));
  float load = wn.y * 0.8 + n * 0.5 + n2 * 0.2 - 0.38 + uSnowLoad - (1.0 - stzBranch) * 0.25;
  float snow = smoothstep(0.38, 0.56, load) * (gl_FrontFacing ? 1.0 : 0.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.89, 0.94), snow);
  stzTreeSnow = snow;
}`;

/**
 * Near conifer on the low level: no per-pixel branch cut (its discard turns off early depth
 * rejection for every near tree, which a software renderer pays for in full) and no clumped
 * snow; snow simply on the faces turned up.
 */
const NEAR_LOW_GLSL = /* glsl */ `
{
  vec3 wn = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz) * (gl_FrontFacing ? 1.0 : -1.0);
  float snow = smoothstep(0.55, 0.85, wn.y) * 0.8 * (1.0 - 0.5 * vStzTier.x) * (gl_FrontFacing ? 1.0 : 0.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.89, 0.94), snow);
  stzTreeSnow = snow;
}`;

/**
 * Soft volume: each tree is lit partly as the rounded mass of its crown rather than as its separate tiers,
 * the stylised trick that keeps a conifer reading as one soft shape: the normal is bent towards one that
 * points out from the trunk and up (TREE_SOFT.volume of the way).
 */
const TREE_SOFT_NORMAL_GLSL = /* glsl */ `
{
  vec2 out2 = vStzWorldPos.xz - vStzBase;
  float ol = length(out2);
  vec3 vol = normalize(vec3(ol > 1e-4 ? out2 / ol : vec2(0.0), 0.0).xzy * ${TREE_SOFT.outward.toFixed(3)} + vec3(0.0, ${TREE_SOFT.up.toFixed(3)}, 0.0));
  normal = normalize(mix(normal, normalize((viewMatrix * vec4(vol, 0.0)).xyz), ${TREE_SOFT.volume.toFixed(3)}));
}`;

/** Darker low in the crown, where the tiers above shade it, light at the top. */
const TREE_AO_GLSL = /* glsl */ `
diffuseColor.rgb *= mix(${TREE_SOFT.baseShade.toFixed(3)}, 1.0, smoothstep(0.05, 0.85, vStzLocal.y));`;

/** Sun through the needles at the crown's edge when the tree stands against the light (in the sun only). */
const TREE_BACKLIGHT_GLSL = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
{
  vec3 toEye = normalize(cameraPosition - vStzWorldPos);
  float against = pow(max(dot(-toEye, uSunDir), 0.0), 3.0);
  reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.0, 1.08, 0.7) * directionalLights[0].color * against * ${TREE_SOFT.backlight.toFixed(3)} * (1.0 - stzTreeSnow);
}
#endif`;

/** True on the low quality level: near trees use the cheap shader (see NEAR_LOW_GLSL). */
let treeLow = false;

/** Picks the near conifer shader; materials recompile on their next use (World.applyQuality marks them). */
export function setTreeDetail(low: boolean): void {
  treeLow = low;
}

function treeMaterial(lod: 'near' | 'far', tile: TreeTileInputs): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  material.fog = false;
  // The near tiers are open cones: seen from below, their insides must draw.
  if (lod === 'near') material.side = DoubleSide;
  material.onBeforeCompile = (shader) => {
    const nearFull = lod === 'near' && !treeLow;
    Object.assign(shader.uniforms, sceneUniforms);
    shader.uniforms['uRange'] = lod === 'near' ? treeRanges.near : treeRanges.far;
    shader.uniforms['uThin'] = treeRanges.thin;
    shader.uniforms['uDetail'] = { value: tile.detail };
    shader.uniforms['uTileOrigin'] = { value: tile.origin };
    shader.uniforms['uInvSpacing'] = { value: 1 / tile.spacing };
    shader.uniforms['uSnowLoad'] = { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform vec4 uRange;
uniform vec2 uThin;
varying float vStzFade;
varying vec3 vStzWorldPos;
varying vec2 vStzBase;
varying vec3 vStzLocal;
varying float vStzSeed;
${lod === 'near' ? 'attribute vec2 tierAt;\nvarying vec2 vStzTier;' : ''}
float stzTreeHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
{
  vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vStzBase = base.xz;
  vStzLocal = position;
  vStzSeed = stzTreeHash(base.xz * 0.37);
  ${lod === 'near' ? 'vStzTier = tierAt;' : ''}
  float d = distance(base, cameraPosition);
  float fade = smoothstep(uRange.x, uRange.y, d) * (1.0 - smoothstep(uRange.z, uRange.w, d));
  // Thin the forest with distance: each tree has its own threshold.
  // (The near LOD ends before thinning starts; smoothstep needs edge0 < edge1, so clamp the end.)
  float keepAll = 1.0 - smoothstep(uThin.x, max(uRange.w, uThin.x + 1.0), d) * (1.0 - uThin.y);
  // Thresholds kept inside [0.08, 0.92] so that keeping everything (1) keeps every tree fully.
  float r = 0.08 + 0.84 * stzTreeHash(base.xz);
  fade *= smoothstep(r - 0.08, r + 0.08, keepAll);
  vStzFade = fade;
  vStzWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  // Fully faded trees are moved off screen so they cost no fragments.
  if (fade <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying float vStzFade;
varying vec3 vStzWorldPos;
varying vec2 vStzBase;
varying vec3 vStzLocal;
varying float vStzSeed;
${lod === 'near' ? 'varying vec2 vStzTier;' : ''}
uniform float uSnowLoad;
float stzTreeSnow = 0.0;
float stzTreeHash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
${nearFull ? NEAR_BRANCH_FN : ''}
uniform sampler2D uDetail;
uniform vec2 uTileOrigin;
uniform float uInvSpacing;
uniform float uSunScale;
uniform vec3 uSunDir;
${AERIAL_GLSL}
float stzBayer(vec2 p) {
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
  float b = stzBayer(gl_FragCoord.xy);
  ${lod === 'far' ? 'b = 1.0 - b;' : ''}
  if (vStzFade < b) discard;
}
${nearFull ? NEAR_BRANCH_CUT_GLSL : ''}`,
      )
      .replace('#include <color_fragment>', `#include <color_fragment>
${lod === 'near' ? (nearFull ? NEAR_BRANCH_SHADE_GLSL + NEAR_SNOW_GLSL : NEAR_LOW_GLSL) : ''}
${TREE_AO_GLSL}`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
${TREE_SOFT_NORMAL_GLSL}`)
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.7, stzTreeSnow);`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
${TREE_BACKLIGHT_GLSL}
{
  vec2 px = (vStzBase - uTileOrigin) * uInvSpacing;
  float sunVis = texture2D(uDetail, (px + 0.5) / 257.0).a;
  reflectedLight.directDiffuse *= sunVis * uSunScale;
  reflectedLight.directSpecular *= sunVis * uSunScale;
}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = stzAerial(outgoingLight, vStzWorldPos);
#include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => `steez-tree-v8-${lod}-${lod === 'near' && treeLow ? 'low' : 'full'}`;
  return material;
}

let corridors: readonly Corridor[] = [];
let corridorListener: ((c: readonly Corridor[]) => void) | null = null;

/**
 * Clears the forest along a course: every tree within `halfWidth` metres of
 * the polyline goes (about 22 m suits a race course), and the edge beyond is
 * feathered and thinned so it does not read as a wall. Collision follows the
 * drawn trees. Call once the course is built; tiles streamed in later are
 * baked without those trees. Courses last until the next spot is loaded.
 */
export function clearTreesAlong(points: { x: number; z: number }[], halfWidth: number): void {
  if (!(halfWidth > 0) || points.length === 0) return;
  const copy: CoursePoint[] = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z)).map((p) => ({ x: p.x, z: p.z }));
  if (copy.length === 0) return;
  corridors = [...corridors, { points: copy, halfWidth }];
  corridorListener?.(corridors);
}

/** The corridors cleared so far, and a hook the terrain streamer uses to apply new ones. */
export function treeCorridors(): readonly Corridor[] {
  return corridors;
}

export function onTreeCorridors(fn: ((c: readonly Corridor[]) => void) | null): void {
  corridorListener = fn;
}

/** Forgets every corridor (a new spot was loaded). */
export function resetTreeCorridors(): void {
  corridors = [];
}

let nearGeometry: BufferGeometry | null = null;
let farGeometry: BufferGeometry | null = null;

/** Shared geometries (built once; never disposed while the page lives). */
/** Builds the shared conifer meshes (a couple of ms, so it is done while loading, not mid-ride). */
export function geometries(): { near: BufferGeometry; far: BufferGeometry } {
  nearGeometry ??= coniferNearGeometry();
  farGeometry ??= coniferFarGeometry();
  return { near: nearGeometry, far: farGeometry };
}

export interface TreeChunk {
  readonly near: InstancedMesh;
  readonly far: InstancedMesh;
  /** Centre (x, z) and radius (m) of the chunk, for distance culling. */
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
}

export interface TileTrees {
  readonly group: Group;
  readonly chunks: TreeChunk[];
  readonly materials: MeshStandardMaterial[];
}

/** Instanced meshes for one tile's forest, split into quarters so distance and frustum culling work per quarter. */
export function createTileTrees(draw: TreeInstances, tile: TreeTileInputs, tileMetres: number, yRange: readonly [number, number]): TileTrees {
  const group = new Group();
  group.name = 'trees';
  const { near: gNear, far: gFar } = geometries();
  const mNear = treeMaterial('near', tile);
  const mFar = treeMaterial('far', tile);
  const chunks: TreeChunk[] = [];
  const half = tileMetres / TREE_SPLIT / 2;
  for (let q = 0; q < TREE_SPLIT * TREE_SPLIT; q++) {
    const from = draw.offsets[q] ?? 0;
    const to = draw.offsets[q + 1] ?? 0;
    if (to <= from) continue;
    const matrices = new InstancedBufferAttribute(draw.matrices.subarray(from * 16, to * 16), 16);
    const tints = new InstancedBufferAttribute(draw.tints.subarray(from * 3, to * 3), 3);
    // Built empty: the constructor would otherwise fill `count` identity matrices only for them to be replaced.
    const near = new InstancedMesh(gNear, mNear, 0);
    const far = new InstancedMesh(gFar, mFar, 0);
    for (const mesh of [near, far]) {
      // Both LODs read the same arrays (three uploads a shared attribute once).
      mesh.instanceMatrix = matrices;
      mesh.instanceColor = tints;
      mesh.count = to - from;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    near.castShadow = true;
    near.name = 'trees-near';
    far.name = 'trees-far';
    const bi = q % TREE_SPLIT;
    const bj = Math.floor(q / TREE_SPLIT);
    const cx = tile.origin.x + (bi * 2 + 1) * half;
    const cz = tile.origin.y + (bj * 2 + 1) * half;
    // Culling bounds: the quarter's square over the tile's height range, plus the tallest tree.
    const sphere = new Sphere(
      new Vector3(cx, (yRange[0] + yRange[1]) / 2, cz),
      Math.hypot(half * Math.SQRT2, (yRange[1] - yRange[0]) / 2 + 45),
    );
    near.boundingSphere = sphere;
    far.boundingSphere = sphere.clone();
    chunks.push({ near, far, cx, cz, radius: half * Math.SQRT2 });
  }
  return { group, chunks, materials: [mNear, mFar] };
}

/** Shows each chunk's meshes only while some of its trees can be inside their fade range. */
export function updateTreeVisibility(t: TileTrees, camX: number, camZ: number): void {
  const nearEnd = treeRanges.near.value.w;
  const farEnd = treeRanges.far.value.w;
  const farStart = treeRanges.far.value.x;
  for (const c of t.chunks) {
    const d = Math.hypot(c.cx - camX, c.cz - camZ);
    c.near.visible = d - c.radius < nearEnd;
    c.far.visible = d - c.radius < farEnd && d + c.radius > farStart;
  }
}

export function disposeTileTrees(t: TileTrees): void {
  for (const c of t.chunks) {
    c.near.dispose();
    c.far.dispose();
  }
  for (const m of t.materials) m.dispose();
}

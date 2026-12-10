// Draws the off-piste snow features (snowFeatures.ts) of the streamed tiles near the camera: each
// feature's surface is the physics ground plus the feature, from the same formula the rider rides, built
// on the main thread per cell of about 170 m only where the camera is (a whole tile's worth would cost
// megabytes per tile for snow nobody is close enough to see).
//
// The surface is lit like the terrain snow around it, so a feature reads as part of the slope rather
// than a patch laid on it: the ground's own per-pixel normal from the tile's baked detail texture, tilted
// by the feature's slope; the baked ambient occlusion and sun visibility; the same snow colour, roughness
// and blue fill in shade; the scanned snow grain (snowDetail.ts); the shared aerial perspective. Where the
// feature thins out at its edges the mesh fades into the terrain beneath, and the whole mesh fades out
// before the distance at which the terrain's level of detail starts to move away from the physics
// heightmap the feature was built on.
//
// A park table is painted so it reads from far up the run (the snow around it is the same white): its face
// and run-in groomed darker and cooler than the snow, a hot lip line across the top of the face, a shadow band
// on the deck under the lip, corduroy along the fall line on the face and deck, and blue dye across the
// knuckle and across the landing where the design speed comes down. The stripes come from the per-vertex
// distances in FeatureMeshData.park, edged with fwidth so they stay sharp and fade rather than shimmer.

import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, Vector4 } from 'three';
import { AERIAL_GLSL, sceneUniforms } from '../rendering/sceneUniforms.ts';
import { SNOW_DETAIL_GLSL, snowDetailUniforms } from '../terrain/snowDetail.ts';
import { NO_PAINT, featureMeshes, featureReach, type FeatureGround, type SnowFeature } from './snowFeatures.ts';
import type { TreeTileInputs } from './trees.ts';

/** Fade out of feature meshes with distance: z, w (metres); shared by every feature material. */
export const featureRanges = { value: new Vector4(0, 0, 360, 450) };

export function setFeatureRange(end: number): void {
  featureRanges.value.set(0, 0, end * 0.8, end);
}

/** How a park table is painted (albedo, before light): GLSL vec3 lists, metres and darkening shares. */
const PAINT = {
  /** The groomed run-in and face: darker and cooler than the snow around (0.92, 0.94, 0.97). */
  face: '0.50, 0.60, 0.77',
  deck: '0.82, 0.87, 0.95',
  /** The lip line: this wide down the face from the lip. */
  lip: '1.0, 0.22, 0.03',
  lipLineM: 0.8,
  /** The blue dye across the knuckle and the sweet spot, this wide. */
  dye: '0.06, 0.30, 0.86',
  dyeM: 0.9,
  /**
   * Paint glows this much of its own colour (emissive), so a stripe keeps its colour in the face's shade and
   * at a distance, where the snow's light would wash it towards white or grey.
   */
  glow: 0.3,
  /** Corduroy: ridge spacing (m) and how much the furrows darken. */
  cordM: 0.45,
  cordDepth: 0.08,
  /** The shadow under the lip: darkening at the step, gone this far down the deck (m). */
  lipShadow: 0.35,
  lipShadowM: 2.5,
} as const;
/** FeatureMeshData.park values under this are on a table (NO_PAINT marks the rest). */
const PAINT_LIMIT = NO_PAINT / 2;

function featureMaterial(tile: TreeTileInputs): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0,
    transparent: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  material.fog = false;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sceneUniforms, snowDetailUniforms);
    shader.uniforms['uRange'] = featureRanges;
    shader.uniforms['uDetail'] = { value: tile.detail };
    shader.uniforms['uTileOrigin'] = { value: tile.origin };
    shader.uniforms['uInvSpacing'] = { value: 1 / tile.spacing };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
attribute vec2 stzSlope;
attribute float stzCover;
attribute float stzMark;
attribute vec4 stzPark;
varying vec2 vStzSlope;
varying float vStzCover;
varying float vStzMark;
varying vec4 vStzPark;
varying vec3 vStzWorldPos;`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
vStzSlope = stzSlope;
vStzCover = stzCover;
vStzMark = stzMark;
vStzPark = stzPark;
vStzWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform vec4 uRange;
uniform sampler2D uDetail;
uniform vec2 uTileOrigin;
uniform float uInvSpacing;
uniform float uSunScale;
varying vec2 vStzSlope;
varying float vStzCover;
varying float vStzMark;
varying vec4 vStzPark;
varying vec3 vStzWorldPos;
vec3 stzFN;
vec3 stzGlow = vec3(0.0);
// 1 inside [a, b] of x, edged over a pixel.
float stzBand(float x, float a, float b) {
  float w = fwidth(x);
  return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x));
}
vec4 stzDet;
${SNOW_DETAIL_GLSL}
${AERIAL_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
  vec2 px = (vStzWorldPos.xz - uTileOrigin) * uInvSpacing;
  stzDet = texture2D(uDetail, (px + 0.5) / 257.0);
  vec3 g = vec3(stzDet.r, sqrt(max(0.0, 1.0 - stzDet.r * stzDet.r - stzDet.g * stzDet.g)), stzDet.g);
  // The ground's slope plus the feature's: the normal the physics rides.
  vec2 h = vec2(-g.x, -g.z) / max(g.y, 1e-3) + vStzSlope;
  stzFN = normalize(vec3(-h.x, 1.0, -h.y));
  float d = length(vStzWorldPos - cameraPosition);
  vec3 col = mix(vec3(0.93, 0.95, 0.98) * 0.985, vec3(0.1, 0.32, 0.78), smoothstep(0.3, 0.7, vStzMark));
  if (vStzPark.x < ${PAINT_LIMIT.toFixed(1)}) {
    float uL = vStzPark.x;
    float wL = fwidth(uL);
    // Before the lip (run-in and ramp face) and lip to knuckle (the deck).
    float face = 1.0 - smoothstep(-wL, wL, uL);
    float deck = smoothstep(-wL, wL, uL) * (1.0 - smoothstep(-wL, wL, vStzPark.y));
    col = mix(col, vec3(${PAINT.face}), face);
    col = mix(col, vec3(${PAINT.deck}), deck);
    // Corduroy along the fall line, ridges ${PAINT.cordM} m apart across the table, gone before they would alias.
    float wv = fwidth(vStzPark.w);
    float cord = (0.5 + 0.5 * cos(vStzPark.w * ${((2 * Math.PI) / PAINT.cordM).toFixed(4)})) * (1.0 - smoothstep(${(PAINT.cordM * 0.25).toFixed(3)}, ${(PAINT.cordM * 0.6).toFixed(3)}, wv));
    col *= 1.0 - ${PAINT.cordDepth} * cord * (face + deck);
    // The deck steps down behind the lip: its shadow, darkest at the step.
    col *= 1.0 - ${PAINT.lipShadow} * deck * (1.0 - smoothstep(0.0, ${PAINT.lipShadowM.toFixed(1)}, uL));
    float lip = stzBand(uL, ${(-PAINT.lipLineM).toFixed(2)}, 0.0);
    col = mix(col, vec3(${PAINT.lip}), lip);
    float dye = max(stzBand(vStzPark.y, ${(-PAINT.dyeM / 2).toFixed(2)}, ${(PAINT.dyeM / 2).toFixed(2)}), stzBand(vStzPark.z, ${(-PAINT.dyeM / 2).toFixed(2)}, ${(PAINT.dyeM / 2).toFixed(2)}));
    col = mix(col, vec3(${PAINT.dye}), dye);
    stzGlow = ${PAINT.glow.toFixed(2)} * (vec3(${PAINT.lip}) * lip + vec3(${PAINT.dye}) * dye);
  }
  diffuseColor.rgb = col;
  diffuseColor.a = vStzCover * (1.0 - smoothstep(uRange.z, uRange.w, d));
  if (diffuseColor.a < 0.004) discard;
}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance += stzGlow * uSunScale;`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        /* glsl */ `#include <normal_fragment_begin>
{
  vec2 sg = stzSnowGrad(vStzWorldPos.xz);
  vec3 nw = normalize(stzFN - vec3(sg.x, 0.0, sg.y));
  normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
}`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
reflectedLight.directDiffuse *= stzDet.a * uSunScale;
reflectedLight.directSpecular *= stzDet.a * uSunScale;
reflectedLight.indirectDiffuse *= vec3(0.92, 0.98, 1.12) * mix(1.0, stzDet.b, 0.85);
reflectedLight.indirectSpecular *= stzDet.b;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = stzAerial(outgoingLight, vStzWorldPos);
#include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => 'steez-snow-feature-v3';
  return material;
}

/** Feature meshes are built per square cell of a tile, about this big (metres), only near the camera. */
export const FEATURE_CELL_M = 170;
/** A built cell is dropped once this far (m) past the fade-out end. */
const DROP_MARGIN_M = 150;

interface FeatureCell {
  readonly features: SnowFeature[];
  readonly cx: number;
  readonly cz: number;
  readonly radius: number;
  mesh: Mesh | null;
}

interface FeatureTile {
  readonly material: MeshStandardMaterial;
  readonly cells: FeatureCell[];
  readonly features: readonly SnowFeature[];
}

/** The ground a feature cell is built on (the physics heightmap the rider is on). */
export interface FeatureMeshGround extends FeatureGround {
  contains(x: number, z: number, margin: number): boolean;
}

/** Builds one geometry for a list of features (positions, feature slope, cover, normal). */
export function featureGeometry(list: readonly SnowFeature[], ground: FeatureGround): BufferGeometry | null {
  const data = featureMeshes(list, ground, 1, () => 0);
  const count = data.positions.length / 3;
  if (count === 0) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  geometry.setAttribute('stzSlope', new BufferAttribute(data.slopes, 2));
  geometry.setAttribute('stzCover', new BufferAttribute(data.cover, 1, true));
  geometry.setAttribute('stzMark', new BufferAttribute(data.marks, 1, true));
  geometry.setAttribute('stzPark', new BufferAttribute(data.park, 4));
  // The shader lights from its own per-pixel normal; this one drives the shadow's normal bias.
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3, true));
  geometry.setIndex(new BufferAttribute(count > 65535 ? data.index : Uint16Array.from(data.index), 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The drawn snow features of the streamed tiles. A tile hands over its features and lighting inputs once
 * it is drawn; each frame the cells near the camera get a mesh (one per call, within the caller's time
 * budget) and the cells far away give theirs back.
 */
export class FeatureMeshes {
  readonly group = new Group();
  private readonly tiles = new Map<number, FeatureTile>();
  /** Meshes built so far (for stats). */
  built = 0;

  constructor() {
    this.group.name = 'snow-features';
  }

  get cellsDrawn(): number {
    let n = 0;
    for (const t of this.tiles.values()) for (const c of t.cells) if (c.mesh?.visible) n++;
    return n;
  }

  /** Sets (or replaces, when its features changed) a tile's features; an empty list removes it. */
  setTile(key: number, features: readonly SnowFeature[], inputs: TreeTileInputs, tileMetres: number): void {
    const old = this.tiles.get(key);
    if (old && old.features === features) return;
    this.removeTile(key);
    if (features.length === 0) return;
    const per = Math.max(1, Math.round(tileMetres / FEATURE_CELL_M));
    const size = tileMetres / per;
    const lists = new Map<number, SnowFeature[]>();
    for (const f of features) {
      const i = Math.min(per - 1, Math.max(0, Math.floor((f.x - inputs.origin.x) / size)));
      const j = Math.min(per - 1, Math.max(0, Math.floor((f.z - inputs.origin.y) / size)));
      const list = lists.get(j * per + i);
      if (list) list.push(f);
      else lists.set(j * per + i, [f]);
    }
    const cells: FeatureCell[] = [];
    for (const [k, list] of lists) {
      const i = k % per;
      const j = Math.floor(k / per);
      let reach = 0;
      for (const f of list) reach = Math.max(reach, featureReach(f));
      cells.push({
        features: list,
        cx: inputs.origin.x + (i + 0.5) * size,
        cz: inputs.origin.y + (j + 0.5) * size,
        radius: size * Math.SQRT1_2 + reach,
        mesh: null,
      });
    }
    this.tiles.set(key, { material: featureMaterial(inputs), cells, features });
  }

  removeTile(key: number): void {
    const t = this.tiles.get(key);
    if (!t) return;
    for (const c of t.cells) this.dropCell(c);
    t.material.dispose();
    this.tiles.delete(key);
  }

  private dropCell(c: FeatureCell): void {
    if (!c.mesh) return;
    this.group.remove(c.mesh);
    c.mesh.geometry.dispose();
    c.mesh = null;
  }

  /**
   * Shows the cells inside the fade range, drops those well past it, and builds missing ones nearest
   * first while `hasRoom()` says the frame has time. Returns the number built.
   */
  update(camX: number, camZ: number, ground: FeatureMeshGround | null, hasRoom: () => boolean): number {
    const end = featureRanges.value.w;
    let want: FeatureCell | null = null;
    let wantTile: FeatureTile | null = null;
    let wantD = Infinity;
    for (const t of this.tiles.values()) {
      for (const c of t.cells) {
        const d = Math.hypot(c.cx - camX, c.cz - camZ) - c.radius;
        if (c.mesh) {
          if (d > end + DROP_MARGIN_M) this.dropCell(c);
          else c.mesh.visible = d < end;
        } else if (d < end && d < wantD && ground && ground.contains(c.cx, c.cz, c.radius * 0.5)) {
          want = c;
          wantTile = t;
          wantD = d;
        }
      }
    }
    if (!want || !wantTile || !ground || !hasRoom()) return 0;
    const geometry = featureGeometry(want.features, ground);
    if (!geometry) return 0;
    const mesh = new Mesh(geometry, wantTile.material);
    mesh.name = 'snow-features';
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    // Drawn after the opaque terrain (it blends into it at its edges).
    mesh.renderOrder = 1;
    this.group.add(mesh);
    want.mesh = mesh;
    this.built++;
    return 1;
  }

  dispose(): void {
    for (const key of [...this.tiles.keys()]) this.removeTile(key);
  }
}

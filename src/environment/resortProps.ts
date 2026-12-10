// Draws a resort's props from a ResortLayout (resortPlacement.ts): lift towers and their crossarms, stations,
// cables, chairs and cabins, piste marker poles and safety nets. Every kind is one instanced mesh (the cables
// one line set), so a whole resort costs at most nine draw calls. Lifts, pistes and their names come from
// OpenStreetMap (© OpenStreetMap contributors, ODbL; credited on the start screen).
//
// Shading: plain painted materials with snow on faces turned up, the shared aerial perspective, and each
// prop's own baked sun visibility (the terrain's, at its foot: a tower in a mountain's shadow is in shadow),
// refreshed as tiles bake. Poles and nets fade out with distance, where they would only shimmer.

import {
  BoxGeometry,
  DynamicDrawUsage,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AERIAL_GLSL, sceneUniforms } from '../rendering/sceneUniforms.ts';
import { POLE_COLOURS, type Carrier, type Placed, type ResortLayout } from './resortPlacement.ts';

/** Paint per pole colour code (POLE_COLOURS order). */
export const POLE_PAINT: Readonly<Record<(typeof POLE_COLOURS)[number], number>> = {
  green: 0x2f9e44,
  blue: 0x1c5fd1,
  red: 0xd12a2a,
  black: 0x18181a,
  orange: 0xf06a10,
};

export interface PropLook {
  /** Snow on faces turned up. */
  readonly snow: boolean;
  /** Metres beyond which it is not drawn (0: always). */
  readonly fadeEndM: number;
  /** Cut into a square mesh (a safety net) wherever the holes are big enough on screen not to shimmer. */
  readonly lattice?: boolean;
  readonly key: string;
}

export function propMaterial(colour: number, look: PropLook, opts: { vertexColors?: boolean; instanceColours?: boolean } = {}): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: colour, roughness: 0.75, metalness: 0, vertexColors: opts.vertexColors ?? false });
  material.fog = false;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sceneUniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
attribute float stzSun;
varying vec3 vStzWorldPos;
varying vec3 vStzWorldNormal;
varying float vStzSun;`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
{
  vStzSun = stzSun;
  vStzWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vStzWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
${
  look.fadeEndM > 0
    ? `  vec3 stzBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  if (distance(stzBase, cameraPosition) > ${look.fadeEndM.toFixed(1)}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
    : ''
}
}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec3 vStzWorldPos;
varying vec3 vStzWorldNormal;
varying float vStzSun;
uniform float uSunScale;
${AERIAL_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
${look.snow ? '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.94, 0.97), smoothstep(0.55, 0.8, vStzWorldNormal.y));' : ''}
${
  look.lattice
    ? `  {
    vec2 q = vec2(vStzWorldPos.x + vStzWorldPos.z, vStzWorldPos.y) * 3.0;
    vec2 f = abs(fract(q) - 0.5);
    if (max(fwidth(q.x), fwidth(q.y)) < 0.3 && max(f.x, f.y) < 0.36) discard;
  }`
    : ''
}`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
reflectedLight.directDiffuse *= vStzSun * uSunScale;
reflectedLight.directSpecular *= vStzSun * uSunScale;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = stzAerial(outgoingLight, vStzWorldPos);
#include <opaque_fragment>`,
      );
  };
  material.customProgramCacheKey = () => `steez-prop-v2-${look.key}-${opts.vertexColors ? 'vc' : ''}${opts.instanceColours ? 'ic' : ''}`;
  return material;
}

function cableMaterial(): LineBasicMaterial {
  const material = new LineBasicMaterial({ color: 0x202226 });
  material.fog = false;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sceneUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStzWorldPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvStzWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vStzWorldPos;\n${AERIAL_GLSL}`)
      .replace('#include <opaque_fragment>', 'outgoingLight = stzAerial(outgoingLight, vStzWorldPos);\n#include <opaque_fragment>');
  };
  material.customProgramCacheKey = () => 'steez-cable-v1';
  return material;
}

/** Paints every vertex of a geometry one colour (for merged, vertex-coloured parts). */
function painted(g: BufferGeometry, colour: number): BufferGeometry {
  const c = new Color(colour);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) a.set([c.r, c.g, c.b], k * 3);
  g.setAttribute('color', new BufferAttribute(a, 3));
  return g;
}

/** A unit station: walls from y = -0.4 (into the slope) to 1, a gable roof to 1.35, ridge along x. */
function stationGeometry(): BufferGeometry {
  const walls = painted(new BoxGeometry(1, 1.4, 1).translate(0, 0.3, 0), 0x5a4a3e);
  const roof = new BufferGeometry();
  // A prism: two sloped faces and two gable ends, overhanging a little.
  const e = 0.56;
  const v = [
    [-e, 1, -e], [e, 1, -e], [e, 1.35, 0], [-e, 1.35, 0],
    [-e, 1.35, 0], [e, 1.35, 0], [e, 1, e], [-e, 1, e],
    [-e, 1, -e], [-e, 1.35, 0], [-e, 1, e],
    [e, 1, -e], [e, 1, e], [e, 1.35, 0],
  ];
  roof.setAttribute('position', new BufferAttribute(new Float32Array(v.flat()), 3));
  roof.setIndex([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6, 8, 10, 9, 11, 13, 12]);
  roof.computeVertexNormals();
  painted(roof, 0x3b3f46);
  // The roof has no uvs: merge only what both have.
  walls.deleteAttribute('uv');
  const merged = mergeGeometries([walls.toNonIndexed(), roof.toNonIndexed()]);
  if (!merged) throw new Error('station geometry did not merge');
  merged.computeVertexNormals();
  return merged;
}

/** A chair: hanger from the cable (y = 0) down 2.6 m, a three-seat bench and back. */
function chairGeometry(): BufferGeometry {
  const parts = [
    painted(new BoxGeometry(0.08, 2.6, 0.08).translate(0, -1.3, 0), 0x2a2d33),
    painted(new BoxGeometry(0.5, 0.1, 1.9).translate(0.15, -2.6, 0), 0x2a2d33),
    painted(new BoxGeometry(0.08, 0.6, 1.9).translate(-0.12, -2.3, 0), 0x2a2d33),
  ].map((g) => g.toNonIndexed());
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('chair geometry did not merge');
  return merged;
}

/** A gondola cabin (scale 1) or a cable car cabin (scale 2.6) hung under the cable. */
function cabinGeometry(scale: number, colour: number): BufferGeometry {
  const parts = [
    painted(new BoxGeometry(0.1, 1.4 * scale, 0.1).translate(0, -0.7 * scale, 0), 0x2a2d33),
    painted(new BoxGeometry(2 * scale, 2.1 * scale, 1.7 * scale).translate(0, -2.45 * scale, 0), colour),
    painted(new BoxGeometry(2.04 * scale, 0.55 * scale, 1.74 * scale).translate(0, -2.1 * scale, 0), 0x1d2a38),
  ].map((g) => g.toNonIndexed());
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('cabin geometry did not merge');
  return merged;
}

/**
 * Gives an instanced mesh its own per-instance sun attribute, on its own copy of the geometry (a mesh of a
 * kind shares its geometry with others; each copy is a few hundred vertices at most).
 */
function geometryFor(mesh: InstancedMesh, count: number): void {
  const g = mesh.geometry.clone();
  const sun = new InstancedBufferAttribute(new Float32Array(count).fill(1), 1);
  sun.setUsage(DynamicDrawUsage);
  g.setAttribute('stzSun', sun);
  mesh.geometry = g;
}

const UP = new Vector3(0, 1, 0);
const tmpQ = new Quaternion();
const tmpP = new Vector3();
const tmpS = new Vector3();
const tmpM = new Matrix4();

/** One instanced mesh of `geometry` at each placed prop, its x axis along the prop's yaw. */
export function instanced(
  name: string,
  geometry: BufferGeometry,
  material: Material,
  list: readonly Placed[],
  scale: (k: number) => readonly [number, number, number],
  lift: (k: number) => number = () => 0,
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, list.length);
  mesh.name = name;
  for (let k = 0; k < list.length; k++) {
    const p = list[k] as Placed;
    const [sx, sy, sz] = scale(k);
    tmpQ.setFromAxisAngle(UP, -p.yaw);
    tmpM.compose(tmpP.set(p.x, p.y + lift(k), p.z), tmpQ, tmpS.set(sx, sy, sz));
    mesh.setMatrixAt(k, tmpM);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  // Baked sun visibility per instance (lit until refreshSun has read the baked tiles).
  geometryFor(mesh, list.length);
  return mesh;
}

export interface ResortStats {
  readonly towers: number;
  readonly stations: number;
  readonly carriers: number;
  readonly poles: number;
  readonly nets: number;
  readonly cableSegments: number;
}

/** The meshes of one resort; dispose() frees them all. */
export class ResortProps {
  readonly group = new Group();
  readonly stats: ResortStats;
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials: Material[] = [];
  /** Each instanced mesh with the props it draws, for refreshSun. */
  private readonly sunLists: Array<{ mesh: InstancedMesh; list: readonly Placed[] }> = [];

  constructor(layout: ResortLayout, opts: { low: boolean }) {
    this.group.name = 'resort';
    const solid = (key: string, colour: number, extra: { vertexColors?: boolean; instanceColours?: boolean } = {}, fadeEndM = 0): MeshStandardMaterial =>
      this.keep(propMaterial(colour, { snow: true, fadeEndM, key }, extra));
    const add = (mesh: InstancedMesh | LineSegments, shadows: boolean, list: readonly Placed[] = []): void => {
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      this.group.add(mesh);
      if (mesh instanceof InstancedMesh) this.sunLists.push({ mesh, list });
    };
    const { towers, stations, carriers, poles, nets, cables } = layout;

    if (towers.length > 0) {
      const pole = this.keepG(new CylinderGeometry(0.22, 0.4, 1, 8, 1).translate(0, 0.5, 0));
      // Sunk a metre into the slope so no foot floats on the coarser far terrain.
      add(instanced('lift-towers', pole, solid('tower', 0x6b7078), towers, (k) => [1, (towers[k]?.heightM ?? 10) + 1, 1], () => -1), true, towers);
      const arm = this.keepG(new BoxGeometry(0.35, 0.35, 1));
      add(instanced('lift-arms', arm, solid('tower', 0x6b7078), towers, (k) => [1, 1, towers[k]?.armM ?? 2], (k) => towers[k]?.heightM ?? 10), true, towers);
    }
    if (stations.length > 0) {
      const g = this.keepG(stationGeometry());
      add(instanced('lift-stations', g, solid('station', 0xffffff, { vertexColors: true }), stations, (k) => stations[k]?.size ?? [4, 3, 4]), true, stations);
    }
    if (cables.length > 0) {
      const g = this.keepG(new BufferGeometry());
      g.setAttribute('position', new BufferAttribute(cables, 3));
      g.computeBoundingSphere();
      const lines = new LineSegments(g, this.keep(cableMaterial()));
      lines.name = 'lift-cables';
      add(lines, false);
    }
    if (!opts.low) {
      for (const kind of [1, 2, 3] as const) {
        const list: Carrier[] = carriers.filter((c) => c.kind === kind);
        if (list.length === 0) continue;
        const g = this.keepG(kind === 1 ? chairGeometry() : kind === 2 ? cabinGeometry(1, 0xc8202c) : cabinGeometry(2.6, 0xd8dde3));
        add(instanced(kind === 1 ? 'lift-chairs' : 'lift-cabins', g, solid('carrier', 0xffffff, { vertexColors: true }), list, () => [1, 1, 1]), kind !== 1, list);
      }
      if (poles.length > 0) {
        const g = this.keepG(new CylinderGeometry(0.035, 0.035, 1.9, 5, 1).translate(0, 0.85, 0));
        const mesh = instanced('piste-poles', g, solid('pole', 0xffffff, { instanceColours: true }, 700), poles, () => [1, 1, 1]);
        const colours = new Float32Array(poles.length * 3);
        const c = new Color();
        poles.forEach((p, k) => {
          c.setHex(POLE_PAINT[POLE_COLOURS[p.colour] ?? 'orange']);
          colours.set([c.r, c.g, c.b], k * 3);
        });
        mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
        add(mesh, false, poles);
      }
      if (nets.length > 0) {
        const g = this.keepG(new BoxGeometry(1, 1.5, 0.06).translate(0, 0.75, 0));
        const net = this.keep(propMaterial(0xf06a10, { snow: false, fadeEndM: 900, key: 'net', lattice: true }));
        add(instanced('piste-nets', g, net, nets, (k) => [nets[k]?.lenM ?? 12, 1, 1]), false, nets);
      }
    }
    this.stats = {
      towers: towers.length,
      stations: stations.length,
      carriers: opts.low ? 0 : carriers.length,
      poles: opts.low ? 0 : poles.length,
      nets: opts.low ? 0 : nets.length,
      cableSegments: cables.length / 6,
    };
  }

  /** Reads every prop's baked sun visibility at its foot (call as tiles bake; a few thousand lookups). */
  refreshSun(sunAt: (x: number, z: number) => number): void {
    for (const { mesh, list } of this.sunLists) {
      const attr = mesh.geometry.getAttribute('stzSun');
      if (!(attr instanceof InstancedBufferAttribute)) continue;
      const a = attr.array as Float32Array;
      for (let k = 0; k < list.length; k++) {
        const p = list[k] as Placed;
        a[k] = sunAt(p.x, p.z);
      }
      attr.needsUpdate = true;
    }
  }

  private keep<M extends Material>(m: M): M {
    this.materials.push(m);
    return m;
  }

  private keepG(g: BufferGeometry): BufferGeometry {
    this.geometries.push(g);
    return g;
  }

  dispose(): void {
    for (const { mesh } of this.sunLists) {
      // The mesh's own geometry copy; the originals go with this.geometries.
      mesh.geometry.dispose();
      mesh.dispose();
    }
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.group.clear();
  }
}

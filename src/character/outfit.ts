// Builds clothing as skinned shells of the base body: pick the body surface a
// garment covers, push it out along the surface normal by the garment's
// thickness, smooth away the anatomy (Taubin smoothing, which does not shrink
// the shape), soften the skin weights so cloth bends in wider creases than skin,
// and roll the open edges into a hem. Every shell keeps the body's skeleton, so
// it deforms with the rider exactly like the body under it.
//
// Pure functions over typed arrays: runs in the browser and in Node tests.

import { REGIONS, regionWeights, type BodyData, type BodyRegion } from './bodyData.ts';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Region weights of one body vertex. */
export type RegionWeights = Readonly<Record<BodyRegion, number>>;

export interface GarmentSpec {
  readonly name: string;
  /** Whether the body surface at this bind-pose point (with these region weights) is covered. */
  include(p: Vec3, w: RegionWeights): boolean;
  /** Shell thickness above the skin at this point, metres. */
  offset(p: Vec3, w: RegionWeights): number;
  /** Taubin smoothing passes after the offset. */
  readonly smooth: number;
  /** Skin-weight diffusion passes (wider, softer creases). */
  readonly weightSmooth: number;
  /** Bind every vertex to this joint only (rigid gear such as the goggles). */
  readonly rigidJoint?: string;
  /** Depth of the rolled hem along open edges, metres (0 for none). */
  readonly hem: number;
  /** Optional last shaping pass over the bind-pose positions (x, y, z interleaved). */
  shape?(positions: Float32Array): void;
}

export interface GarmentGeometry {
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly skinIndex: Uint16Array;
  readonly skinWeight: Float32Array;
  readonly index: Uint32Array;
  /** Per-vertex ambient occlusion, 0..1 (1 = open). */
  readonly ao: Float32Array;
  /** Number of open-edge (hem) vertices. */
  readonly hemVertices: number;
}

interface Welded {
  /** Welded group of each body vertex. */
  readonly group: Int32Array;
  /** One representative body vertex per group. */
  readonly rep: Int32Array;
  readonly normals: Float32Array;
  readonly regions: RegionWeights[];
}

const WELD_QUANTUM = 1e-4;

/** Merges body vertices that share a position (UV seams split them). */
export function weld(body: BodyData): Welded {
  const count = body.positions.length / 3;
  const map = new Map<string, number>();
  const group = new Int32Array(count);
  const reps: number[] = [];
  for (let v = 0; v < count; v++) {
    const key = `${Math.round((body.positions[v * 3] ?? 0) / WELD_QUANTUM)},${Math.round((body.positions[v * 3 + 1] ?? 0) / WELD_QUANTUM)},${Math.round((body.positions[v * 3 + 2] ?? 0) / WELD_QUANTUM)}`;
    let g = map.get(key);
    if (g === undefined) {
      g = reps.length;
      map.set(key, g);
      reps.push(v);
    }
    group[v] = g;
  }
  const normals = new Float32Array(reps.length * 3);
  for (let v = 0; v < count; v++) {
    const g = group[v] ?? 0;
    normals[g * 3] = (normals[g * 3] ?? 0) + (body.normals[v * 3] ?? 0);
    normals[g * 3 + 1] = (normals[g * 3 + 1] ?? 0) + (body.normals[v * 3 + 1] ?? 0);
    normals[g * 3 + 2] = (normals[g * 3 + 2] ?? 0) + (body.normals[v * 3 + 2] ?? 0);
  }
  for (let g = 0; g < reps.length; g++) {
    const l = Math.hypot(normals[g * 3] ?? 0, normals[g * 3 + 1] ?? 0, normals[g * 3 + 2] ?? 0) || 1;
    normals[g * 3] = (normals[g * 3] ?? 0) / l;
    normals[g * 3 + 1] = (normals[g * 3 + 1] ?? 0) / l;
    normals[g * 3 + 2] = (normals[g * 3 + 2] ?? 1) / l;
  }
  const rw = regionWeights(body);
  const regions = reps.map((v) => {
    const r = {} as Record<BodyRegion, number>;
    REGIONS.forEach((name, k) => (r[name] = rw[v * REGIONS.length + k] ?? 0));
    return r;
  });
  return { group, rep: Int32Array.from(reps), normals, regions };
}

function vtx(a: ArrayLike<number>, i: number): Vec3 {
  return { x: a[i * 3] ?? 0, y: a[i * 3 + 1] ?? 0, z: a[i * 3 + 2] ?? 0 };
}

/** Neighbour lists from a triangle list over `count` vertices. */
function adjacency(index: ArrayLike<number>, count: number): number[][] {
  const sets = Array.from({ length: count }, () => new Set<number>());
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] ?? 0;
    const b = index[t + 1] ?? 0;
    const c = index[t + 2] ?? 0;
    sets[a]?.add(b).add(c);
    sets[b]?.add(a).add(c);
    sets[c]?.add(a).add(b);
  }
  return sets.map((s) => [...s]);
}

/** Directed open edges (a -> b as they appear in their only triangle). */
function openEdges(index: ArrayLike<number>): Array<[number, number]> {
  const count = new Map<string, number>();
  const key = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index[t + e] ?? 0;
      const b = index[t + ((e + 1) % 3)] ?? 0;
      count.set(key(a, b), (count.get(key(a, b)) ?? 0) + 1);
    }
  }
  const edges: Array<[number, number]> = [];
  for (let t = 0; t < index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index[t + e] ?? 0;
      const b = index[t + ((e + 1) % 3)] ?? 0;
      if (count.get(key(a, b)) === 1) edges.push([a, b]);
    }
  }
  return edges;
}

/** Area-weighted vertex normals. */
export function vertexNormals(positions: Float32Array, index: ArrayLike<number>): Float32Array {
  const n = new Float32Array(positions.length);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] ?? 0;
    const b = index[t + 1] ?? 0;
    const c = index[t + 2] ?? 0;
    const ax = positions[a * 3] ?? 0;
    const ay = positions[a * 3 + 1] ?? 0;
    const az = positions[a * 3 + 2] ?? 0;
    const e1x = (positions[b * 3] ?? 0) - ax;
    const e1y = (positions[b * 3 + 1] ?? 0) - ay;
    const e1z = (positions[b * 3 + 2] ?? 0) - az;
    const e2x = (positions[c * 3] ?? 0) - ax;
    const e2y = (positions[c * 3 + 1] ?? 0) - ay;
    const e2z = (positions[c * 3 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const v of [a, b, c]) {
      n[v * 3] = (n[v * 3] ?? 0) + nx;
      n[v * 3 + 1] = (n[v * 3 + 1] ?? 0) + ny;
      n[v * 3 + 2] = (n[v * 3 + 2] ?? 0) + nz;
    }
  }
  for (let v = 0; v < n.length / 3; v++) {
    const l = Math.hypot(n[v * 3] ?? 0, n[v * 3 + 1] ?? 0, n[v * 3 + 2] ?? 0) || 1;
    n[v * 3] = (n[v * 3] ?? 0) / l;
    n[v * 3 + 1] = (n[v * 3 + 1] ?? 0) / l;
    n[v * 3 + 2] = (n[v * 3 + 2] ?? 0) / l;
  }
  return n;
}

/** Taubin lambda/mu smoothing. Open-edge vertices smooth only along the edge, so hems stay put but lose their zigzag. */
function taubin(positions: Float32Array, neighbours: number[][], boundaryNeighbours: Map<number, number[]>, passes: number): void {
  const tmp = new Float32Array(positions.length);
  const step = (factor: number): void => {
    for (let v = 0; v < neighbours.length; v++) {
      const ns = boundaryNeighbours.get(v) ?? neighbours[v] ?? [];
      if (ns.length === 0) {
        tmp[v * 3] = positions[v * 3] ?? 0;
        tmp[v * 3 + 1] = positions[v * 3 + 1] ?? 0;
        tmp[v * 3 + 2] = positions[v * 3 + 2] ?? 0;
        continue;
      }
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const u of ns) {
        sx += positions[u * 3] ?? 0;
        sy += positions[u * 3 + 1] ?? 0;
        sz += positions[u * 3 + 2] ?? 0;
      }
      const px = positions[v * 3] ?? 0;
      const py = positions[v * 3 + 1] ?? 0;
      const pz = positions[v * 3 + 2] ?? 0;
      tmp[v * 3] = px + factor * (sx / ns.length - px);
      tmp[v * 3 + 1] = py + factor * (sy / ns.length - py);
      tmp[v * 3 + 2] = pz + factor * (sz / ns.length - pz);
    }
    positions.set(tmp);
  };
  for (let k = 0; k < passes; k++) {
    step(0.5);
    step(-0.53);
  }
}

/** Diffuses 4-influence skin weights over the mesh, keeping the top four. */
function smoothWeights(joints: Uint16Array, weights: Float32Array, neighbours: number[][], passes: number): void {
  for (let pass = 0; pass < passes; pass++) {
    const nextJ = new Uint16Array(joints.length);
    const nextW = new Float32Array(weights.length);
    for (let v = 0; v < neighbours.length; v++) {
      const acc = new Map<number, number>();
      const add = (u: number, scale: number): void => {
        for (let k = 0; k < 4; k++) {
          const w = weights[u * 4 + k] ?? 0;
          if (w > 0) acc.set(joints[u * 4 + k] ?? 0, (acc.get(joints[u * 4 + k] ?? 0) ?? 0) + w * scale);
        }
      };
      const ns = neighbours[v] ?? [];
      add(v, 1);
      for (const u of ns) add(u, 1 / Math.max(1, ns.length));
      const top = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
      top.forEach(([j, w], k) => {
        nextJ[v * 4 + k] = j;
        nextW[v * 4 + k] = w / sum;
      });
    }
    joints.set(nextJ);
    weights.set(nextW);
  }
}

/** Builds one garment shell from the body. */
export function buildGarment(body: BodyData, welded: Welded, spec: GarmentSpec): GarmentGeometry {
  const groups = welded.rep.length;
  const selected = new Uint8Array(groups);
  for (let g = 0; g < groups; g++) {
    const p = vtx(body.positions, welded.rep[g] ?? 0);
    if (spec.include(p, welded.regions[g] as RegionWeights)) selected[g] = 1;
  }
  // Triangles fully inside the garment, on welded vertices.
  const local = new Int32Array(groups).fill(-1);
  const order: number[] = [];
  const tris: number[] = [];
  for (let t = 0; t < body.index.length; t += 3) {
    const g0 = welded.group[body.index[t] ?? 0] ?? 0;
    const g1 = welded.group[body.index[t + 1] ?? 0] ?? 0;
    const g2 = welded.group[body.index[t + 2] ?? 0] ?? 0;
    if (!selected[g0] || !selected[g1] || !selected[g2] || g0 === g1 || g1 === g2 || g0 === g2) continue;
    for (const g of [g0, g1, g2]) {
      if (local[g] === -1) {
        local[g] = order.length;
        order.push(g);
      }
      tris.push(local[g] ?? 0);
    }
  }
  if (tris.length === 0) throw new Error(`Garment ${spec.name} covers no triangles`);
  const count = order.length;
  const positions = new Float32Array(count * 3);
  const joints = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const g = order[i] ?? 0;
    const v = welded.rep[g] ?? 0;
    const p = vtx(body.positions, v);
    const d = spec.offset(p, welded.regions[g] as RegionWeights);
    positions[i * 3] = p.x + (welded.normals[g * 3] ?? 0) * d;
    positions[i * 3 + 1] = p.y + (welded.normals[g * 3 + 1] ?? 0) * d;
    positions[i * 3 + 2] = p.z + (welded.normals[g * 3 + 2] ?? 0) * d;
    for (let k = 0; k < 4; k++) {
      joints[i * 4 + k] = body.skinIndex[v * 4 + k] ?? 0;
      weights[i * 4 + k] = body.skinWeight[v * 4 + k] ?? 0;
    }
  }

  const neighbours = adjacency(tris, count);
  const edges = openEdges(tris);
  const boundaryNeighbours = new Map<number, number[]>();
  for (const [a, b] of edges) {
    boundaryNeighbours.set(a, [...(boundaryNeighbours.get(a) ?? []), b]);
    boundaryNeighbours.set(b, [...(boundaryNeighbours.get(b) ?? []), a]);
  }
  taubin(positions, neighbours, boundaryNeighbours, spec.smooth);
  spec.shape?.(positions);

  if (spec.rigidJoint !== undefined) {
    const j = body.boneNames.indexOf(spec.rigidJoint);
    if (j < 0) throw new Error(`Garment ${spec.name}: no joint ${spec.rigidJoint}`);
    joints.fill(0);
    weights.fill(0);
    for (let i = 0; i < count; i++) {
      joints[i * 4] = j;
      weights[i * 4] = 1;
    }
  } else {
    smoothWeights(joints, weights, neighbours, spec.weightSmooth);
  }

  // Ambient occlusion from local concavity: neighbours sitting above the surface mean a crease.
  const baseNormals = vertexNormals(positions, tris);
  const ao = new Float32Array(count).fill(1);
  for (let v = 0; v < count; v++) {
    const ns = neighbours[v] ?? [];
    if (ns.length === 0) continue;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let len = 0;
    const px = positions[v * 3] ?? 0;
    const py = positions[v * 3 + 1] ?? 0;
    const pz = positions[v * 3 + 2] ?? 0;
    for (const u of ns) {
      const dx = (positions[u * 3] ?? 0) - px;
      const dy = (positions[u * 3 + 1] ?? 0) - py;
      const dz = (positions[u * 3 + 2] ?? 0) - pz;
      cx += dx;
      cy += dy;
      cz += dz;
      len += Math.hypot(dx, dy, dz);
    }
    const concave = (cx * (baseNormals[v * 3] ?? 0) + cy * (baseNormals[v * 3 + 1] ?? 0) + cz * (baseNormals[v * 3 + 2] ?? 0)) / Math.max(1e-6, len);
    ao[v] = 1 - Math.min(0.45, Math.max(0, concave * 2.2));
  }

  // Hem: each open-edge vertex gets an inner twin pushed back towards the body,
  // joined by a strip, so the edge reads as cloth with thickness.
  const hemTwin = new Map<number, number>();
  const extraPos: number[] = [];
  const extraTris: number[] = [];
  if (spec.hem > 0) {
    for (const [a, b] of edges) {
      for (const v of [a, b]) {
        if (hemTwin.has(v)) continue;
        hemTwin.set(v, count + hemTwin.size);
        extraPos.push(
          (positions[v * 3] ?? 0) - (baseNormals[v * 3] ?? 0) * spec.hem,
          (positions[v * 3 + 1] ?? 0) - (baseNormals[v * 3 + 1] ?? 0) * spec.hem,
          (positions[v * 3 + 2] ?? 0) - (baseNormals[v * 3 + 2] ?? 0) * spec.hem,
        );
      }
      const a2 = hemTwin.get(a) ?? 0;
      const b2 = hemTwin.get(b) ?? 0;
      // The edge runs a -> b in its triangle, so b -> a keeps the strip facing outwards.
      extraTris.push(b, a, a2, b, a2, b2);
    }
  }
  const total = count + hemTwin.size;
  const outPos = new Float32Array(total * 3);
  outPos.set(positions);
  outPos.set(extraPos, count * 3);
  const outJ = new Uint16Array(total * 4);
  const outW = new Float32Array(total * 4);
  outJ.set(joints);
  outW.set(weights);
  const outAo = new Float32Array(total);
  outAo.set(ao);
  for (const [v, twin] of hemTwin) {
    for (let k = 0; k < 4; k++) {
      outJ[twin * 4 + k] = joints[v * 4 + k] ?? 0;
      outW[twin * 4 + k] = weights[v * 4 + k] ?? 0;
    }
    outAo[twin] = 0.55;
  }
  const index = Uint32Array.from([...tris, ...extraTris]);
  return {
    name: spec.name,
    positions: outPos,
    normals: vertexNormals(outPos, index),
    skinIndex: outJ,
    skinWeight: outW,
    index,
    ao: outAo,
    hemVertices: hemTwin.size,
  };
}

/** Body triangles to keep visible (the rest is under clothes and would only poke through). */
export function exposedBodyIndex(body: BodyData, visible: (p: Vec3) => boolean): Uint32Array {
  const out: number[] = [];
  for (let t = 0; t < body.index.length; t += 3) {
    const a = body.index[t] ?? 0;
    const b = body.index[t + 1] ?? 0;
    const c = body.index[t + 2] ?? 0;
    if (visible(vtx(body.positions, a)) || visible(vtx(body.positions, b)) || visible(vtx(body.positions, c))) out.push(a, b, c);
  }
  return Uint32Array.from(out);
}

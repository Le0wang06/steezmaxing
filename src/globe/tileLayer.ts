// Tiled level of detail on the sphere. Each selected web-mercator tile becomes
// a curved patch displaced by terrarium elevation, draped with Sentinel-2
// cloudless imagery (EOX, 2016, CC BY 4.0). While a tile's own data loads it
// borrows its nearest loaded ancestor's imagery and heights, so zooming in
// sharpens instead of popping. Skirts hide cracks between levels.

import * as THREE from 'three';
import { EARTH_RADIUS_KM, latLonToVec } from './geo.ts';
import type { HeightCache } from './heights.ts';
import { SURFACE_GLSL, type SharedUniforms } from './earth.ts';
import { DEFAULT_TILE_OPTIONS, selectTiles, tileBounds, tileId, tileLat, type TileId, type TileSelectOptions } from './tiles.ts';

export const IMAGERY_URL = (z: number, x: number, y: number): string =>
  `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`;
export const IMAGERY_MAX_ZOOM = 14;
const IMAGERY_PARALLEL = 8;
const IMAGERY_TIMEOUT_MS = 15_000;
const MAX_NODES = 520;
const MAX_TEXTURES = 420;
const REBUILDS_PER_FRAME = 10;

/** Elevation zoom and grid size used to build a tile's patch. */
export function patchSpec(z: number): { elevZoom: number; segments: number } {
  if (z >= 12) return { elevZoom: Math.min(12, z - 2), segments: 64 };
  return { elevZoom: Math.max(0, z - 3), segments: 32 };
}

interface ImageryEntry {
  /** Requested ahead of need (the drop-in's final view): load even when not drawn. */
  pinned: boolean;
  tex: THREE.Texture | null;
  state: 'queued' | 'loading' | 'ready' | 'failed';
  priority: number;
  lastUsed: number;
  failedAt: number;
}

interface TileNode {
  readonly id: TileId;
  readonly key: string;
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  heightZoom: number;
  lastSeen: number;
}

const VERTEX = /* glsl */ `
  attribute vec3 up;
  attribute float elev;
  attribute float skirt;
  attribute vec2 grad;
  attribute vec2 buv;
  uniform float uExag;
  varying vec2 vUv;
  varying vec2 vBuv;
  varying vec3 vUp;
  varying vec3 vWorld;
  varying float vElev;
  varying vec2 vGrad;
  void main() {
    vUv = uv;
    vBuv = buv;
    vUp = up;
    vElev = elev;
    vGrad = grad;
    vec3 p = position + up * (max(elev, 0.0) * uExag - skirt);
    vec4 w = modelMatrix * vec4(p, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uDay;
  uniform sampler2D uImagery;
  uniform vec4 uImageryRect;
  uniform float uImageryWeight;
  uniform float uExag;
  varying vec2 vUv;
  varying vec2 vBuv;
  varying vec3 vUp;
  varying vec3 vWorld;
  varying float vElev;
  varying vec2 vGrad;
  ${SURFACE_GLSL}
  void main() {
    vec3 up = normalize(vUp);
    vec3 base = texture2D(uDay, vBuv).rgb;
    vec3 img = texture2D(uImagery, uImageryRect.xy + vUv * uImageryRect.zw).rgb;
    // Sentinel-2 cloudless reads a little dark and flat next to Blue Marble; lift it gently.
    img = pow(img * 1.18, vec3(0.92));
    float land = smoothstep(-0.004, 0.003, vElev);
    // Satellite imagery for land and the shallows (its coastlines are sharp);
    // the bathymetry map only out where the sea is deep.
    // A long blend over depth reads as the sea darkening offshore, not as a seam.
    float shelf = smoothstep(-1.2, -0.02, vElev);
    vec3 imgSea = mix(img, base, (1.0 - land) * 0.4);
    vec3 albedo = mix(base, imgSea, uImageryWeight * shelf);
    vec3 east = normalize(vec3(up.z, 0.0, -up.x) + vec3(1e-6, 0.0, 0.0));
    vec3 north = cross(up, east);
    vec3 n = normalize(up - uExag * (vGrad.x * east + vGrad.y * north));
    float water = (1.0 - land) * max(waterMask(base), 0.6);
    vec3 col = shadeSurface(albedo, up, n, vWorld, water, vBuv);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export interface TileFrame {
  readonly camera: THREE.PerspectiveCamera;
  readonly viewportHeight: number;
  /** 0 hides the layer entirely; imagery blends in toward 1. */
  readonly imageryWeight: number;
  readonly enabled: boolean;
}

export class TileLayer {
  readonly group = new THREE.Group();
  private readonly nodes = new Map<string, TileNode>();
  private readonly imagery = new Map<string, ImageryEntry>();
  private readonly heights: HeightCache;
  private readonly shared: SharedUniforms;
  private readonly maxAnisotropy: number;
  private readonly blank: THREE.Texture;
  private readonly options: TileSelectOptions;
  private frame = 0;
  private imageryActive = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  /** Tiles drawn last frame (for tests and the status line). */
  selected: TileId[] = [];
  /** Network failures since start (imagery). */
  imageryFailures = 0;

  constructor(heights: HeightCache, shared: SharedUniforms, renderer: THREE.WebGLRenderer, options: Partial<TileSelectOptions> = {}) {
    this.heights = heights;
    this.shared = shared;
    this.options = { ...DEFAULT_TILE_OPTIONS, ...options };
    this.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const data = new Uint8Array([40, 60, 40, 255]);
    this.blank = new THREE.DataTexture(data, 1, 1);
    this.blank.needsUpdate = true;
    this.group.name = 'tiles';
  }

  /** Bytes in flight or cached are not tracked; this is the count of ready imagery tiles. */
  get readyImagery(): number {
    let n = 0;
    for (const e of this.imagery.values()) if (e.state === 'ready') n++;
    return n;
  }

  /** True when every drawn tile shows its own imagery and heights (for the hold frame). */
  get settled(): boolean {
    for (const t of this.selected) {
      const node = this.nodes.get(tileId(t));
      if (!node || node.heightZoom < patchSpec(t.z).elevZoom) return false;
      if (t.z <= IMAGERY_MAX_ZOOM && this.imagery.get(tileId(t))?.state !== 'ready') return false;
    }
    return true;
  }

  update(f: TileFrame): void {
    this.frame++;
    if (!f.enabled) {
      this.group.visible = false;
      this.selected = [];
      return;
    }
    this.group.visible = true;
    const cam = f.camera;
    this.projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projView);
    const sphere = this.sphere;
    const frustum = this.frustum;
    this.selected = selectTiles(
      {
        camera: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
        fovY: (cam.fov * Math.PI) / 180,
        viewportHeight: f.viewportHeight,
        inView: (s) => {
          sphere.center.set(s.center.x, s.center.y, s.center.z);
          sphere.radius = s.radius;
          return frustum.intersectsSphere(sphere);
        },
      },
      this.options,
    );
    for (const node of this.nodes.values()) node.mesh.visible = false;
    let rebuilds = 0;
    this.selected.forEach((t, rank) => {
      const key = tileId(t);
      let node = this.nodes.get(key);
      if (!node) {
        node = this.createNode(t, key);
        this.nodes.set(key, node);
        this.group.add(node.mesh);
      }
      node.lastSeen = this.frame;
      node.mesh.visible = true;
      const spec = patchSpec(t.z);
      const ex = t.x >> (t.z - spec.elevZoom);
      const ey = t.y >> (t.z - spec.elevZoom);
      if (!this.heights.has(spec.elevZoom, ex, ey)) this.heights.want(spec.elevZoom, ex, ey, rank);
      const best = this.bestHeightZoom(t, spec.elevZoom);
      if (best > node.heightZoom && rebuilds < REBUILDS_PER_FRAME) {
        this.buildGeometry(node, best);
        rebuilds++;
      }
      // Imagery: the first two levels above the base map are mostly Blue Marble anyway.
      const weight = f.imageryWeight * THREE.MathUtils.smoothstep(t.z, this.options.minZoom, this.options.minZoom + 2);
      if (weight > 0.01) this.wantImagery(t, rank);
      this.bindImagery(node, t, weight);
    });
    this.pumpImagery();
    this.evict();
  }

  /**
   * Starts loading the tiles a future view will need (the end of the drop-in),
   * ahead of anything drawn now. Returns how many tiles that view uses.
   */
  prefetch(camera: { x: number; y: number; z: number }, fovY: number, viewportHeight: number, aspect: number): number {
    // No frustum here: a slightly wider fan of tiles is cheap insurance against the final heading.
    const view = selectTiles({ camera, fovY: Math.min(2.6, fovY * Math.max(1, aspect)), viewportHeight }, this.options);
    view.slice(0, 160).forEach((t, rank) => {
      const spec = patchSpec(t.z);
      this.heights.want(spec.elevZoom, t.x >> (t.z - spec.elevZoom), t.y >> (t.z - spec.elevZoom), -1000 + rank);
      if (t.z > IMAGERY_MAX_ZOOM) return;
      const key = tileId(t);
      const e = this.imagery.get(key);
      if (e) {
        e.pinned = e.state !== 'ready';
        e.priority = -1000 + rank;
        e.lastUsed = this.frame;
      } else {
        this.imagery.set(key, { pinned: true, tex: null, state: 'queued', priority: -1000 + rank, lastUsed: this.frame, failedAt: 0 });
      }
    });
    return view.length;
  }

  private bestHeightZoom(t: TileId, elevZoom: number): number {
    for (let z = elevZoom; z >= 0; z--) {
      const d = t.z - z;
      if (this.heights.has(z, t.x >> d, t.y >> d)) return z;
    }
    return -1;
  }

  private createNode(t: TileId, key: string): TileNode {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        ...this.shared,
        uImagery: { value: this.blank },
        uImageryRect: { value: new THREE.Vector4(0, 0, 1, 1) },
        uImageryWeight: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
    });
    const b = tileBounds(t);
    const center = latLonToVec((b.north + b.south) / 2, (b.west + b.east) / 2, EARTH_RADIUS_KM);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    mesh.position.set(center.x, center.y, center.z);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    mesh.name = `tile ${key}`;
    const node: TileNode = { id: t, key, mesh, material, heightZoom: -2, lastSeen: this.frame };
    this.buildGeometry(node, this.bestHeightZoom(t, patchSpec(t.z).elevZoom));
    return node;
  }

  /** Builds the patch from the elevation tile at `heightZoom` (an ancestor of the tile), or flat when -1. */
  private buildGeometry(node: TileNode, heightZoom: number): void {
    const t = node.id;
    const { segments: n } = patchSpec(t.z);
    const b = tileBounds(t);
    const center = node.mesh.position;
    const side = n + 1;
    const count = side * side + 4 * side;
    const pos = new Float32Array(count * 3);
    const up = new Float32Array(count * 3);
    const elev = new Float32Array(count);
    const skirt = new Float32Array(count);
    const grad = new Float32Array(count * 2);
    const uv = new Float32Array(count * 2);
    const buv = new Float32Array(count * 2);
    const lats = new Float64Array(side);
    for (let j = 0; j < side; j++) lats[j] = tileLat(t.y + j / n, t.z);

    // Heights on the grid, sampled bilinearly from the ancestor elevation tile (clamped to it).
    const hgrid = new Float32Array(side * side);
    if (heightZoom >= 0) {
      const d = t.z - heightZoom;
      const tile = this.heights.get(heightZoom, t.x >> d, t.y >> d);
      if (tile) {
        const span = 256 / 2 ** d;
        const ox = (t.x - ((t.x >> d) << d)) * span;
        const oy = (t.y - ((t.y >> d) << d)) * span;
        for (let j = 0; j < side; j++) {
          for (let i = 0; i < side; i++) {
            const px = Math.min(255, Math.max(0, ox + (i / n) * span - 0.5));
            const py = Math.min(255, Math.max(0, oy + (j / n) * span - 0.5));
            const x0 = Math.min(254, Math.floor(px));
            const y0 = Math.min(254, Math.floor(py));
            const ax = px - x0;
            const ay = py - y0;
            const h00 = tile[y0 * 256 + x0] ?? 0;
            const h10 = tile[y0 * 256 + x0 + 1] ?? 0;
            const h01 = tile[(y0 + 1) * 256 + x0] ?? 0;
            const h11 = tile[(y0 + 1) * 256 + x0 + 1] ?? 0;
            hgrid[j * side + i] = (h00 * (1 - ax) + h10 * ax) * (1 - ay) + (h01 * (1 - ax) + h11 * ax) * ay;
          }
        }
      } else {
        heightZoom = -1;
      }
    }

    const dLon = ((b.east - b.west) * Math.PI) / 180 / n;
    const tileKm = (2 * Math.PI * EARTH_RADIUS_KM) / 2 ** t.z;
    const skirtDepth = 0.05 + tileKm * 0.01;
    const write = (k: number, i: number, j: number, depth: number): void => {
      const lat = lats[j] ?? 0;
      const lon = b.west + ((b.east - b.west) * i) / n;
      const v = latLonToVec(lat, lon, EARTH_RADIUS_KM);
      pos[k * 3] = v.x - center.x;
      pos[k * 3 + 1] = v.y - center.y;
      pos[k * 3 + 2] = v.z - center.z;
      up[k * 3] = v.x / EARTH_RADIUS_KM;
      up[k * 3 + 1] = v.y / EARTH_RADIUS_KM;
      up[k * 3 + 2] = v.z / EARTH_RADIUS_KM;
      const h = (hgrid[j * side + i] ?? 0) / 1000;
      elev[k] = h;
      skirt[k] = depth;
      // Slope from neighbouring grid points (km per km), east and north.
      const iw = Math.max(0, i - 1);
      const ie = Math.min(n, i + 1);
      const jn = Math.max(0, j - 1);
      const js = Math.min(n, j + 1);
      const cosLat = Math.cos((lat * Math.PI) / 180);
      const dx = EARTH_RADIUS_KM * cosLat * dLon * (ie - iw);
      const dy = (EARTH_RADIUS_KM * (((lats[jn] ?? 0) - (lats[js] ?? 0)) * Math.PI)) / 180;
      const he = Math.max(0, hgrid[j * side + ie] ?? 0) - Math.max(0, hgrid[j * side + iw] ?? 0);
      const hn = Math.max(0, hgrid[jn * side + i] ?? 0) - Math.max(0, hgrid[js * side + i] ?? 0);
      grad[k * 2] = dx > 0 ? he / 1000 / dx : 0;
      grad[k * 2 + 1] = dy > 0 ? hn / 1000 / dy : 0;
      uv[k * 2] = i / n;
      uv[k * 2 + 1] = j / n;
      buv[k * 2] = (lon + 180) / 360;
      buv[k * 2 + 1] = (lat + 90) / 180;
    };
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) write(j * side + i, i, j, 0);

    const indices: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * side + i;
        const c = a + side;
        indices.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
    // Skirts: a copy of each edge, pushed down, stitched to the edge.
    let k = side * side;
    const edges: [number, number][][] = [
      Array.from({ length: side }, (_, i) => [i, 0] as [number, number]),
      Array.from({ length: side }, (_, j) => [n, j] as [number, number]),
      Array.from({ length: side }, (_, i) => [n - i, n] as [number, number]),
      Array.from({ length: side }, (_, j) => [0, n - j] as [number, number]),
    ];
    for (const edge of edges) {
      const start = k;
      for (const [i, j] of edge) write(k++, i, j, skirtDepth);
      for (let e = 0; e < side - 1; e++) {
        const [i0, j0] = edge[e]!;
        const [i1, j1] = edge[e + 1]!;
        const top0 = j0 * side + i0;
        const top1 = j1 * side + i1;
        const bot0 = start + e;
        const bot1 = start + e + 1;
        indices.push(top0, top1, bot0, top1, bot1, bot0);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('up', new THREE.BufferAttribute(up, 3));
    g.setAttribute('elev', new THREE.BufferAttribute(elev, 1));
    g.setAttribute('skirt', new THREE.BufferAttribute(skirt, 1));
    g.setAttribute('grad', new THREE.BufferAttribute(grad, 2));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('buv', new THREE.BufferAttribute(buv, 2));
    g.setIndex(indices);
    node.mesh.geometry.dispose();
    node.mesh.geometry = g;
    node.heightZoom = heightZoom;
  }

  private wantImagery(t: TileId, priority: number): void {
    if (t.z > IMAGERY_MAX_ZOOM) return;
    const key = tileId(t);
    const e = this.imagery.get(key);
    if (e) {
      e.lastUsed = this.frame;
      e.priority = priority;
      if (e.state === 'failed' && performance.now() - e.failedAt > 20_000) e.state = 'queued';
      return;
    }
    this.imagery.set(key, { pinned: false, tex: null, state: 'queued', priority, lastUsed: this.frame, failedAt: 0 });
  }

  private bindImagery(node: TileNode, t: TileId, weight: number): void {
    const u = node.material.uniforms;
    for (let d = 0; d <= Math.min(10, t.z); d++) {
      const a = { z: t.z - d, x: t.x >> d, y: t.y >> d };
      const e = this.imagery.get(tileId(a));
      if (e?.state === 'ready' && e.tex) {
        e.lastUsed = this.frame;
        const s = 1 / 2 ** d;
        (u['uImagery'] as { value: THREE.Texture }).value = e.tex;
        (u['uImageryRect'] as { value: THREE.Vector4 }).value.set((t.x - (a.x << d)) * s, (t.y - (a.y << d)) * s, s, s);
        (u['uImageryWeight'] as { value: number }).value = weight;
        return;
      }
    }
    (u['uImagery'] as { value: THREE.Texture }).value = this.blank;
    (u['uImageryWeight'] as { value: number }).value = 0;
  }

  private pumpImagery(): void {
    if (this.imageryActive >= IMAGERY_PARALLEL) return;
    const queued: [string, ImageryEntry][] = [];
    for (const [key, e] of this.imagery) if (e.state === 'queued' && (e.lastUsed === this.frame || e.pinned)) queued.push([key, e]);
    queued.sort((a, b) => a[1].priority - b[1].priority);
    for (const [key, e] of queued) {
      if (this.imageryActive >= IMAGERY_PARALLEL) break;
      this.imageryActive++;
      e.state = 'loading';
      void this.loadImagery(key, e).finally(() => {
        this.imageryActive--;
      });
    }
  }

  private async loadImagery(key: string, e: ImageryEntry): Promise<void> {
    const [z, x, y] = key.split('/').map(Number) as [number, number, number];
    try {
      const res = await fetch(IMAGERY_URL(z, x, y), { mode: 'cors', signal: AbortSignal.timeout(IMAGERY_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) throw new Error(`Unexpected ${blob.type}`);
      const bitmap = await createImageBitmap(blob);
      if (!this.imagery.has(key)) {
        bitmap.close();
        return;
      }
      const tex = new THREE.Texture(bitmap as unknown as HTMLImageElement);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.maxAnisotropy;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
      e.tex = tex;
      e.state = 'ready';
      e.pinned = false;
    } catch {
      e.pinned = false;
      e.state = 'failed';
      e.failedAt = performance.now();
      this.imageryFailures++;
    }
  }

  private evict(): void {
    if (this.nodes.size > MAX_NODES) {
      const old = [...this.nodes.values()].filter((n) => n.lastSeen !== this.frame).sort((a, b) => a.lastSeen - b.lastSeen);
      for (const node of old.slice(0, this.nodes.size - MAX_NODES)) {
        this.group.remove(node.mesh);
        node.mesh.geometry.dispose();
        node.material.dispose();
        this.nodes.delete(node.key);
      }
    }
    if (this.imagery.size > MAX_TEXTURES) {
      const old = [...this.imagery.entries()]
        .filter(([, e]) => e.lastUsed < this.frame - 2 && e.state !== 'loading' && !e.pinned)
        .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
      for (const [key, e] of old.slice(0, this.imagery.size - MAX_TEXTURES)) {
        if (e.tex) {
          (e.tex.image as ImageBitmap | undefined)?.close?.();
          e.tex.dispose();
        }
        this.imagery.delete(key);
      }
    }
  }

  dispose(): void {
    for (const node of this.nodes.values()) {
      node.mesh.geometry.dispose();
      node.material.dispose();
    }
    for (const e of this.imagery.values()) e.tex?.dispose();
    this.nodes.clear();
    this.imagery.clear();
    this.blank.dispose();
  }
}

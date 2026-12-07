// Streams the world around the camera: fetches zoom-13 tiles ahead, has the
// worker bake them, draws each tile as quadtree nodes at the level its
// distance needs, sinks the zoom-10 backdrop under whatever is drawn, grows
// and drops forests, and rebuilds the physics heightmap around the rider
// before the rider gets near its edge.
//
// Main-thread work per frame is bounded: at most one tile is attached or one
// forest quarter created per frame, and the physics window is a few thousand
// typed-array row copies. Uploads happen on attach (textures) or on first
// draw (small node buffers), so they are spread the same way.

import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  RedFormat,
  RGBAFormat,
  Box3,
  Sphere,
  UnsignedByteType,
  Vector2,
  Vector3,
  ClampToEdgeWrapping,
  type MeshStandardMaterial,
  type WebGLRenderer,
} from 'three';
import {
  CANOPY_SIZE,
  DETAIL_SIZE,
  NODE_VERTEX_COUNT,
  nodeIndices,
  withCorridors,
  type BakeParams,
  type FarBake,
  type FarSpec,
  type TileBake,
} from '../terrain/bake.ts';
import { TREE_STRIDE } from '../terrain/forest.ts';
import { fromHalf } from '../terrain/halfFloat.ts';
import { Heightmap } from '../terrain/heightmap.ts';
import {
  NODES_PER_TILE,
  bakeNeighbourhood,
  needsRecentre,
  nodeFromIndex,
  nodeSpan,
  selectNodes,
  tilesAround,
  windowAround,
  type PhysicsWindow,
} from '../terrain/streamPlan.ts';
import type { TerrainService } from '../terrain/terrainService.ts';
import { FAR_SAMPLES, FAR_STRIDE, FAR_ZOOM, NEAR_SAMPLES, NEAR_ZOOM, type TerrainLayout } from '../terrain/terrainSpec.ts';
import { nearTilesForBlock, TileField } from '../terrain/tileField.ts';
import { TILE_SIZE, lonLatToGlobalPixel, globalPixelToLonLat, tilesForWindow, worldPixelSize } from '../terrain/tileMath.ts';
import { createTerrainMaterial, setTerrainShaderLow } from './terrainMaterial.ts';
import {
  canopyBand,
  createTileTrees,
  disposeTileTrees,
  geometries,
  onTreeCorridors,
  treeCorridors,
  updateTreeVisibility,
  type TileTrees,
} from './trees.ts';
import type { Corridor } from '../terrain/corridor.ts';

export interface StreamSettings {
  /** Half-size (m) of the square of zoom-13 tiles kept around the camera. */
  readonly tileRadiusM: number;
  /** A tile splits into quarter nodes inside this distance (m). */
  readonly l1M: number;
  /** A quarter splits into full-resolution nodes inside this distance (m). */
  readonly l0M: number;
  /** Tree meshes are created for tiles within this distance (m). */
  readonly treeRadiusM: number;
  /** Cheaper terrain shader. */
  readonly low: boolean;
}

const COVER_SIZE = 32;
const MAX_FETCHES = 6;
const MAX_BAKES = 2;
/** The physics window moves once the rider is this far (pixels) from its centre: about 1.3 km. */
const RECENTRE_PX = 100;
/** The backdrop moves once the camera is this far (m) from its centre. */
const FAR_RECENTRE_M = 11_000;
const RETRY_MS = 15_000;
const NODE_INDEX = nodeIndices();

interface Attached {
  readonly group: Group;
  readonly material: MeshStandardMaterial;
  readonly detail: DataTexture;
  readonly canopy: DataTexture;
  readonly origin: Vector2;
  readonly nodes: Array<Mesh | null>;
  shown: number[];
}

interface TileState {
  readonly tx: number;
  readonly ty: number;
  fetch: 'none' | 'loading' | 'done' | 'failed';
  retryAt: number;
  bake: TileBake | null;
  baking: boolean;
  attached: Attached | null;
  trees: TileTrees | null;
}

export interface StreamStats {
  tilesHeld: number;
  tilesDrawn: number;
  nodesDrawn: number;
  bakesDone: number;
  bakeMsAvg: number;
  /** Longest main-thread update() so far, and the last physics rebuild, in ms. */
  updateMsMax: number;
  /** Longest single tile attach (texture uploads) and forest-quarter creation, ms. */
  attachMsMax: number;
  treesMsMax: number;
  /** Main-thread update() times over the last 600 frames: median and 99th percentile, ms. */
  updateMsMedian: number;
  updateMsP99: number;
  physicsRebuildMs: number;
  physicsRebuilds: number;
  farRebuilds: number;
}

function tileKey(tx: number, ty: number): number {
  return ty * 16384 + tx;
}

export class TerrainStreamer {
  readonly group = new Group();
  /** The heightmap the physics should use (replaced as the rider moves; same triangles where they overlap). */
  physics: Heightmap;
  readonly stats: StreamStats = {
    tilesHeld: 0,
    tilesDrawn: 0,
    nodesDrawn: 0,
    bakesDone: 0,
    bakeMsAvg: 0,
    updateMsMax: 0,
    attachMsMax: 0,
    treesMsMax: 0,
    updateMsMedian: 0,
    updateMsP99: 0,
    physicsRebuildMs: 0,
    physicsRebuilds: 0,
    farRebuilds: 0,
  };

  private readonly service: TerrainService;
  private readonly renderer: WebGLRenderer;
  private readonly field: TileField;
  private readonly layout: TerrainLayout;
  private params: BakeParams;
  private readonly tiles = new Map<number, TileState>();
  private readonly farTiles = new Set<string>();
  private settings: StreamSettings;
  private window: PhysicsWindow;
  private fetching = 0;
  private baking = 0;
  private bakeMsTotal = 0;
  private far: {
    mesh: Mesh;
    spec: FarSpec;
    centreX: number;
    centreZ: number;
    /** Index buffers over the same vertices: every sample, or every other one (the 'low' level). */
    full: BufferAttribute;
    coarse: BufferAttribute;
  } | null = null;
  private farPending = false;
  private readonly cover: DataTexture;
  private readonly coverOrigin = new Vector2();
  private coverTx0 = 0;
  private coverTy0 = 0;
  private readonly rows = worldPixelSize(NEAR_ZOOM) / TILE_SIZE;
  private disposed = false;
  private readonly updateTimes: number[] = [];
  /** Each forest creation, ms (for the hitch report). */
  readonly treeTimes: number[] = [];
  private readonly farMaterial: MeshStandardMaterial;
  private readonly tileMetres: number;

  constructor(opts: {
    service: TerrainService;
    renderer: WebGLRenderer;
    layout: TerrainLayout;
    field: TileField;
    near: Heightmap;
    params: BakeParams;
    settings: StreamSettings;
  }) {
    this.service = opts.service;
    this.renderer = opts.renderer;
    this.layout = opts.layout;
    this.field = opts.field;
    this.params = { ...opts.params, corridors: treeCorridors() };
    this.settings = opts.settings;
    onTreeCorridors((c) => this.setCorridors(c));
    this.physics = opts.near;
    this.window = { gx0: opts.layout.near.x0, gy0: opts.layout.near.y0, size: opts.layout.near.count };
    this.tileMetres = TILE_SIZE * opts.params.spacing;
    this.group.name = 'terrain';
    const coverData = new Uint8Array(COVER_SIZE * COVER_SIZE);
    this.cover = new DataTexture(coverData, COVER_SIZE, COVER_SIZE, RedFormat, UnsignedByteType);
    this.cover.magFilter = NearestFilter;
    this.cover.minFilter = NearestFilter;
    this.cover.needsUpdate = true;
    this.setCoverCentre(Math.floor(opts.layout.centerPx / TILE_SIZE), Math.floor(opts.layout.centerPy / TILE_SIZE));
    this.farMaterial = createTerrainMaterial(
      { kind: 'far', low: opts.settings.low, treeLine: opts.params.treeLine, treeFade: canopyBand() },
      { far: { cover: this.cover, coverOrigin: this.coverOrigin, tileMetres: this.tileMetres, coverSize: COVER_SIZE } },
    );
    // Every zoom-13 tile the loader already fetched is in the field.
    for (const [tx, ty] of opts.field.tiles(NEAR_ZOOM)) this.state(tx, ty).fetch = 'done';
    for (const [x, y] of opts.field.tiles(FAR_ZOOM)) this.farTiles.add(`${x}/${y}`);
  }

  /** Pixel coordinates of a world point. */
  private toPx(x: number, z: number): [number, number] {
    return [x / this.params.spacing + this.params.originPx, z / this.params.spacing + this.params.originPy];
  }

  private state(tx: number, ty: number): TileState {
    const k = tileKey(tx, ty);
    let s = this.tiles.get(k);
    if (!s) {
      s = { tx, ty, fetch: 'none', retryAt: 0, bake: null, baking: false, attached: null, trees: null };
      this.tiles.set(k, s);
    }
    return s;
  }

  /**
   * Startup: bakes the tiles around the focus and the backdrop, reporting
   * progress, so the first frame already has the full look nearby.
   */
  async prime(x: number, z: number, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
    const [fx, fy] = this.toPx(x, z);
    const ftx = Math.floor(fx / TILE_SIZE);
    const fty = Math.floor(fy / TILE_SIZE);
    const core: Array<[number, number]> = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) core.push([ftx + dx, fty + dy]);
    const needed = new Map<number, [number, number]>();
    for (const [tx, ty] of core) for (const [nx, ny] of bakeNeighbourhood(tx, ty)) needed.set(tileKey(nx, ny), [nx, ny]);
    const toFetch = [...needed.values()].filter(([tx, ty]) => this.state(tx, ty).fetch !== 'done');
    const total = toFetch.length + core.length + 1;
    let done = 0;
    const tick = (): void => onProgress(++done, total);
    onProgress(0, total);
    await this.parallel(toFetch, MAX_FETCHES, async ([tx, ty]) => {
      await this.fetchTile(tx, ty);
      tick();
    });
    if (signal.aborted) return;
    const farJob = this.buildFar(this.layout.far.x0, this.layout.far.y0).then(tick);
    await this.parallel(core, MAX_BAKES, async ([tx, ty]) => {
      const s = this.state(tx, ty);
      if (s.fetch === 'done') await this.bakeTile(s);
      tick();
    });
    await farJob;
    if (signal.aborted) return;
    geometries();
    for (const [tx, ty] of core) {
      const s = this.state(tx, ty);
      if (s.bake) this.attach(s);
    }
    this.update(x, z, true);
  }

  private async parallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
    const queue = [...items];
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await fn(next);
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
  }

  private async fetchTile(tx: number, ty: number): Promise<void> {
    const s = this.state(tx, ty);
    if (s.fetch === 'done' || s.fetch === 'loading') return;
    s.fetch = 'loading';
    this.fetching++;
    try {
      const heights = await this.service.fetchTile(NEAR_ZOOM, tx, ty);
      if (this.disposed) return;
      this.field.setTile(NEAR_ZOOM, tx, ty, heights);
      s.fetch = 'done';
    } catch {
      s.fetch = 'failed';
      s.retryAt = performance.now() + RETRY_MS;
    } finally {
      this.fetching--;
    }
  }

  private async bakeTile(s: TileState): Promise<void> {
    if (s.bake || s.baking) return;
    s.baking = true;
    this.baking++;
    try {
      const used = this.params;
      const { bake, ms } = await this.service.bake(s.tx, s.ty, used);
      if (this.disposed) return;
      // A course laid while this tile was baking: clear it here.
      s.bake = used.corridors === this.params.corridors ? bake : withCorridors(bake, this.params);
      this.stats.bakesDone++;
      this.bakeMsTotal += ms;
      this.stats.bakeMsAvg = this.bakeMsTotal / this.stats.bakesDone;
    } catch {
      s.retryAt = performance.now() + RETRY_MS;
    } finally {
      s.baking = false;
      this.baking--;
    }
  }

  private async buildFar(x0: number, y0: number): Promise<void> {
    if (this.farPending) return;
    this.farPending = true;
    try {
      const spec: FarSpec = { x0, y0, count: FAR_SAMPLES, stride: FAR_STRIDE };
      const needed = tilesForWindow(x0, y0, FAR_SAMPLES, FAR_STRIDE, FAR_ZOOM).filter((t) => !this.farTiles.has(`${t.x}/${t.y}`));
      await this.parallel(needed, MAX_FETCHES, async (t) => {
        try {
          await this.service.fetchTile(FAR_ZOOM, t.x, t.y);
          this.farTiles.add(`${t.x}/${t.y}`);
        } catch {
          // A missing backdrop tile reads as its neighbour's heights; the backdrop is still drawn.
        }
      });
      const { far } = await this.service.far(spec, this.params);
      if (this.disposed) return;
      this.setFar(far, spec);
    } finally {
      this.farPending = false;
    }
  }

  private setFar(far: FarBake, spec: FarSpec): void {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(far.positions, 3));
    g.setAttribute('normal', new BufferAttribute(far.normals, 3, true));
    g.setAttribute('stzLight', new BufferAttribute(far.light, 4, true));
    const full = new BufferAttribute(far.indices, 1);
    const coarse = new BufferAttribute(gridIndices(far.count, 2), 1);
    g.setIndex(this.settings.low ? coarse : full);
    g.computeBoundingSphere();
    const mesh = new Mesh(g, this.farMaterial);
    mesh.name = 'terrain-far';
    mesh.receiveShadow = false;
    // Centre of the backdrop in world metres.
    const half = ((spec.count - 1) / 2) * spec.stride;
    const centreGx = (spec.x0 + half + 0.5) * 8;
    const centreGy = (spec.y0 + half + 0.5) * 8;
    const centreX = (centreGx - this.params.originPx - 0.5) * this.params.spacing;
    const centreZ = (centreGy - this.params.originPy - 0.5) * this.params.spacing;
    if (this.far) {
      this.group.remove(this.far.mesh);
      this.far.mesh.geometry.dispose();
    }
    this.far = { mesh, spec, centreX, centreZ, full, coarse };
    this.group.add(mesh);
    // The coverage mask follows the backdrop.
    this.setCoverCentre(Math.floor(centreGx / TILE_SIZE), Math.floor(centreGy / TILE_SIZE));
  }

  private setCoverCentre(ctx: number, cty: number): void {
    this.coverTx0 = ctx - COVER_SIZE / 2;
    this.coverTy0 = cty - COVER_SIZE / 2;
    this.coverOrigin.set(
      (this.coverTx0 * TILE_SIZE - this.params.originPx) * this.params.spacing,
      (this.coverTy0 * TILE_SIZE - this.params.originPy) * this.params.spacing,
    );
    this.refreshCover();
  }

  private refreshCover(): void {
    const data = this.cover.image.data as Uint8Array;
    data.fill(0);
    for (const s of this.tiles.values()) {
      if (!s.attached) continue;
      const i = s.tx - this.coverTx0;
      const j = s.ty - this.coverTy0;
      if (i >= 0 && j >= 0 && i < COVER_SIZE && j < COVER_SIZE) data[j * COVER_SIZE + i] = 255;
    }
    this.cover.needsUpdate = true;
  }

  /** Creates the tile's textures and material; nodes are built when first shown. */
  private attach(s: TileState): void {
    const bake = s.bake;
    if (!bake || s.attached) return;
    const detail = new DataTexture(bake.detail, DETAIL_SIZE, DETAIL_SIZE, RGBAFormat, HalfFloatType);
    detail.magFilter = LinearFilter;
    detail.minFilter = LinearFilter;
    detail.wrapS = ClampToEdgeWrapping;
    detail.wrapT = ClampToEdgeWrapping;
    detail.needsUpdate = true;
    const canopy = new DataTexture(bake.canopy, CANOPY_SIZE, CANOPY_SIZE, RedFormat, UnsignedByteType);
    canopy.magFilter = LinearFilter;
    canopy.minFilter = LinearFilter;
    canopy.needsUpdate = true;
    this.renderer.initTexture(detail);
    this.renderer.initTexture(canopy);
    const origin = new Vector2(
      (s.tx * TILE_SIZE - this.params.originPx) * this.params.spacing,
      (s.ty * TILE_SIZE - this.params.originPy) * this.params.spacing,
    );
    const material = createTerrainMaterial(
      { kind: 'tile', low: this.settings.low, treeLine: this.params.treeLine, treeFade: canopyBand() },
      { tile: { detail, canopy, origin, spacing: this.params.spacing } },
    );
    const group = new Group();
    group.name = `tile-${s.tx}-${s.ty}`;
    this.group.add(group);
    s.attached = { group, material, detail, canopy, origin, nodes: new Array<Mesh | null>(NODES_PER_TILE).fill(null), shown: [] };
    this.refreshCover();
  }

  private nodeMesh(s: TileState, a: Attached, k: number): Mesh {
    const have = a.nodes[k];
    if (have) return have;
    const bake = s.bake;
    if (!bake) throw new Error(`Tile ${s.tx},${s.ty} has no bake`);
    const g = new BufferGeometry();
    const off = k * NODE_VERTEX_COUNT * 3;
    g.setAttribute('position', new BufferAttribute(bake.positions.subarray(off, off + NODE_VERTEX_COUNT * 3), 3));
    g.setAttribute('normal', new BufferAttribute(bake.normals.subarray(off, off + NODE_VERTEX_COUNT * 3), 3, true));
    g.setIndex(sharedIndex());
    const node = nodeFromIndex(k);
    const span = nodeSpan(node.level) * this.params.spacing;
    const x0 = a.origin.x + node.ix * span;
    const z0 = a.origin.y + node.iy * span;
    g.boundingBox = new Box3(new Vector3(x0, bake.bounds[k * 2] ?? 0, z0), new Vector3(x0 + span, bake.bounds[k * 2 + 1] ?? 0, z0 + span));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new Sphere());
    const mesh = new Mesh(g, a.material);
    mesh.name = `terrain-node-l${node.level}`;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    a.nodes[k] = mesh;
    return mesh;
  }

  private detach(s: TileState): void {
    const a = s.attached;
    if (a) {
      this.group.remove(a.group);
      for (const m of a.nodes) m?.geometry.dispose();
      a.material.dispose();
      a.detail.dispose();
      a.canopy.dispose();
      s.attached = null;
    }
    if (s.trees) {
      this.group.remove(s.trees.group);
      disposeTileTrees(s.trees);
      s.trees = null;
    }
  }

  /** Per frame: request, attach, choose levels, move the physics window and the backdrop. */
  update(camX: number, camZ: number, unbounded = false): void {
    if (this.disposed) return;
    const t0 = performance.now();
    const [fx, fy] = this.toPx(camX, camZ);
    const sp = this.params.spacing;
    const radius = this.settings.tileRadiusM / sp;
    const wanted = tilesAround(fx, fy, radius, this.rows);
    const wantedKeys = new Set(wanted.map((t) => tileKey(t.tx, t.ty)));
    const now = performance.now();

    // Fetch the wanted tiles and a ring around them (bakes read across edges), nearest first.
    for (const t of wanted) {
      for (const [nx, ny] of bakeNeighbourhood(t.tx, t.ty)) {
        if (this.fetching >= MAX_FETCHES) break;
        const s = this.state(nx, ny);
        if (s.fetch === 'none' || (s.fetch === 'failed' && now > s.retryAt)) void this.fetchTile(nx, ny);
      }
    }
    // Bake wanted tiles whose neighbourhood is in (or has failed: those read the backdrop's heights).
    for (const t of wanted) {
      if (this.baking >= MAX_BAKES) break;
      const s = this.state(t.tx, t.ty);
      if (s.bake || s.baking || s.fetch !== 'done' || now < s.retryAt) continue;
      const ready = bakeNeighbourhood(t.tx, t.ty).every(([nx, ny]) => {
        const f = this.state(nx, ny).fetch;
        return f === 'done' || f === 'failed';
      });
      if (ready) void this.bakeTile(s);
    }
    // Attach at most one baked tile per frame (texture uploads), nearest first.
    let attachBudget = unbounded ? Infinity : 1;
    for (const t of wanted) {
      if (attachBudget <= 0) break;
      const s = this.state(t.tx, t.ty);
      if (s.bake && !s.attached) {
        const a0 = performance.now();
        this.attach(s);
        if (!unbounded) this.stats.attachMsMax = Math.max(this.stats.attachMsMax, performance.now() - a0);
        attachBudget--;
      }
    }

    // Choose node levels for drawn tiles; create forests near the camera.
    const ranges = { l1: this.settings.l1M / sp, l0: this.settings.l0M / sp };
    let tilesDrawn = 0;
    let nodesDrawn = 0;
    let treeBudget = unbounded ? Infinity : 1;
    for (const s of this.tiles.values()) {
      const a = s.attached;
      if (!a) continue;
      if (!wantedKeys.has(tileKey(s.tx, s.ty))) continue;
      tilesDrawn++;
      const sel = selectNodes(s.tx, s.ty, fx, fy, ranges);
      if (sel.join() !== a.shown.join()) {
        a.group.clear();
        for (const k of sel) a.group.add(this.nodeMesh(s, a, k));
        a.shown = sel;
      }
      nodesDrawn += sel.length;
      const box = Math.max(0, Math.max(s.tx * TILE_SIZE - fx, fx - (s.tx + 1) * TILE_SIZE, s.ty * TILE_SIZE - fy, fy - (s.ty + 1) * TILE_SIZE));
      const inTreeRange = box * sp < this.settings.treeRadiusM;
      if (inTreeRange && !s.trees && s.bake && treeBudget > 0) {
        const t0 = performance.now();
        const yRange: [number, number] = [s.bake.bounds[0] ?? 0, s.bake.bounds[1] ?? 0];
        s.trees = createTileTrees(s.bake.treeDraw, { detail: a.detail, origin: a.origin, spacing: sp }, this.tileMetres, yRange);
        this.group.add(s.trees.group);
        if (!unbounded) {
          const tm = performance.now() - t0;
          this.stats.treesMsMax = Math.max(this.stats.treesMsMax, tm);
          this.treeTimes.push(Math.round(tm * 10) / 10);
        }
        treeBudget--;
      }
      if (s.trees) updateTreeVisibility(s.trees, camX, camZ);
    }

    // Drop tiles well outside the wanted square.
    const dropPx = radius + TILE_SIZE * 1.5;
    let dropped = false;
    for (const [k, s] of this.tiles) {
      const cx = (s.tx + 0.5) * TILE_SIZE;
      const cy = (s.ty + 0.5) * TILE_SIZE;
      if (Math.max(Math.abs(cx - fx), Math.abs(cy - fy)) - TILE_SIZE / 2 <= dropPx) continue;
      if (s.baking || s.fetch === 'loading') continue;
      if (s.attached) dropped = true;
      this.detach(s);
      if (s.fetch === 'done') {
        this.field.deleteTile(NEAR_ZOOM, s.tx, s.ty);
        this.service.evict(NEAR_ZOOM, s.tx, s.ty);
      }
      this.tiles.delete(k);
    }
    if (dropped) this.refreshCover();

    // Physics window: move it under the rider once every tile it needs is in.
    if (needsRecentre(this.window, fx, fy, RECENTRE_PX)) {
      const next = windowAround(fx, fy, NEAR_SAMPLES);
      const need = nearTilesForBlock(next.gx0, next.gy0, next.size, next.size);
      if (need.every(([tx, ty]) => this.field.hasTile(NEAR_ZOOM, tx, ty))) {
        const p0 = performance.now();
        const heights = new Float32Array(next.size * next.size);
        this.field.stitch(next.gx0, next.gy0, next.size, next.size, heights, false);
        this.physics = new Heightmap(
          next.size,
          sp,
          heights,
          (next.gx0 - this.params.originPx) * sp,
          (next.gy0 - this.params.originPy) * sp,
        );
        this.window = next;
        this.stats.physicsRebuildMs = performance.now() - p0;
        this.stats.physicsRebuilds++;
      }
    }

    // Backdrop: rebuild around the camera when it has drifted far from its centre.
    if (this.far && !this.farPending && Math.hypot(camX - this.far.centreX, camZ - this.far.centreZ) > FAR_RECENTRE_M) {
      const ll = globalPixelToLonLat(fx, fy, NEAR_ZOOM);
      const fp = lonLatToGlobalPixel(ll.lon, ll.lat, FAR_ZOOM);
      const half = ((FAR_SAMPLES - 1) / 2) * FAR_STRIDE;
      this.stats.farRebuilds++;
      void this.buildFar(Math.floor(fp.px) - half, Math.floor(fp.py) - half);
    }

    this.stats.tilesHeld = this.tiles.size;
    this.stats.tilesDrawn = tilesDrawn;
    this.stats.nodesDrawn = nodesDrawn;
    const ms = performance.now() - t0;
    if (!unbounded) {
      if (ms > this.stats.updateMsMax) this.stats.updateMsMax = ms;
      this.updateTimes.push(ms);
      if (this.updateTimes.length > 600) this.updateTimes.shift();
      if (this.updateTimes.length % 30 === 0) {
        const sorted = [...this.updateTimes].sort((a, b) => a - b);
        this.stats.updateMsMedian = sorted[Math.floor(sorted.length / 2)] ?? 0;
        this.stats.updateMsP99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
      }
    }
  }

  /** Removes the trees of new corridors from tiles already baked; later bakes leave them out. */
  setCorridors(corridors: readonly Corridor[]): void {
    this.params = { ...this.params, corridors };
    for (const s of this.tiles.values()) {
      if (!s.bake) continue;
      const next = withCorridors(s.bake, this.params);
      if (next === s.bake) continue;
      s.bake = next;
      if (s.trees) {
        this.group.remove(s.trees.group);
        disposeTileTrees(s.trees);
        // Recreated from the cleared bake on a following frame.
        s.trees = null;
      }
    }
  }

  /** Baked sun visibility (0 in a mountain's shadow, 1 in sun) at a world point; 1 where nothing is baked. */
  sunAt(x: number, z: number): number {
    const [gx, gy] = this.toPx(x, z);
    const tx = Math.floor(gx / TILE_SIZE);
    const ty = Math.floor(gy / TILE_SIZE);
    const bake = this.tiles.get(tileKey(tx, ty))?.bake;
    if (!bake) return 1;
    const i = Math.min(DETAIL_SIZE - 1, Math.max(0, Math.round(gx - tx * TILE_SIZE)));
    const j = Math.min(DETAIL_SIZE - 1, Math.max(0, Math.round(gy - ty * TILE_SIZE)));
    return fromHalf(bake.detail[(j * DETAIL_SIZE + i) * 4 + 3] ?? 0x3c00);
  }

  /** True when (x, z) is within `radius` of a streamed tree trunk. */
  readonly treeHits = (x: number, z: number, radius: number): boolean => {
    const [gx, gy] = this.toPx(x, z);
    const pi = Math.floor(gx);
    const pj = Math.floor(gy);
    const r2 = radius * radius;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const cx = pi + di;
        const cy = pj + dj;
        const tx = Math.floor(cx / TILE_SIZE);
        const ty = Math.floor(cy / TILE_SIZE);
        const bake = this.tiles.get(tileKey(tx, ty))?.bake;
        if (!bake) continue;
        const cell = (cy - ty * TILE_SIZE) * TILE_SIZE + (cx - tx * TILE_SIZE);
        const end = bake.treeCells[cell + 1] ?? 0;
        for (let k = bake.treeCells[cell] ?? 0; k < end; k++) {
          const ddx = (bake.trees[k * TREE_STRIDE] ?? 0) - x;
          const ddz = (bake.trees[k * TREE_STRIDE + 2] ?? 0) - z;
          if (ddx * ddx + ddz * ddz < r2) return true;
        }
      }
    }
    return false;
  };

  /** The tree nearest (x, z) among streamed tiles: [x, ground y, z, height], or null. */
  nearestTree(x: number, z: number): [number, number, number, number] | null {
    let best: [number, number, number, number] | null = null;
    let bestD = Infinity;
    for (const s of this.tiles.values()) {
      const b = s.bake;
      if (!b) continue;
      for (let k = 0; k < b.treeCount; k++) {
        const o = k * TREE_STRIDE;
        const d = ((b.trees[o] ?? 0) - x) ** 2 + ((b.trees[o + 2] ?? 0) - z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = [b.trees[o] ?? 0, b.trees[o + 1] ?? 0, b.trees[o + 2] ?? 0, b.trees[o + 3] ?? 0];
        }
      }
    }
    return best;
  }

  /** New level-of-detail distances and shader cost; rebuilds materials when the shader changes. */
  setSettings(settings: StreamSettings): void {
    const shaderChanged = settings.low !== this.settings.low;
    this.settings = settings;
    if (this.far) this.far.mesh.geometry.setIndex(settings.low ? this.far.coarse : this.far.full);
    if (!shaderChanged) return;
    for (const s of this.tiles.values()) {
      if (!s.attached) continue;
      // Re-attach with the new material; the bake stays.
      this.detach(s);
    }
    setTerrainShaderLow(this.farMaterial, 'far', settings.low);
    this.refreshCover();
  }

  dispose(): void {
    this.disposed = true;
    onTreeCorridors(null);
    for (const s of this.tiles.values()) this.detach(s);
    this.tiles.clear();
    if (this.far) this.far.mesh.geometry.dispose();
    this.farMaterial.dispose();
    this.cover.dispose();
    this.group.clear();
  }
}

/** Triangles over an n x n vertex grid using every `step`-th vertex (same diagonal as the full grid). */
export function gridIndices(n: number, step: number): Uint16Array | Uint32Array {
  const m = Math.floor((n - 1) / step);
  const out = n * n > 65535 ? new Uint32Array(m * m * 6) : new Uint16Array(m * m * 6);
  let q = 0;
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) {
      const a = j * step * n + i * step;
      const b = a + step;
      const c = a + step * n;
      const d = c + step;
      out[q++] = a;
      out[q++] = c;
      out[q++] = b;
      out[q++] = b;
      out[q++] = c;
      out[q++] = d;
    }
  }
  return out;
}

let shared: BufferAttribute | null = null;
function sharedIndex(): BufferAttribute {
  shared ??= new BufferAttribute(NODE_INDEX, 1);
  return shared;
}


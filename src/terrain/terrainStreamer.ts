// Streams the world around the camera: fetches zoom-13 tiles ahead, has the
// worker bake them, draws each tile as quadtree nodes at the level its
// distance needs (geomorphed, see lodMorph.ts), sinks the zoom-10 backdrop
// under whatever is drawn, grows and drops forests, and moves the physics
// heightmap with the rider before the rider gets near its edge.
//
// Main-thread work per frame is kept under FRAME_BUDGET_MS (PERFORMANCE_BUDGET:
// 1.5 ms for terrain streaming):
//  - nothing heavy is created during a ride: node meshes and their GPU buffers
//    come from a pool, and a node is filled by pointing its attributes at the
//    bake's arrays (no copy; one bufferSubData each at the next draw), and
//    each tile's material and textures come from a pool of tile slots created
//    and drawn once while the spot loads, so a new tile never compiles or
//    prepares a material;
//  - the physics heightmap is stitched in the worker and handed over by
//    transfer; the main thread only swaps a reference;
//  - attaching tiles (one a frame), changing a tile's level of detail,
//    building forests and refreshing the backdrop wait their turn under the
//    budget, nearest the rider's path first (the path is the rider's velocity
//    a few seconds ahead), except for the tile under the camera, which is
//    attached and refined at once so the ground never shows a hole; a tile
//    whose new levels wait keeps drawing its old ones, which the skirts and
//    the geomorph keep closed (lodMorph.ts);
//  - the per-frame bookkeeping allocates nothing.

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  RedFormat,
  RGBAFormat,
  Sphere,
  UnsignedByteType,
  Vector2,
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
} from './bake.ts';
import { TREE_STRIDE } from '../environment/forest.ts';
import { fromHalf } from './halfFloat.ts';
import { Heightmap } from './heightmap.ts';
import { MORPH_STRIDE, morphRanges } from './lodMorph.ts';
import { morphUniforms } from './morphUniforms.ts';
import {
  NODES_PER_TILE,
  bakeNeighbourhood,
  needsRecentre,
  nodeFromIndex,
  nodeSpan,
  pathDistToTile,
  selectMask,
  windowAround,
  type LodRanges,
  type PhysicsWindow,
} from './streamPlan.ts';
import type { TerrainService } from './terrainService.ts';
import { TerrainProbe, type ProbeFrame, type ProbeReport } from './terrainProbe.ts';
import { FAR_SAMPLES, FAR_STRIDE, FAR_ZOOM, NEAR_SAMPLES, NEAR_ZOOM, type TerrainLayout } from '../geospatial/terrainSpec.ts';
import { nearTilesForBlock, type TileField } from './tileField.ts';
import { TILE_SIZE, lonLatToGlobalPixel, globalPixelToLonLat, tilesForWindow, worldPixelSize } from '../geospatial/tileMath.ts';
import { createTerrainMaterial, setTerrainShaderLow } from '../rendering/terrainMaterial.ts';
import {
  canopyBand,
  createTileTrees,
  disposeTileTrees,
  geometries,
  onTreeCorridors,
  treeCorridors,
  updateTreeVisibility,
  type TileTrees,
} from '../environment/trees.ts';
import type { Corridor } from '../environment/corridor.ts';
import { TERRAIN_FEATURES, clearOfCorridors, nearAnyFeature, overlapsAny, placeStarterFeatures, unpackFeatures, type SnowFeature } from '../environment/snowFeatures.ts';
import { FeatureMeshes, setFeatureRange } from '../environment/snowFeatureMesh.ts';
import { NearRocks, createTileRocks, disposeTileRocks, rockGeometries, rockRanges, setRockRanges, updateRockVisibility, type RockSource, type TileRocks } from '../environment/rocks.ts';
import { addSnowDetail, loadSnowDetail } from './snowDetail.ts';
import { addTerrainStyle } from './terrainStyle.ts';
import { createSkyGlow } from '../environment/skyGlow.ts';
import { sceneUniforms } from '../rendering/sceneUniforms.ts';
import { startAt } from '../geospatial/startSearch.ts';
import { buildCourse } from '../gameplay/course.ts';
import { MOUNTAINS } from '../geospatial/mountains.ts';
import { loadMountainPackage } from '../geospatial/mountainPackageLoader.ts';
import { packageLayout, type MountainPackage } from '../geospatial/mountainPackage.ts';
import { lonLatToWorld, worldToLonLat } from '../geospatial/terrainSpec.ts';
import { layoutResort, packageLines } from '../environment/resortPlacement.ts';
import { ResortProps } from '../environment/resortProps.ts';
import { corridorCells, keepTree } from '../environment/corridor.ts';
import { applyShape, type ShapeFrame } from './shape.ts';
import { BENCH, isBenchLayout } from './benchCourse.ts';
import { clearWidth, layTrailNetwork, type TrailNetwork } from '../environment/trailNetwork.ts';
import { trailPlansFor, type TrailSource } from '../environment/trailPlans.ts';
import { loadPisteFile, runsInLayout, type PisteRun } from './pisteData.ts';
import { TrailProps } from '../environment/trailProps.ts';
import { setGroomedTrails } from '../environment/groomed.ts';
import { clearTreesAlong } from '../environment/trees.ts';
import { featureDelta } from '../environment/snowFeatures.ts';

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

/** Main-thread terrain work per frame (PERFORMANCE_BUDGET: terrain streaming <= 1.5 ms). */
export const FRAME_BUDGET_MS = 1.5;
const COVER_SIZE = 32;
const MAX_FETCHES = 6;
const MAX_BAKES = 2;
/** The physics window moves once the rider is this far (pixels) from its centre (about 1 km)... */
const PREPARE_PX = 70;
/** Work is ordered along the rider's path this many seconds ahead... */
const LOOKAHEAD_S = 4;
/** ...capped at this many pixels (about two tiles). */
const LOOKAHEAD_MAX_PX = 2 * TILE_SIZE;
/** A tile gives its slot (material, textures, forest) back once this far (pixels) outside the wanted square. */
const RELEASE_PX = TILE_SIZE / 2;
/** A tile's data is dropped once this far (pixels) outside the wanted square. */
const DROP_PX = TILE_SIZE * 1.5;
/** The backdrop moves once the camera is this far (m) from its centre. */
const FAR_RECENTRE_M = 11_000;
const RETRY_MS = 15_000;
const WINDOW_RETRY_MS = 500;
/** Node meshes kept for reuse at most (each is about 140 kB of CPU and GPU memory). */
const NODE_POOL_MAX = 512;
/** Spare node meshes created while the spot loads, at least. */
const NODE_POOL_SPARE = 64;
/** inBounds margin the hole counter uses (the sim's edge margin). */
const PHYSICS_EDGE_M = 60;
const NODE_INDEX = nodeIndices();

/** A drawn tile's material, textures and node group: pooled, rebound from tile to tile. */
interface TileSlot {
  readonly group: Group;
  readonly material: MeshStandardMaterial;
  readonly detail: DataTexture;
  readonly canopy: DataTexture;
  readonly origin: Vector2;
}

interface TileState {
  readonly tx: number;
  readonly ty: number;
  fetch: 'none' | 'loading' | 'done' | 'failed';
  retryAt: number;
  bake: TileBake | null;
  baking: boolean;
  slot: TileSlot | null;
  /** Filled node meshes by node index (only the ones drawn now; the rest are back in the pool). */
  readonly nodes: Array<Mesh | null>;
  /** Selection mask now drawn (see selectMask). */
  shown: number;
  trees: TileTrees | null;
  rocks: TileRocks | null;
  /** The snow features this tile puts in the physics ground (its own, plus the starter line's inside it), or null before its bake. */
  features: readonly SnowFeature[] | null;
  /** Per-frame scratch: Chebyshev distance (px) from the focus and from the rider's path ahead; inside the wanted square. */
  dist: number;
  pathDist: number;
  wanted: boolean;
}

export interface StreamStats {
  tilesHeld: number;
  tilesDrawn: number;
  nodesDrawn: number;
  bakesDone: number;
  bakeMsAvg: number;
  /** Longest main-thread update() so far, ms. */
  updateMsMax: number;
  /** Longest single tile attach (texture uploads) and forest creation, ms. */
  attachMsMax: number;
  treesMsMax: number;
  /** Main-thread update() times over the last 600 frames: median and 99th percentile, ms. */
  updateMsMedian: number;
  updateMsP99: number;
  /** Time from asking the worker for the next physics window to having it (off the main thread), ms. */
  physicsRebuildMs: number;
  physicsRebuilds: number;
  farRebuilds: number;
  /** Frames after loading where the tile under the camera was not drawn (the backdrop showed through), and where the camera was outside the physics heightmap's ridable area. */
  holeFrames: number;
  physicsMissFrames: number;
  /** Why the tile under the camera was not drawn, by frame: its heights not fetched yet, fetched but its bake not back yet, or baked but no slot. */
  readonly holeCauses: { fetching: number; baking: number; waiting: number };
  /** performance.now() of the last hole frames (up to 32), for lining them up with the frame log. */
  readonly holeTimes: number[];
  /** Pooled node meshes and tile slots: created so far, and free now. */
  nodePoolCreated: number;
  nodePoolFree: number;
  slotsCreated: number;
  slotsFree: number;
  /** Off-piste snow features in the physics ground, feature mesh cells drawn and built, rock tiles drawn. */
  features: number;
  featureCells: number;
  featureMeshesBuilt: number;
  /** The resort's props (from its OpenStreetMap package): counts, and the last build's time (ms). */
  resort: { towers: number; stations: number; carriers: number; poles: number; nets: number; cableSegments: number; buildMs: number } | null;
  rockTiles: number;
  /** The free-ride starter line (kind, centre, downhill direction, lip or crest height). */
  starter: Array<{ kind: string; x: number; z: number; dirX: number; dirZ: number; height: number; len: number; halfWidth: number }>;
  /** The groomed trails and park laid for this ride (trailNetwork.ts), and the time it took (ms). */
  trails: Array<{ name: string; cls: string; groomed: boolean; glade: boolean; park: boolean; jumps: boolean; osm: number; halfWidth: number; leadInM: number; lengthM: number; dropM: number; medianDeg: number; p90Deg: number; points: Array<[number, number]> }>;
  /** Where the trails came from: the mountain's mapped runs (public/trails/<id>.json), the generated lines, or the bench's line. */
  trailSource: TrailSource | 'none';
  /** Time the ride waited for the mapped runs file after the near ground was in (ms). */
  runsWaitMs: number;
  /**
   * The trailhead signs: each named run's name, class and where its sign stands (world x, z; it faces up the run,
   * yaw as the props' convention). For the UI: show a run's name as the rider passes its sign, or on a map.
   */
  runSigns: Array<{ name: string; cls: string; x: number; z: number; yaw: number }>;
  park: {
    jumps: Array<{ size: string; x: number; z: number; dirX: number; dirZ: number; len: number; heightM: number; lipU: number; flights: Array<{ speed: number; airtime: number; diffDeg: number; ok: boolean }> }>;
    boxes: Array<{ x: number; z: number; dirX: number; dirZ: number; len: number }>;
    missing: string[];
  } | null;
  networkMs: number;
  /** Main-thread terrain time per frame, by kind of work (see terrainProbe.ts). */
  readonly frameProbe: ProbeReport;
  /** Every frame's terrain time, only on measurement runs (URL has ?terrainProbe); empty otherwise. */
  readonly frameLog: readonly ProbeFrame[];
}

function tileKey(tx: number, ty: number): number {
  return ty * 16384 + tx;
}

function makeStats(probe: TerrainProbe): StreamStats {
  return {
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
    holeFrames: 0,
    physicsMissFrames: 0,
    holeCauses: { fetching: 0, baking: 0, waiting: 0 },
    holeTimes: [],
    nodePoolCreated: 0,
    nodePoolFree: 0,
    slotsCreated: 0,
    slotsFree: 0,
    features: 0,
    featureCells: 0,
    featureMeshesBuilt: 0,
    resort: null,
    rockTiles: 0,
    starter: [],
    trails: [],
    trailSource: 'none',
    runsWaitMs: 0,
    runSigns: [],
    park: null,
    networkMs: 0,
    // Getters on the literal, so spreading the stats (the debug hook) reads fresh values.
    get frameProbe(): ProbeReport {
      return probe.report();
    },
    get frameLog(): readonly ProbeFrame[] {
      return probe.log();
    },
  };
}

type Span = 'request' | 'attach' | 'nodes' | 'trees' | 'drop' | 'physics' | 'far';

/** Rock and snow-feature draw distances (m) for a level of detail; features stay inside the band where the drawn ground is the physics ground. */
function sceneryRanges(settings: StreamSettings): { rockNear: number; rockFar: number; features: number } {
  if (settings.low) return { rockNear: 0, rockFar: 500, features: Math.min(200, settings.l0M * 0.6) };
  if (settings.l0M >= 1100) return { rockNear: 240, rockFar: 1800, features: 450 };
  return { rockNear: 160, rockFar: 1200, features: Math.min(400, settings.l0M * 0.6) };
}

export class TerrainStreamer {
  readonly group = new Group();
  /** The heightmap the physics should use (replaced as the rider moves; same triangles where they overlap). */
  physics: Heightmap;
  /** Main-thread terrain work per frame. */
  readonly probe = new TerrainProbe();
  readonly stats: StreamStats = makeStats(this.probe);
  /** Each forest creation, ms (for the hitch report; the last 200). */
  readonly treeTimes: number[] = [];

  private readonly service: TerrainService;
  private readonly renderer: WebGLRenderer;
  private readonly field: TileField;
  private readonly layout: TerrainLayout;
  private params: BakeParams;
  private readonly tiles = new Map<number, TileState>();
  /** Every tile state, also the per-frame work list (sorted in place each frame). */
  private readonly order: TileState[] = [];
  private readonly farTiles = new Set<string>();
  private settings: StreamSettings;
  private ranges: LodRanges;
  private window: PhysicsWindow;
  private windowJob: PhysicsWindow | null = null;
  private windowReady: { readonly win: PhysicsWindow; readonly heights: Float32Array } | null = null;
  private windowRetryAt = 0;
  private fetching = 0;
  private baking = 0;
  private bakeMsTotal = 0;
  private far: {
    readonly mesh: Mesh;
    spec: FarSpec;
    centreX: number;
    centreZ: number;
    /** Index buffers over the same vertices: every sample, or every other one (the 'low' level). */
    readonly full: BufferAttribute;
    readonly coarse: BufferAttribute;
  } | null = null;
  private farPending = false;
  private farReady: { readonly far: FarBake; readonly spec: FarSpec } | null = null;
  private readonly cover: DataTexture;
  private readonly coverOrigin = new Vector2();
  private coverTx0 = 0;
  private coverTy0 = 0;
  private coverDirty = false;
  private readonly rows = worldPixelSize(NEAR_ZOOM) / TILE_SIZE;
  private disposed = false;
  /** The update() under way: when it started, and whether it runs without a budget. */
  private frameStart = 0;
  private frameUnbounded = false;
  /** Running averages of what one attach, one level change and one forest cost here (ms): work starts only if it fits. */
  private readonly cost = { attach: 0.3, nodes: 0.1, trees: 0.5, rocks: 0.3, features: 0.8 };
  /** Snow feature meshes near the camera. */
  private readonly featureMeshes = new FeatureMeshes();
  /** The free-ride starter line (kickers, rollers, a lip) down the fall line from the start, before corridors. */
  private starter: SnowFeature[] = [];
  /** The trails, their terrain shape and the park (laid in prime, before the first bake). */
  private network: TrailNetwork | null = null;
  private trailProps: TrailProps | null = null;
  /** Every rock within the near range, from all tiles, in one mesh. */
  private readonly nearRocks = new NearRocks();
  /** The stylised sky glow (src/environment/skyGlow.ts), off on the low level. */
  private readonly skyGlow = createSkyGlow();
  /** The baked tiles' rocks, as the near set reads them (iterated only when it gathers). */
  private readonly rockSources: Iterable<RockSource> = { [Symbol.iterator]: () => this.rockSourceList() };
  /** Baked sun visibility for a near rock (bound once; the gather calls it per rock). */
  private readonly rockSun = (x: number, z: number): number => this.sunAt(x, z);
  /** Whether a snow feature mesh cell fits in this frame (bound once). */
  private readonly featureRoom = (): boolean => this.hasRoom(this.cost.features);
  /** Near rocks stay off the free-ride starter line, so the rider never rides through one. */
  private readonly rockKeep = (x: number, z: number): boolean => !nearAnyFeature(this.starter, x, z, STARTER_ROCK_CLEAR_M);
  /** The curated mountain's OpenStreetMap package once loaded, its country, and its drawn props. */
  private resortPackage: MountainPackage | null = null;
  private resortCountry = '';
  /** The mapped runs of this mountain (public/trails/<id>.json) in this layout's metres; null when it has none or they did not load. */
  private readonly runFile: Promise<PisteRun[] | null>;
  private resort: ResortProps | null = null;
  /** The props need (re)building: the package arrived, or the corridors, starter line or quality changed. */
  private resortDirty = false;
  /** A tile baked since the props last read their sun visibility. */
  private resortSunDirty = false;
  /** The heightmap loaded with the spot (the game's start is found on it). */
  private readonly loadedNear: Heightmap;
  /** prime() has finished: from here on a frame without ground under the camera is a hole the player sees. */
  private primed = false;
  private readonly updateTimes = new Float64Array(600);
  private readonly updateSorted = new Float64Array(600);
  private updateCount = 0;
  private readonly farMaterial: MeshStandardMaterial;
  private readonly tileMetres: number;
  private readonly freeNodes: Mesh[] = [];
  private readonly freeSlots: TileSlot[] = [];
  private readonly allSlots: TileSlot[] = [];
  /** Meshes that draw each new slot's material once, so it is prepared before a tile needs it. */
  private readonly warm = new Group();
  private readonly warmGeometry = warmGeometry();
  // The rider's path: the focus velocity in pixels per second, smoothed.
  private lastFx = Number.NaN;
  private lastFy = Number.NaN;
  private lastT = 0;
  private vx = 0;
  private vy = 0;

  constructor(opts: {
    service: TerrainService;
    renderer: WebGLRenderer;
    layout: TerrainLayout;
    field: TileField;
    near: Heightmap;
    params: BakeParams;
    settings: StreamSettings;
  }) {
    // Measurement runs (tests/e2e/terrain-stream.spec.ts) ask for every frame's record.
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('terrainProbe')) this.probe.enableLog(40_000);
    this.service = opts.service;
    this.renderer = opts.renderer;
    this.layout = opts.layout;
    this.field = opts.field;
    this.params = { ...opts.params, corridors: treeCorridors() };
    this.settings = opts.settings;
    this.ranges = { l1: opts.settings.l1M / opts.params.spacing, l0: opts.settings.l0M / opts.params.spacing };
    setMorph(opts.settings);
    morphUniforms.uMorphStep.value = opts.params.spacing;
    onTreeCorridors((c) => this.setCorridors(c));
    this.physics = opts.near;
    this.loadedNear = opts.near;
    this.window = { gx0: opts.layout.near.x0, gy0: opts.layout.near.y0, size: opts.layout.near.count };
    this.tileMetres = TILE_SIZE * opts.params.spacing;
    this.group.name = 'terrain';
    this.warm.name = 'terrain-warm';
    this.group.add(this.featureMeshes.group);
    this.group.add(this.nearRocks.mesh);
    this.group.add(this.skyGlow);
    this.loadResort();
    this.runFile = this.loadRuns();
    this.applySceneryRanges(opts.settings);
    void loadSnowDetail(opts.renderer);
    this.group.add(this.warm);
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
    addTerrainStyle(this.farMaterial);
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
      s = {
        tx,
        ty,
        fetch: 'none',
        retryAt: 0,
        bake: null,
        baking: false,
        slot: null,
        nodes: new Array<Mesh | null>(NODES_PER_TILE).fill(null),
        shown: 0,
        trees: null,
        rocks: null,
        features: null,
        dist: 0,
        pathDist: 0,
        wanted: false,
      };
      this.tiles.set(k, s);
      this.order.push(s);
    }
    return s;
  }

  /**
   * Startup: bakes the tiles around the focus and the backdrop, reporting
   * progress, so the first frame already has the full look nearby. Also
   * creates the tile slots a ride at this quality needs, each drawn once.
   */
  async prime(x: number, z: number, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
    // The trails are laid before any bake. The mapped runs file was asked for when the streamer was made; the
    // tiles are fetched meanwhile (a fetch does not need the shape, a bake does).
    const waitFrom = performance.now();
    const fetchFirst = this.runFile.then((runs) => {
      this.stats.runsWaitMs = performance.now() - waitFrom;
      return runs;
    });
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
    const fetching = this.parallel(toFetch, MAX_FETCHES, async ([tx, ty]) => {
      await this.fetchTile(tx, ty);
      tick();
    });
    this.layNetwork(x, z, await fetchFirst);
    await fetching;
    if (signal.aborted) return;
    const farJob = this.buildFar(this.layout.far.x0, this.layout.far.y0).then(tick);
    await this.parallel(core, MAX_BAKES, async ([tx, ty]) => {
      const s = this.state(tx, ty);
      if (s.fetch === 'done') await this.bakeTile(s);
      tick();
    });
    await farJob;
    if (signal.aborted) return;
    this.placeStarter(x, z);
    geometries();
    rockGeometries();
    this.ensureSlots(this.slotsForRadius());
    this.update(x, z, true);
    // Spare node meshes, their GPU buffers created now (drawn once, degenerate), not mid-ride.
    this.warmNodes(Math.max(NODE_POOL_SPARE, this.stats.nodesDrawn));
    this.primed = true;
  }

  /**
   * Puts `count` more node meshes in the pool, then draws every pooled node that has never been drawn once (all
   * vertices at one point) so its buffers exist. That includes nodes the loading pass showed and hid before a frame.
   */
  private warmNodes(count: number): void {
    const material = this.allSlots[0]?.material;
    if (!material) throw new Error('Terrain node warm-up needs a tile slot');
    for (let n = 0; n < count && this.freeNodes.length < NODE_POOL_MAX; n++) this.freeNodes.push(this.createNode(material));
    for (const mesh of this.freeNodes) {
      if (mesh.userData['drawn']) continue;
      mesh.frustumCulled = false;
      this.warm.add(mesh);
    }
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
      const r0 = performance.now();
      this.field.setTile(NEAR_ZOOM, tx, ty, heights);
      s.fetch = 'done';
      this.probe.add('reply', performance.now() - r0);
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
      const r0 = performance.now();
      // A course laid while this tile was baking: clear it here.
      s.bake = used.corridors === this.params.corridors ? bake : withCorridors(bake, this.params);
      this.registerFeatures(s);
      this.nearRocks.invalidate();
      this.resortSunDirty = true;
      this.stats.bakesDone++;
      this.bakeMsTotal += ms;
      this.stats.bakeMsAvg = this.bakeMsTotal / this.stats.bakesDone;
      this.probe.add('reply', performance.now() - r0);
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
      // The first backdrop goes in at once (while loading); later ones wait for a frame with room.
      if (this.far) this.farReady = { far, spec };
      else this.setFar(far, spec);
    } finally {
      this.farPending = false;
    }
  }

  /** Puts a baked backdrop in place, reusing the backdrop's geometry and GPU buffers after the first. */
  private setFar(far: FarBake, spec: FarSpec): void {
    if (far.count !== FAR_SAMPLES) throw new Error(`Backdrop has ${far.count} samples a side, expected ${FAR_SAMPLES}`);
    const half = ((spec.count - 1) / 2) * spec.stride;
    const centreGx = (spec.x0 + half + 0.5) * 8;
    const centreGy = (spec.y0 + half + 0.5) * 8;
    const centreX = (centreGx - this.params.originPx - 0.5) * this.params.spacing;
    const centreZ = (centreGy - this.params.originPy - 0.5) * this.params.spacing;
    if (this.far) {
      // Same sizes every time: swap the arrays in, three re-uploads them into the existing buffers.
      const g = this.far.mesh.geometry;
      swapArray(g.getAttribute('position') as BufferAttribute, far.positions);
      swapArray(g.getAttribute('normal') as BufferAttribute, far.normals);
      swapArray(g.getAttribute('stzLight') as BufferAttribute, far.light);
      this.far.spec = spec;
      this.far.centreX = centreX;
      this.far.centreZ = centreZ;
    } else {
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
      // It surrounds the camera out to ~50 km, so it is always in view: no culling, and no bounds to recompute when it
      // moves (that was a 58,000-vertex pass on the main thread).
      mesh.frustumCulled = false;
      this.far = { mesh, spec, centreX, centreZ, full, coarse };
      this.group.add(mesh);
    }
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
    for (const s of this.order) {
      if (!s.slot) continue;
      const i = s.tx - this.coverTx0;
      const j = s.ty - this.coverTy0;
      if (i >= 0 && j >= 0 && i < COVER_SIZE && j < COVER_SIZE) data[j * COVER_SIZE + i] = 255;
    }
    this.cover.needsUpdate = true;
    this.coverDirty = false;
  }

  /** Tile slots a ride at the current radius can hold at once: the wanted square plus the release ring. */
  private slotsForRadius(): number {
    const side = Math.floor((2 * (this.settings.tileRadiusM / this.params.spacing + RELEASE_PX)) / TILE_SIZE) + 2;
    return side * side;
  }

  /** Creates slots up to `count`; each new one is drawn once (the warm group) so its material is prepared now. */
  private ensureSlots(count: number): void {
    while (this.allSlots.length < count) {
      const slot = this.createSlot();
      this.allSlots.push(slot);
      this.freeSlots.push(slot);
      const m = new Mesh(this.warmGeometry, slot.material);
      m.name = 'terrain-warm-slot';
      m.frustumCulled = false;
      m.receiveShadow = true;
      m.onAfterRender = () => {
        m.userData['drawn'] = true;
      };
      this.warm.add(m);
    }
    this.stats.slotsCreated = this.allSlots.length;
    this.stats.slotsFree = this.freeSlots.length;
  }

  private createSlot(): TileSlot {
    const detail = new DataTexture(new Uint16Array(DETAIL_SIZE * DETAIL_SIZE * 4), DETAIL_SIZE, DETAIL_SIZE, RGBAFormat, HalfFloatType);
    detail.magFilter = LinearFilter;
    detail.minFilter = LinearFilter;
    detail.wrapS = ClampToEdgeWrapping;
    detail.wrapT = ClampToEdgeWrapping;
    const canopy = new DataTexture(new Uint8Array(CANOPY_SIZE * CANOPY_SIZE), CANOPY_SIZE, CANOPY_SIZE, RedFormat, UnsignedByteType);
    canopy.magFilter = LinearFilter;
    canopy.minFilter = LinearFilter;
    const origin = new Vector2();
    const material = createTerrainMaterial(
      { kind: 'tile', low: this.settings.low, treeLine: this.params.treeLine, treeFade: canopyBand() },
      { tile: { detail, canopy, origin, spacing: this.params.spacing } },
    );
    addSnowDetail(material);
    addTerrainStyle(material);
    return { group: new Group(), material, detail, canopy, origin };
  }

  /** Binds a free slot to a baked tile: its textures take the bake's data (uploaded now) and its origin moves. */
  private attach(s: TileState): void {
    const bake = s.bake;
    if (!bake || s.slot) return;
    if (this.freeSlots.length === 0) this.ensureSlots(this.allSlots.length + 1);
    const slot = this.freeSlots.pop();
    if (!slot) throw new Error('No free terrain tile slot after creating one');
    slot.detail.image.data = bake.detail;
    slot.detail.needsUpdate = true;
    slot.canopy.image.data = bake.canopy;
    slot.canopy.needsUpdate = true;
    this.renderer.initTexture(slot.detail);
    this.renderer.initTexture(slot.canopy);
    slot.origin.set((s.tx * TILE_SIZE - this.params.originPx) * this.params.spacing, (s.ty * TILE_SIZE - this.params.originPy) * this.params.spacing);
    slot.group.name = `tile-${s.tx}-${s.ty}`;
    this.group.add(slot.group);
    s.slot = slot;
    s.shown = 0;
    this.coverDirty = true;
    this.stats.slotsFree = this.freeSlots.length;
  }

  /** The tile's node k: a pooled mesh pointed at the bake's arrays on first use. */
  private nodeMesh(s: TileState, slot: TileSlot, k: number): Mesh {
    const have = s.nodes[k];
    if (have) return have;
    const bake = s.bake;
    if (!bake) throw new Error(`Tile ${s.tx},${s.ty} has no bake`);
    const mesh = this.takeNode(slot.material);
    const g = mesh.geometry;
    viewInto(g.getAttribute('position') as BufferAttribute, bake.positions.subarray(k * NODE_VERTEX_COUNT * 3, (k + 1) * NODE_VERTEX_COUNT * 3));
    viewInto(g.getAttribute('normal') as BufferAttribute, bake.normals.subarray(k * NODE_VERTEX_COUNT * 3, (k + 1) * NODE_VERTEX_COUNT * 3));
    viewInto(g.getAttribute('stzMorph') as BufferAttribute, bake.morph.subarray(k * NODE_VERTEX_COUNT * MORPH_STRIDE, (k + 1) * NODE_VERTEX_COUNT * MORPH_STRIDE));
    const node = nodeFromIndex(k);
    const span = nodeSpan(node.level) * this.params.spacing;
    const x0 = slot.origin.x + node.ix * span;
    const z0 = slot.origin.y + node.iy * span;
    const box = g.boundingBox;
    const sphere = g.boundingSphere;
    if (!box || !sphere) throw new Error('Pooled terrain node lost its bounds');
    box.min.set(x0, bake.bounds[k * 2] ?? 0, z0);
    box.max.set(x0 + span, bake.bounds[k * 2 + 1] ?? 0, z0 + span);
    box.getBoundingSphere(sphere);
    mesh.material = slot.material;
    // Not culled until its first draw, so its GPU buffers are made now even if its tile is behind the camera.
    mesh.frustumCulled = mesh.userData['drawn'] === true;
    mesh.name = `terrain-node-l${node.level}`;
    s.nodes[k] = mesh;
    this.probe.count('nodesFilled');
    return mesh;
  }

  /**
   * A node from the pool, preferring one already drawn: its GPU buffers exist, so showing it later (say when the
   * camera turns towards a tile that was behind it) creates none. Undrawn ones wait in the warm group.
   */
  private takeNode(material: MeshStandardMaterial): Mesh {
    const free = this.freeNodes;
    for (let i = free.length - 1; i >= 0; i--) {
      const m = free[i];
      if (!m?.userData['drawn']) continue;
      free[i] = free[free.length - 1] ?? m;
      free.pop();
      return m;
    }
    return free.pop() ?? this.createNode(material);
  }

  private createNode(material: MeshStandardMaterial): Mesh {
    const g = new BufferGeometry();
    // Until a node is first filled its attributes read shared zeros (each attribute still gets its own GPU buffer).
    const z = zeroNode();
    g.setAttribute('position', new BufferAttribute(z.positions, 3));
    g.setAttribute('normal', new BufferAttribute(z.normals, 3, true));
    g.setAttribute('stzMorph', new BufferAttribute(z.morph, MORPH_STRIDE));
    g.setIndex(sharedIndex());
    g.boundingBox = new Box3();
    g.boundingSphere = new Sphere();
    const mesh = new Mesh(g, material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    // Records the first draw (its GPU buffers exist from then on), culls from then on, and puts back the default no-op.
    const noop = mesh.onAfterRender;
    mesh.onAfterRender = () => {
      mesh.userData['drawn'] = true;
      mesh.frustumCulled = true;
      mesh.onAfterRender = noop;
    };
    this.stats.nodePoolCreated++;
    return mesh;
  }

  /** Gives a node mesh back to the pool (or frees it past the pool's cap). */
  private releaseNode(mesh: Mesh): void {
    mesh.removeFromParent();
    // Let go of the bake's arrays (a dropped tile's bake must not stay alive in the pool). No upload: the GPU keeps
    // the old contents until the node is filled again.
    const z = zeroNode();
    const g = mesh.geometry;
    (g.getAttribute('position') as BufferAttribute).array = z.positions;
    (g.getAttribute('normal') as BufferAttribute).array = z.normals;
    (g.getAttribute('stzMorph') as BufferAttribute).array = z.morph;
    if (this.freeNodes.length >= NODE_POOL_MAX) {
      mesh.geometry.dispose();
      return;
    }
    this.freeNodes.push(mesh);
    if (!mesh.userData['drawn']) {
      // Never drawn (hidden before a frame, or always behind the camera): draw it once, degenerate, while it waits.
      mesh.frustumCulled = false;
      this.warm.add(mesh);
    }
  }

  /** Takes a tile off the screen: nodes and slot back to their pools, forest freed. The bake stays. */
  private detach(s: TileState): void {
    const slot = s.slot;
    if (slot) {
      for (let k = 0; k < NODES_PER_TILE; k++) {
        const m = s.nodes[k];
        if (m) this.releaseNode(m);
        s.nodes[k] = null;
      }
      slot.group.clear();
      slot.group.removeFromParent();
      this.freeSlots.push(slot);
      s.slot = null;
      s.shown = 0;
      this.coverDirty = true;
      this.stats.slotsFree = this.freeSlots.length;
    }
    if (s.trees) {
      this.group.remove(s.trees.group);
      disposeTileTrees(s.trees);
      s.trees = null;
    }
    if (s.rocks) {
      this.group.remove(s.rocks.group);
      disposeTileRocks(s.rocks);
      s.rocks = null;
    }
    this.featureMeshes.removeTile(tileKey(s.tx, s.ty));
  }

  /**
   * Puts a tile's snow features in the physics ground: its own (less any the starter line overlaps) and the
   * starter line's whose centre is in it, all clear of the race corridors.
   */
  private registerFeatures(s: TileState): void {
    const bake = s.bake;
    if (!bake) return;
    const key = tileKey(s.tx, s.ty);
    const corridors = this.params.corridors ?? [];
    const x0 = (s.tx * TILE_SIZE - this.params.originPx) * this.params.spacing;
    const z0 = (s.ty * TILE_SIZE - this.params.originPy) * this.params.spacing;
    const inTile = (f: SnowFeature): boolean => f.x >= x0 && f.x < x0 + this.tileMetres && f.z >= z0 && f.z < z0 + this.tileMetres;
    const starter = this.starter.filter((f) => inTile(f) && clearOfCorridors(f, corridors));
    // The park stands inside its run's corridor: it is not cleared by it.
    const park = (this.network?.park.features ?? []).filter(inTile);
    const own = unpackFeatures(bake.features);
    const placed = [...starter, ...park];
    const list = placed.length > 0 ? [...own.filter((f) => !overlapsAny(f, placed, 6)), ...placed] : own;
    s.features = list;
    TERRAIN_FEATURES.setTile(key, list);
    this.stats.features = TERRAIN_FEATURES.count;
  }

  /**
   * Lays the free-ride starter line down the fall line from (x, z), on the physics ground, clear of the
   * trunks of the tiles baked so far, and registers it. A race course's corridor clears it again.
   */
  private placeStarter(x: number, z: number): void {
    const g = this.physics;
    // The heading the game starts the rider on (the same function, on the same heightmap).
    const heading = startAt(this.loadedNear, x, z).heading;
    const park = this.network?.park.features ?? [];
    this.starter = placeStarterFeatures(g, { treeAt: (tx, tz, r) => this.treeHits(tx, tz, r) }, x, z, heading).filter((f) => !overlapsAny(f, park, 10));
    this.nearRocks.invalidate();
    this.resortDirty = this.resortPackage !== null;
    this.stats.starter = this.starter.map((f) => ({ kind: f.kind, x: f.x, z: f.z, dirX: f.dirX, dirZ: f.dirZ, height: f.height, len: f.len, halfWidth: f.halfWidth }));
    for (const st of this.order) this.registerFeatures(st);
  }

  private applySceneryRanges(settings: StreamSettings): void {
    const r = sceneryRanges(settings);
    setRockRanges(r.rockNear, r.rockFar);
    setFeatureRange(r.features);
    this.nearRocks.invalidate();
    // The low level draws no sky glow, so the haze takes none either (the two must meet at the horizon).
    this.skyGlow.visible = !settings.low;
    sceneUniforms.uSunGlow.value = settings.low ? 0 : 1;
  }

  private shapeFrame(): ShapeFrame {
    return { originPx: this.params.originPx, originPy: this.params.originPy, spacing: this.params.spacing };
  }

  /**
   * Lays the trails and the park from the start (x, z) on the loaded heightmap, before anything is baked:
   * presses the trails' shape into the loaded heights (in place: the game's start heightmap is this one), hands
   * the same shape to the terrain jobs for every bake and physics window after, clears the trails' trees,
   * grooms their snow and puts up their markers, banners and landmarks.
   */
  private layNetwork(x: number, z: number, runs: readonly PisteRun[] | null): void {
    // `?playground=0` leaves the playable layer out (trails, shaping, park, their props): the A/B switch for
    // measuring what it costs (tests/e2e/playground-perf.spec.ts).
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('playground') === '0') return;
    const m = MOUNTAINS.find((c) => Math.abs(c.center.lon - this.layout.lon) < 1e-9 && Math.abs(c.center.lat - this.layout.lat) < 1e-9);
    const near = this.loadedNear;
    const bench = isBenchLayout(this.layout.lon, this.layout.lat);
    const { plans, source } = trailPlansFor(bench ? BENCH.id : (m?.id ?? null), near, x, z, runs);
    // The race course runs down the start's fall line, traced on the heights as they are before the shape is
    // pressed in (as the game's start is): the park stays off its cleared corridor.
    const race = buildCourse(startAt(near, x, z).fallLine.points)?.line ?? [];
    const net = layTrailNetwork(near, this.layout.near.x0, this.layout.near.y0, this.shapeFrame(), x, z, plans, bench, race);
    this.network = net;
    this.stats.trailSource = source;
    // In order with every job after it: no bake or window is made without the shape.
    void this.service.setShape(net.shape.lines.length > 0 ? net.shape : null, this.shapeFrame()).catch((err: unknown) => console.warn(`steezmaxing: trails not shaped (${String(err)})`));
    for (const t of net.trails) clearTreesAlong(t.points.map((p) => ({ x: p.x, z: p.z })), clearWidth(t));
    setGroomedTrails(net.trails.filter((t) => t.groomed).map((t) => ({ points: t.points, halfWidth: t.shape.halfWidth })));
    const boxes = net.park.boxes;
    const ground = {
      heightAt: (px: number, pz: number) => near.heightAt(px, pz),
      contains: (px: number, pz: number, margin: number) => near.contains(px, pz, margin),
      deltaAt: (px: number, pz: number) => boxes.reduce((sum, f) => sum + featureDelta(f, px, pz), 0),
    };
    this.trailProps = new TrailProps(net.trails, net.park.jumps.map((j) => ({ feature: j.feature, size: j.size })), boxes, ground, m?.country ?? '', bench ? [] : race);
    this.group.add(this.trailProps.group);
    this.stats.runSigns = this.trailProps.signs.map((sg) => ({ name: sg.name, cls: sg.cls, x: sg.x, z: sg.z, yaw: sg.yaw }));
    this.resortSunDirty = true;
    this.stats.networkMs = net.ms;
    this.stats.trails = net.trails.map((t) => ({
      name: t.name,
      cls: t.cls,
      groomed: t.groomed,
      glade: t.glade,
      park: t.park,
      jumps: t.jumps,
      osm: t.osm.length,
      halfWidth: t.shape.halfWidth,
      leadInM: t.leadInM,
      lengthM: t.lengthM,
      dropM: t.dropM,
      medianDeg: t.medianDeg,
      p90Deg: t.p90Deg,
      points: t.points.filter((_, i) => i % 5 === 0).map((p): [number, number] => [p.x, p.z]),
    }));
    this.stats.park = {
      jumps: net.park.jumps.map((j) => ({
        size: j.size,
        x: j.feature.x,
        z: j.feature.z,
        dirX: j.feature.dirX,
        dirZ: j.feature.dirZ,
        len: j.feature.len,
        heightM: j.check.design.heightM,
        lipU: j.check.design.rampM,
        flights: j.check.flights.map((f) => ({ speed: f.speed, airtime: f.airtime, diffDeg: f.diffDeg, ok: f.ok })),
      })),
      boxes: boxes.map((f) => ({ x: f.x, z: f.z, dirX: f.dirX, dirZ: f.dirZ, len: f.len })),
      missing: [...net.park.missing],
    };
  }

  /**
   * The mapped runs of the curated mountain this window is centred on, in this layout's metres. Null for the bench,
   * a place that is not a curated mountain, a mountain with no runs file, and a file that fails to load or to
   * validate (said once on the console): the ride then gets the generated lines.
   */
  private async loadRuns(): Promise<PisteRun[] | null> {
    if (isBenchLayout(this.layout.lon, this.layout.lat)) return null;
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('runs') === 'generated') return null;
    const m = MOUNTAINS.find((c) => Math.abs(c.center.lon - this.layout.lon) < 1e-9 && Math.abs(c.center.lat - this.layout.lat) < 1e-9);
    if (!m?.osm || m.osm.pistes === 0) return null;
    try {
      const file = await loadPisteFile(m.id, import.meta.env.BASE_URL);
      return file ? runsInLayout(file, this.layout) : null;
    } catch (err) {
      console.warn(`steezmaxing: no mapped runs, laying generated lines (${String(err)})`);
      return null;
    }
  }

  /** Fetches the OpenStreetMap package of the curated mountain this window is centred on, if it has lifts or pistes. */
  private loadResort(): void {
    const m = MOUNTAINS.find((c) => Math.abs(c.center.lon - this.layout.lon) < 1e-9 && Math.abs(c.center.lat - this.layout.lat) < 1e-9);
    if (!m?.osm || (m.osm.lifts === 0 && m.osm.pistes === 0)) return;
    this.resortCountry = m.country;
    loadMountainPackage(m.id).then(
      (pkg) => {
        if (this.disposed || !pkg) return;
        this.resortPackage = pkg;
        this.resortDirty = true;
      },
      (err: unknown) => console.warn(`steezmaxing: no lifts or piste markers (${String(err)})`),
    );
  }

  /** Lays out and draws the resort's props on the loaded ground, keeping them out of corridors and off the starter line. */
  private buildResort(): void {
    this.resortDirty = false;
    const pkg = this.resortPackage;
    if (!pkg) return;
    const t0 = performance.now();
    const from = packageLayout(pkg);
    const lines = packageLines(pkg.lifts, pkg.pistes, (x, z) => {
      const ll = worldToLonLat(from, x, z);
      return lonLatToWorld(this.layout, ll.lon, ll.lat);
    });
    const corridors = this.params.corridors ?? [];
    const nearCorridor = corridorCells(corridors);
    const keep = (x: number, z: number): boolean => (!nearCorridor(x, z) || keepTree(corridors, x, z)) && !nearAnyFeature(this.starter, x, z, STARTER_ROCK_CLEAR_M);
    const layout = layoutResort(this.loadedNear, lines.lifts, lines.pistes, this.resortCountry, keep);
    if (this.resort) {
      this.group.remove(this.resort.group);
      this.resort.dispose();
    }
    this.resort = new ResortProps(layout, { low: this.settings.low });
    this.group.add(this.resort.group);
    this.stats.resort = { ...this.resort.stats, buildMs: performance.now() - t0 };
    this.resortSunDirty = true;
  }

  private *rockSourceList(): Generator<RockSource> {
    const sp = this.params.spacing;
    for (const s of this.order) {
      const b = s.bake;
      if (!b || b.rockCount === 0) continue;
      yield { draw: b.rockDraw, x0: (s.tx * TILE_SIZE - this.params.originPx) * sp, z0: (s.ty * TILE_SIZE - this.params.originPy) * sp, size: this.tileMetres };
    }
  }

  /** Per frame: request, attach, choose levels, move the physics window and the backdrop. */
  update(camX: number, camZ: number, unbounded = false): void {
    if (this.disposed) return;
    const t0 = performance.now();
    const probe = this.probe;
    if (!unbounded) probe.begin(t0);
    let measured = 0;
    const sp = this.params.spacing;
    const fx = camX / sp + this.params.originPx;
    const fy = camZ / sp + this.params.originPy;
    const radius = this.settings.tileRadiusM / sp;
    this.frameStart = t0;
    this.frameUnbounded = unbounded;
    morphUniforms.uMorphFocus.value.set(camX, camZ);
    this.trackVelocity(fx, fy, t0);
    const ax = fx + clampAbs(this.vx * LOOKAHEAD_S, LOOKAHEAD_MAX_PX);
    const ay = fy + clampAbs(this.vy * LOOKAHEAD_S, LOOKAHEAD_MAX_PX);

    // Plan: the wanted square around the focus; every tile's distance from the focus and from the path ahead.
    const ftx = Math.floor(fx / TILE_SIZE);
    const fty = Math.floor(fy / TILE_SIZE);
    const tx0 = Math.max(0, Math.floor((fx - radius) / TILE_SIZE));
    const tx1 = Math.min(this.rows - 1, Math.floor((fx + radius) / TILE_SIZE));
    const ty0 = Math.max(0, Math.floor((fy - radius) / TILE_SIZE));
    const ty1 = Math.min(this.rows - 1, Math.floor((fy + radius) / TILE_SIZE));
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) this.state(tx, ty);
    for (const s of this.order) {
      const x0 = s.tx * TILE_SIZE;
      const y0 = s.ty * TILE_SIZE;
      s.dist = Math.max(x0 - fx, 0, fx - (x0 + TILE_SIZE), y0 - fy, fy - (y0 + TILE_SIZE));
      s.wanted = s.tx >= tx0 && s.tx <= tx1 && s.ty >= ty0 && s.ty <= ty1;
      s.pathDist = pathDistToTile(s.tx, s.ty, fx, fy, ax, ay);
    }
    sortInPlace(this.order, byPath);

    // Requests: each wanted tile's neighbourhood is fetched (bakes read across edges), then ready tiles baked.
    const q0 = performance.now();
    for (const s of this.order) {
      if (this.fetching >= MAX_FETCHES) break;
      if (!s.wanted) continue;
      for (let dy = -1; dy <= 1 && this.fetching < MAX_FETCHES; dy++) {
        for (let dx = -1; dx <= 1 && this.fetching < MAX_FETCHES; dx++) {
          const n = this.state(s.tx + dx, s.ty + dy);
          if (n.fetch === 'none' || (n.fetch === 'failed' && t0 > n.retryAt)) void this.fetchTile(n.tx, n.ty);
        }
      }
    }
    for (const s of this.order) {
      if (this.baking >= MAX_BAKES) break;
      if (!s.wanted || s.bake || s.baking || s.fetch !== 'done' || t0 < s.retryAt) continue;
      if (this.neighbourhoodReady(s)) void this.bakeTile(s);
    }
    measured += this.spanDone('request', q0, unbounded);

    // The tile under the camera is attached now, whatever the budget: never a hole under the rider.
    const under = this.tiles.get(tileKey(ftx, fty));
    if (under && under.bake && !under.slot) {
      const a0 = performance.now();
      this.attach(under);
      measured += this.spanDone('attach', a0, unbounded);
      if (!unbounded) probe.count('attached');
    }
    // Then the rest, nearest the path first, one a frame while the frame has room (each is a texture upload).
    let attachLeft = unbounded ? Infinity : 1;
    for (const s of this.order) {
      if (attachLeft <= 0 || !this.hasRoom(this.cost.attach)) break;
      if (!s.wanted || !s.bake || s.slot) continue;
      const a0 = performance.now();
      this.attach(s);
      attachLeft--;
      const am = this.spanDone('attach', a0, unbounded);
      measured += am;
      this.learn('attach', am);
      if (!unbounded) probe.count('attached');
    }

    // Levels for every drawn tile, and forests near the camera. A tile's new levels go in all at once, when the frame
    // has room (the tile under the camera always); until then it draws its old ones. A tile just attached draws its
    // whole-tile node at least.
    let tilesDrawn = 0;
    let nodesDrawn = 0;
    let treesLeft = unbounded ? Infinity : 1;
    let rocksLeft = unbounded ? Infinity : 1;
    let rockTiles = 0;
    const rockReach = rockRanges.far.value.w + this.tileMetres * 0.75;
    for (const s of this.order) {
      const slot = s.slot;
      if (!slot) continue;
      tilesDrawn++;
      let mask = selectMask(s.tx, s.ty, fx, fy, this.ranges);
      if (mask !== s.shown && s !== under && !this.hasRoom(this.cost.nodes)) mask = s.shown === 0 ? 1 : s.shown;
      if (mask !== s.shown) {
        const n0 = performance.now();
        for (let k = 0; k < NODES_PER_TILE; k++) {
          if (mask & (1 << k)) {
            const m = this.nodeMesh(s, slot, k);
            if (m.parent !== slot.group) slot.group.add(m);
            continue;
          }
          const m = s.nodes[k];
          if (m) this.releaseNode(m);
          s.nodes[k] = null;
        }
        s.shown = mask;
        const nm = this.spanDone('nodes', n0, unbounded);
        measured += nm;
        this.learn('nodes', nm);
      }
      nodesDrawn += popcount(mask);
      const bake = s.bake;
      if (bake && !s.trees && treesLeft > 0 && s.dist * sp < this.settings.treeRadiusM && this.hasRoom(this.cost.trees)) {
        const tr0 = performance.now();
        s.trees = createTileTrees(bake.treeDraw, { detail: slot.detail, origin: slot.origin, spacing: sp }, this.tileMetres, [bake.bounds[0] ?? 0, bake.bounds[1] ?? 0]);
        this.group.add(s.trees.group);
        const tm = this.spanDone('trees', tr0, unbounded);
        measured += tm;
        this.learn('trees', tm);
        treesLeft--;
        if (!unbounded) {
          this.stats.treesMsMax = Math.max(this.stats.treesMsMax, tm);
          this.treeTimes.push(Math.round(tm * 10) / 10);
          if (this.treeTimes.length > 200) this.treeTimes.shift();
          probe.count('treesBuilt');
        }
      }
      if (s.trees) updateTreeVisibility(s.trees, camX, camZ);
      // Rocks: one tile's instances per frame at most, within the far rock range of the camera.
      if (bake && !s.rocks && hasFarRocks(bake.rockDraw.farCounts) && rocksLeft > 0 && s.dist * sp < rockReach && this.hasRoom(this.cost.rocks)) {
        const r0 = performance.now();
        s.rocks = createTileRocks(bake.rockDraw, { detail: slot.detail, origin: slot.origin, spacing: sp }, this.tileMetres, [bake.bounds[0] ?? 0, bake.bounds[1] ?? 0]);
        this.group.add(s.rocks.group);
        this.learnScenery('rocks', performance.now() - r0);
        rocksLeft--;
      }
      if (s.rocks) {
        updateRockVisibility(s.rocks, camX, camZ);
        rockTiles++;
      }
      if (s.features) this.featureMeshes.setTile(tileKey(s.tx, s.ty), s.features, { detail: slot.detail, origin: slot.origin, spacing: sp }, this.tileMetres);
    }
    // Rocks around the camera, gathered from every tile when the camera has moved far enough.
    this.nearRocks.update(camX, camZ, this.rockSources, this.rockSun, this.rockKeep);
    // The resort's props: built once the package is in (a one-off cost, measured in stats.resort.buildMs).
    if (this.resortDirty) this.buildResort();
    if (this.resortSunDirty && (this.resort || this.trailProps)) {
      this.resortSunDirty = false;
      this.resort?.refreshSun(this.rockSun);
      this.trailProps?.refreshSun(this.rockSun);
    }
    // Snow feature meshes near the camera, built on the physics ground: one cell per frame at most.
    const fm0 = performance.now();
    if (this.featureMeshes.update(camX, camZ, this.physics, this.featureRoom) > 0) this.learnScenery('features', performance.now() - fm0);
    this.stats.featureCells = this.featureMeshes.cellsDrawn;
    this.stats.featureMeshesBuilt = this.featureMeshes.built;
    this.stats.rockTiles = rockTiles;

    // Slots of tiles that left the wanted square go back to the pool; data well outside it is dropped.
    const d0 = performance.now();
    for (let i = this.order.length - 1; i >= 0; i--) {
      const s = this.order[i];
      if (!s) continue;
      const outside = s.dist - radius;
      if (s.slot && !s.wanted && outside > RELEASE_PX) this.detach(s);
      if (outside <= DROP_PX || s.baking || s.fetch === 'loading') continue;
      this.detach(s);
      if (s.fetch === 'done') {
        this.field.deleteTile(NEAR_ZOOM, s.tx, s.ty);
        this.service.evict(NEAR_ZOOM, s.tx, s.ty);
      }
      this.tiles.delete(tileKey(s.tx, s.ty));
      TERRAIN_FEATURES.removeTile(tileKey(s.tx, s.ty));
      this.stats.features = TERRAIN_FEATURES.count;
      this.nearRocks.invalidate();
      const last = this.order.pop();
      if (last && last !== s) this.order[i] = last;
    }
    if (this.coverDirty) this.refreshCover();
    measured += this.spanDone('drop', d0, unbounded);

    // Physics window: the worker stitches the next one before the rider needs it; here it is only swapped in.
    const p0 = performance.now();
    this.stepPhysicsWindow(fx, fy, t0, unbounded);
    measured += this.spanDone('physics', p0, unbounded);

    // Backdrop: rebuilt around the camera once it has drifted far from its centre; a ready one goes in when there is room.
    const f0 = performance.now();
    if (this.far && !this.farPending && !this.farReady && Math.hypot(camX - this.far.centreX, camZ - this.far.centreZ) > FAR_RECENTRE_M) {
      const ll = globalPixelToLonLat(fx, fy, NEAR_ZOOM);
      const fp = lonLatToGlobalPixel(ll.lon, ll.lat, FAR_ZOOM);
      const half = ((FAR_SAMPLES - 1) / 2) * FAR_STRIDE;
      this.stats.farRebuilds++;
      void this.buildFar(Math.floor(fp.px) - half, Math.floor(fp.py) - half);
    }
    const ready = this.farReady;
    if (ready && this.hasRoom()) {
      this.farReady = null;
      this.setFar(ready.far, ready.spec);
    }
    measured += this.spanDone('far', f0, unbounded);

    // Each slot's first draw has happened: its material is prepared, its warm mesh can go.
    for (let i = this.warm.children.length - 1; i >= 0; i--) {
      const m = this.warm.children[i];
      if (m?.userData['drawn']) this.warm.remove(m);
    }

    this.stats.tilesHeld = this.tiles.size;
    this.stats.tilesDrawn = tilesDrawn;
    this.stats.nodesDrawn = nodesDrawn;
    this.stats.nodePoolFree = this.freeNodes.length;
    const ms = performance.now() - t0;
    if (!unbounded) {
      // (The game draws frames while the spot loads, behind the loading screen: those do not count.)
      if (this.primed && !under?.slot) this.countHole(under, t0);
      if (this.primed && !this.physics.contains(camX, camZ, PHYSICS_EDGE_M)) this.stats.physicsMissFrames++;
      probe.add('plan', Math.max(0, ms - measured));
      probe.end();
      if (ms > this.stats.updateMsMax) this.stats.updateMsMax = ms;
      this.recordUpdate(ms);
    }
  }

  private countHole(under: TileState | undefined, t: number): void {
    const st = this.stats;
    st.holeFrames++;
    if (!under || under.fetch !== 'done') st.holeCauses.fetching++;
    else if (!under.bake) st.holeCauses.baking++;
    else st.holeCauses.waiting++;
    st.holeTimes.push(Math.round(t));
    if (st.holeTimes.length > 32) st.holeTimes.shift();
  }

  /** True while this frame's terrain work, plus `next` ms more, stays under FRAME_BUDGET_MS (always, for an unbounded update). */
  private hasRoom(next = 0): boolean {
    // The estimate is capped at half the budget, so on a machine where one piece of work costs more than the whole
    // budget, it still runs on frames that start light (instead of never, which would leave holes ahead).
    return this.frameUnbounded || performance.now() - this.frameStart + Math.min(next, FRAME_BUDGET_MS / 2) < FRAME_BUDGET_MS;
  }

  private learnScenery(kind: 'rocks' | 'features', ms: number): void {
    this.cost[kind] += (ms - this.cost[kind]) * 0.2;
  }

  /** Folds a measured cost into its running average. */
  private learn(kind: 'attach' | 'nodes' | 'trees', ms: number): void {
    this.cost[kind] += (ms - this.cost[kind]) * 0.2;
  }

  private spanDone(name: Span, from: number, unbounded: boolean): number {
    const ms = performance.now() - from;
    if (!unbounded) {
      this.probe.add(name, ms);
      if (name === 'attach') this.stats.attachMsMax = Math.max(this.stats.attachMsMax, ms);
    }
    return ms;
  }

  private neighbourhoodReady(s: TileState): boolean {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const f = this.tiles.get(tileKey(s.tx + dx, s.ty + dy))?.fetch;
        // A failed neighbour reads the backdrop's heights; the bake goes ahead.
        if (f !== 'done' && f !== 'failed') return false;
      }
    }
    return true;
  }

  /** Smoothed focus velocity (pixels per second); a jump of over a tile (a respawn) resets it. */
  private trackVelocity(fx: number, fy: number, t: number): void {
    const dt = (t - this.lastT) / 1000;
    if (Number.isFinite(this.lastFx) && dt > 0 && dt < 0.5) {
      const dx = fx - this.lastFx;
      const dy = fy - this.lastFy;
      if (Math.abs(dx) > TILE_SIZE || Math.abs(dy) > TILE_SIZE) {
        this.vx = 0;
        this.vy = 0;
      } else {
        const a = Math.min(1, dt * 2);
        this.vx += (dx / dt - this.vx) * a;
        this.vy += (dy / dt - this.vy) * a;
      }
    }
    this.lastFx = fx;
    this.lastFy = fy;
    this.lastT = t;
  }

  private stepPhysicsWindow(fx: number, fy: number, now: number, unbounded: boolean): void {
    const ready = this.windowReady;
    if (ready) {
      this.windowReady = null;
      const sp = this.params.spacing;
      this.physics = new Heightmap(ready.win.size, sp, ready.heights, (ready.win.gx0 - this.params.originPx) * sp, (ready.win.gy0 - this.params.originPy) * sp);
      this.window = ready.win;
      this.stats.physicsRebuilds++;
      if (!unbounded) this.probe.count('physicsSwaps');
    }
    if (this.windowJob || now < this.windowRetryAt) return;
    if (!needsRecentre(this.window, fx, fy, PREPARE_PX)) return;
    // Centred a second ahead of the rider, so the new window lasts longer.
    const next = windowAround(fx + clampAbs(this.vx, 40), fy + clampAbs(this.vy, 40), NEAR_SAMPLES);
    for (const [tx, ty] of nearTilesForBlock(next.gx0, next.gy0, next.size, next.size)) {
      if (!this.field.hasTile(NEAR_ZOOM, tx, ty)) return;
    }
    if (!this.service.threaded) {
      // No worker: stitch here (the old way, about a millisecond on a fast machine).
      const p0 = performance.now();
      const heights = new Float32Array(next.size * next.size);
      if (this.field.stitch(next.gx0, next.gy0, next.size, next.size, heights, false)) {
        // The trails, pressed in exactly as the worker presses them.
        applyShape(heights, next.gx0, next.gy0, next.size, next.size, this.shapeFrame(), this.network?.shape ?? null);
        this.windowReady = { win: next, heights };
      }
      this.stats.physicsRebuildMs = performance.now() - p0;
      return;
    }
    this.windowJob = next;
    const asked = performance.now();
    this.service.window(next.gx0, next.gy0, next.size).then(
      (heights) => {
        this.windowJob = null;
        if (this.disposed) return;
        this.windowReady = { win: next, heights };
        this.stats.physicsRebuildMs = performance.now() - asked;
      },
      () => {
        // A tile left the worker between the ask and the stitch: ask again shortly.
        this.windowJob = null;
        this.windowRetryAt = performance.now() + WINDOW_RETRY_MS;
      },
    );
  }

  private recordUpdate(ms: number): void {
    const n = this.updateTimes.length;
    this.updateTimes[this.updateCount % n] = ms;
    this.updateCount++;
    if (this.updateCount % 30 !== 0) return;
    const len = Math.min(this.updateCount, n);
    const sorted = this.updateSorted.subarray(0, len);
    sorted.set(this.updateTimes.subarray(0, len));
    sorted.sort();
    this.stats.updateMsMedian = sorted[Math.floor(len / 2)] ?? 0;
    this.stats.updateMsP99 = sorted[Math.floor(len * 0.99)] ?? 0;
  }

  /** Removes the trees of new corridors from tiles already baked; later bakes leave them out. */
  setCorridors(corridors: readonly Corridor[]): void {
    this.params = { ...this.params, corridors };
    this.resortDirty = this.resortPackage !== null;
    for (const st of this.order) this.registerFeatures(st);
    for (const s of this.order) {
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
      if (s.rocks) {
        this.group.remove(s.rocks.group);
        disposeTileRocks(s.rocks);
        s.rocks = null;
      }
      this.registerFeatures(s);
      this.nearRocks.invalidate();
    }
  }

  /** Baked sun visibility (0 in a mountain's shadow, 1 in sun) at a world point; 1 where nothing is baked. */
  sunAt(x: number, z: number): number {
    const gx = x / this.params.spacing + this.params.originPx;
    const gy = z / this.params.spacing + this.params.originPy;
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
    const gx = x / this.params.spacing + this.params.originPx;
    const gy = z / this.params.spacing + this.params.originPy;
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
    for (const s of this.order) {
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

  /** New level-of-detail distances and shader cost; switches every pooled material when the shader changes. */
  setSettings(settings: StreamSettings): void {
    const shaderChanged = settings.low !== this.settings.low;
    if (shaderChanged && this.resortPackage) this.resortDirty = true;
    this.settings = settings;
    this.ranges = { l1: settings.l1M / this.params.spacing, l0: settings.l0M / this.params.spacing };
    setMorph(settings);
    this.applySceneryRanges(settings);
    if (this.far) this.far.mesh.geometry.setIndex(settings.low ? this.far.coarse : this.far.full);
    // A wider radius needs more slots: create (and prepare) them now, not tile by tile mid-ride.
    this.ensureSlots(this.slotsForRadius());
    if (!shaderChanged) return;
    // Every slot recompiles on its next draw: a quality change costs one hitch, not one per tile.
    for (const slot of this.allSlots) {
      setTerrainShaderLow(slot.material, 'tile', settings.low);
      addSnowDetail(slot.material);
      addTerrainStyle(slot.material);
    }
    setTerrainShaderLow(this.farMaterial, 'far', settings.low);
    addTerrainStyle(this.farMaterial);
  }

  dispose(): void {
    this.disposed = true;
    onTreeCorridors(null);
    for (const s of this.order) {
      this.detach(s);
      TERRAIN_FEATURES.removeTile(tileKey(s.tx, s.ty));
    }
    this.featureMeshes.dispose();
    this.nearRocks.dispose();
    this.skyGlow.geometry.dispose();
    this.skyGlow.material.dispose();
    this.resort?.dispose();
    this.resort = null;
    if (this.trailProps) this.group.remove(this.trailProps.group);
    this.trailProps?.dispose();
    this.trailProps = null;
    this.stats.runSigns = [];
    this.network = null;
    setGroomedTrails([]);
    this.resortPackage = null;
    this.starter = [];
    this.tiles.clear();
    this.order.length = 0;
    for (const m of this.freeNodes) m.geometry.dispose();
    this.freeNodes.length = 0;
    for (const slot of this.allSlots) {
      slot.material.dispose();
      slot.detail.dispose();
      slot.canopy.dispose();
    }
    this.allSlots.length = 0;
    this.freeSlots.length = 0;
    this.warmGeometry.dispose();
    if (this.far) this.far.mesh.geometry.dispose();
    this.farMaterial.dispose();
    this.cover.dispose();
    this.group.clear();
  }
}

function setMorph(settings: StreamSettings): void {
  const r = morphRanges(settings.l0M, settings.l1M);
  morphUniforms.uMorphRanges.value.set(r.a0, r.b0, r.a1, r.b1);
}

function byPath(a: TileState, b: TileState): number {
  return a.pathDist - b.pathDist || a.dist - b.dist || a.ty - b.ty || a.tx - b.tx;
}

function clampAbs(v: number, max: number): number {
  return v > max ? max : v < -max ? -max : v;
}

function popcount(mask: number): number {
  let n = 0;
  for (let m = mask; m !== 0; m &= m - 1) n++;
  return n;
}

/**
 * Points a pooled attribute at one node's slice of a bake array and marks it
 * for upload: three re-uploads it into the attribute's existing GPU buffer
 * (same size), and nothing is copied on the CPU.
 */
function viewInto(attr: BufferAttribute, view: Float32Array | Int8Array): void {
  if (view.length !== attr.array.length || view.constructor !== attr.array.constructor) {
    throw new Error(`Terrain node attribute expects ${attr.array.length} ${attr.array.constructor.name}, got ${view.length} ${view.constructor.name}`);
  }
  attr.array = view;
  attr.needsUpdate = true;
}

let zeros: { positions: Float32Array; normals: Int8Array; morph: Float32Array } | null = null;
function zeroNode(): { positions: Float32Array; normals: Int8Array; morph: Float32Array } {
  zeros ??= {
    positions: new Float32Array(NODE_VERTEX_COUNT * 3),
    normals: new Int8Array(NODE_VERTEX_COUNT * 3),
    morph: new Float32Array(NODE_VERTEX_COUNT * MORPH_STRIDE),
  };
  return zeros;
}

/** Stable insertion sort in place: the tile list is nearly sorted frame to frame, and Array.sort allocates. */
function sortInPlace<T>(a: T[], cmp: (x: T, y: T) => number): void {
  for (let i = 1; i < a.length; i++) {
    const v = a[i] as T;
    let j = i - 1;
    while (j >= 0 && cmp(a[j] as T, v) > 0) {
      a[j + 1] = a[j] as T;
      j--;
    }
    a[j + 1] = v;
  }
}

/** Puts a same-sized array into an attribute (three re-uploads it into the existing buffer). */
function swapArray(attr: BufferAttribute, array: Float32Array | Int8Array | Uint8Array): void {
  if (array.length !== attr.array.length) throw new Error(`Backdrop attribute size changed (${attr.array.length} -> ${array.length})`);
  attr.array = array;
  attr.needsUpdate = true;
}

/** One tiny triangle far below anything, with every attribute a tile node has: draws a slot's material once. */
function warmGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, -1e5, 0, 0.01, -1e5, 0, 0, -1e5, 0.01]), 3));
  g.setAttribute('normal', new BufferAttribute(new Int8Array([0, 127, 0, 0, 127, 0, 0, 127, 0]), 3, true));
  g.setAttribute('stzMorph', new BufferAttribute(new Float32Array(3 * MORPH_STRIDE), MORPH_STRIDE));
  return g;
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

/** Metres around each starter feature kept free of near rocks. */
const STARTER_ROCK_CLEAR_M = 24;

/** True when some quarter has rocks big enough to draw far away. */
function hasFarRocks(farCounts: Int32Array): boolean {
  for (let q = 0; q < farCounts.length; q++) if ((farCounts[q] ?? 0) > 0) return true;
  return false;
}

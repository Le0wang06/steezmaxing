// Renderer, scene, sun and sky, the streamed terrain for one spot, and the
// post-processing chain. Everything that depends on the graphics quality
// level reads a QualitySettings (see quality.ts).

import {
  ACESFilmicToneMapping,
  Color,
  DataTexture,
  DirectionalLight,
  FogExp2,
  Group,
  HalfFloatType,
  HemisphereLight,
  LinearFilter,
  Mesh,
  type Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  RepeatWrapping,
  ClampToEdgeWrapping,
  RGBAFormat,
  SRGBColorSpace,
  Scene,
  Vector3,
  Vector4,
  WebGLRenderer,
} from 'three';
import type { BakeParams } from '../terrain/bake.ts';
import { TreeIndex, treeLineFor, type Forest } from '../environment/forest.ts';
import type { Heightmap } from '../terrain/heightmap.ts';
import { terrainService } from '../geospatial/loadTiles.ts';
import type { StartSpot } from '../geospatial/startPoint.ts';
import type { Terrain } from '../geospatial/terrainSpec.ts';
import { TileField } from '../terrain/tileField.ts';
import { toHalf } from '../terrain/halfFloat.ts';
import { LUT_HEIGHT, LUT_WIDTH, SUN_INTENSITY, buildSkyTable, sunLightColour, type SkyTable } from './atmosphere.ts';
import { GATE_DRAW_LOW_M, GATE_DRAW_M, setGateDrawDistance } from '../environment/courseProps.ts';
import { PostPipeline } from './post.ts';
import { QUALITY_PRESETS, type QualitySettings } from './quality.ts';
import { DIRECT_HAZE_SAT, sceneUniforms } from './sceneUniforms.ts';
import { createSky } from './sky.ts';
import { SpeedFxTracker, type SpeedFxState } from './speedFx.ts';
import { RockSight } from './rockSight.ts';
import { setSightOccluders } from '../camera/occluders.ts';
import { cameraOptions, onCameraOptions } from '../camera/camera.ts';
import { chooseSun, DEFAULT_SUN_AZIMUTH, SUN_ELEVATION_DEG, sunDirection, type SunPick } from './sunChoice.ts';
import { createSnowTrails, type SnowTrailsRenderer } from '../effects/snowTrails.ts';
import type { SnowTrails } from '../effects/snowTrailsApi.ts';
import { TerrainStreamer, type StreamSettings } from '../terrain/terrainStreamer.ts';
import { resetTreeCorridors, setTreeDetail, setTreeRanges } from '../environment/trees.ts';
import { attachPerfProbe, perfRequested } from '../performance/probe.ts';

export { SUN_ELEVATION_DEG };
/** The default sun before a spot is loaded (the studio, the menu): low in the south-west sky, SUN_ELEVATION_DEG up (z is south). */
export const SUN_DIR: Readonly<Vector3> = new Vector3(...sunDirection(DEFAULT_SUN_AZIMUTH)).normalize();

/** Sky radiance units to scene units (see sceneUniforms.uSkyScale). */
const SKY_SCALE = 0.25;
/** Single scattering misses the light bounced between air and snow; this brings the shade up to what a snowfield shows. */
const AMBIENT_BOOST = 2.4;
/**
 * Exposure for sunlit snow to sit well below white (the brightest snow in a frame at sRGB luma 185 to 200,
 * a frame's mean about 150), so the snowfield keeps its shading and the colours keep their saturation.
 * It was 1.75, which put snow at 235 to 245, a white with nothing in it.
 */
export const EXPOSURE = 0.85;
/** Sunlight on the clouds' lit side, as a share of the sun's scene intensity (a white, matt surface: albedo over pi). */
const CLOUD_SUN = 0.24;
/** Sky light on the clouds' shaded side, as a multiple of the sky's mean radiance. */
const CLOUD_SHADE = 1.9;

export interface LoadedSpot {
  readonly terrain: Terrain;
  readonly group: Group;
  readonly forest: Forest;
  readonly treeIndex: TreeIndex;
}

export class World {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.5, 70_000);
  readonly sun: DirectionalLight;
  /** Unit vector towards the sun for the loaded spot (chosen per spawn from the start's fall line, see sunChoice.ts). */
  readonly sunDir = SUN_DIR.clone();
  /** How the sun for the loaded spot was chosen (debug hook and stills). */
  sunPick: SunPick | null = null;
  readonly trails: SnowTrails & SnowTrailsRenderer;
  private readonly hemi: HemisphereLight;
  private sky: Mesh;
  private skyTable: SkyTable | null = null;
  private skyTexture: DataTexture | null = null;
  private spot: LoadedSpot | null = null;
  private streamer: TerrainStreamer | null = null;
  private readonly post: PostPipeline;
  private quality: QualitySettings = QUALITY_PRESETS.high;
  private sunBase = 3;
  private riderSun = 1;
  private readonly shadowFocus = new Vector3();
  private width = 1;
  private height = 1;
  /** Speed blur, vignette and field-of-view kick (speedFx.ts). */
  readonly speedFx = new SpeedFxTracker();
  /** The rocks drawn round the camera, which the chase camera keeps its sight line and eye clear of. */
  private readonly rockSight = new RockSight();
  private readonly clip = new Vector4();
  private readonly ndc: [number, number, number] = [0, 0, 0];
  private readonly project = (p: readonly [number, number, number]): readonly [number, number, number] => {
    const v = this.clip.set(p[0], p[1], p[2], 1).applyMatrix4(this.camera.matrixWorldInverse).applyMatrix4(this.camera.projectionMatrix);
    const w = v.w === 0 ? 1e-6 : v.w;
    this.ndc[0] = v.x / w;
    this.ndc[1] = v.y / w;
    this.ndc[2] = v.w;
    return this.ndc;
  };
  private readonly viewDir = new Vector3();
  private readonly camAt: [number, number, number] = [0, 0, 0];

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = EXPOSURE;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    // Several passes render per frame; info is reset once per frame in render().
    this.renderer.info.autoReset = false;

    this.hemi = new HemisphereLight(new Color(0.5, 0.64, 0.95), new Color(0.6, 0.58, 0.55), 0.85);
    this.scene.add(this.hemi);
    this.sun = new DirectionalLight(new Color(1.0, 0.9, 0.78), 3.6);
    this.sun.castShadow = true;
    // A low sun grazes most slopes: biased well past a texel to keep acne off the snow.
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.12;
    this.sun.shadow.radius = 2;
    this.scene.add(this.sun, this.sun.target);
    sceneUniforms.uSunDir.value.copy(this.sunDir);
    sceneUniforms.uSkyScale.value = SKY_SCALE;

    this.sky = createSky(60_000, 48);
    this.scene.add(this.sky);
    this.setSky(buildSkyTable([this.sunDir.x, this.sunDir.y, this.sunDir.z], 2500));

    this.trails = createSnowTrails(this.renderer);
    this.post = new PostPipeline(this.renderer);
    setSightOccluders(this.rockSight);
    this.applyQuality(this.quality);
    if (typeof window !== 'undefined') {
      // ?perf=1: the frame-time probe (src/performance/) wraps render() and registers as window.__steez.perf.
      if (perfRequested(window.location.search)) attachPerfProbe(this);
      this.bindSpeedFx();
    }
  }

  /**
   * The rider's speed for the speed effects (m/s), when the game supplies it; null (the default) follows
   * the camera's own motion, which is the rider's whenever the chase camera follows them.
   */
  setSpeed(mps: number | null): void {
    this.speedFx.setSpeed(mps);
  }

  /** The player's switch for the speed effects (blur, vignette and field-of-view kick). */
  setSpeedEffects(on: boolean): void {
    this.speedFx.setEnabled(on);
  }

  /**
   * `?speedfx=0` and the `steez:speed-fx` window event (detail true or false) switch the speed effects;
   * reduced motion (prefers-reduced-motion, or the game's camera setting) drops the blur and the kick.
   * `window.__steezRender` is the rendering debug hook (tests and stills): `speedFx()` reports,
   * `setSpeed(mps | null)` drives the effects.
   */
  private bindSpeedFx(): void {
    if (new URLSearchParams(window.location.search).get('speedfx') === '0') this.speedFx.setEnabled(false);
    window.addEventListener('steez:speed-fx', (e) => {
      const detail = (e as CustomEvent<unknown>).detail;
      if (typeof detail === 'boolean') this.speedFx.setEnabled(detail);
    });
    // Reduced motion is the system's preference or the game's own setting (the camera options), either one.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const apply = (): void => this.speedFx.setReducedMotion((reduced?.matches ?? false) || cameraOptions().reducedMotion);
    apply();
    reduced?.addEventListener('change', apply);
    onCameraOptions(apply);
    const hook: { speedFx(): SpeedFxState; setSpeed(mps: number | null): void; setSpeedEffects(on: boolean): void } = {
      speedFx: () => this.speedFx.state(),
      setSpeed: (mps) => this.setSpeed(mps),
      setSpeedEffects: (on) => this.setSpeedEffects(on),
    };
    (window as unknown as { __steezRender?: typeof hook }).__steezRender = hook;
  }

  get loaded(): LoadedSpot | null {
    return this.spot;
  }

  /** The heightmap physics should use this frame (the streamer moves it with the rider). */
  physicsHeightmap(): Heightmap | null {
    return this.streamer?.physics ?? null;
  }

  /**
   * Ground height at (x, z) on the drawn terrain: the streamed physics window
   * where it covers the point, else the heightmap loaded with the spot (the two
   * hold the same triangles where they overlap). Null with no spot loaded.
   */
  groundHeight(x: number, z: number): number | null {
    const hm = this.streamer?.physics;
    if (hm && hm.contains(x, z)) return hm.heightAt(x, z);
    return this.spot ? this.spot.terrain.near.heightAt(x, z) : null;
  }

  /** Baked sun visibility at (x, z): 0 in a mountain's shadow, 1 in sun (1 where nothing is baked yet). */
  sunAt(x: number, z: number): number {
    return this.streamer?.sunAt(x, z) ?? 1;
  }

  /** Streaming and timing figures for the debug hook. */
  stats(): Record<string, unknown> {
    return {
      ...(this.streamer?.stats ?? {}),
      treeTimes: this.streamer?.treeTimes.slice(-40) ?? [],
      quality: this.quality.name,
      pixelRatio: this.renderer.getPixelRatio(),
    };
  }

  private setSky(table: SkyTable): void {
    this.skyTable = table;
    const data = new Uint16Array(table.data.length);
    for (let i = 0; i < data.length; i++) data[i] = toHalf(table.data[i] ?? 0);
    const tex = new DataTexture(data, LUT_WIDTH, LUT_HEIGHT, RGBAFormat, HalfFloatType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.magFilter = LinearFilter;
    tex.minFilter = LinearFilter;
    tex.needsUpdate = true;
    this.skyTexture?.dispose();
    this.skyTexture = tex;
    sceneUniforms.uSky.value = tex;

    // Light colours from the same model: sunlight through the air, sky light from the dome.
    const t = table.sunTransmittance;
    const tl = Math.max(1e-6, Math.max(t[0], t[1], t[2]));
    this.sun.color.setRGB(...sunLightColour(t));
    // Low alpine sun against the cool sky fill.
    this.sun.color.g *= 0.91;
    this.sun.color.b *= 0.79;
    this.sunBase = SUN_INTENSITY * tl * SKY_SCALE;
    const a = table.ambient;
    const al = Math.max(1e-6, Math.max(a[0], a[1], a[2]));
    // Single scattering alone gives a sky light bluer than a snowfield sees: bounce and multiple scattering desaturate it.
    const lum = (0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]) / al;
    this.hemi.color.setRGB(a[0] / al, a[1] / al, a[2] / al).lerp(new Color(lum, lum, lum), 0.18);
    this.hemi.intensity = Math.PI * al * SKY_SCALE * AMBIENT_BOOST;
    // Light bounced up from sunlit snow, for faces turned to the ground.
    this.hemi.groundColor.setRGB(0.55 * this.sun.color.r, 0.53 * this.sun.color.g, 0.52 * this.sun.color.b);
    // The cloud deck (clouds.ts): lit like a white, matt surface by this sun, its bellies by the sky light.
    sceneUniforms.uCloudSun.value.copy(this.sun.color).multiplyScalar(this.sunBase * CLOUD_SUN);
    sceneUniforms.uCloudShade.value.setRGB(a[0], a[1], a[2]).multiplyScalar(SKY_SCALE * CLOUD_SHADE);
    const h = table.horizon;
    this.scene.fog = new FogExp2(new Color(h[0] * SKY_SCALE, h[1] * SKY_SCALE, h[2] * SKY_SCALE).getHex(), 1.2e-5);
  }

  /**
   * Builds the streamed world for a terrain and waits until the area around
   * the start is baked (progress goes to onProgress), replacing what was there.
   */
  async setTerrain(
    terrain: Terrain,
    start: StartSpot,
    onProgress: (done: number, total: number) => void,
    signal: AbortSignal,
  ): Promise<LoadedSpot> {
    this.clearTerrain();
    const field = terrain.field ?? new TileField();
    const layout = terrain.layout;
    // The sun for this spot: low, ahead and to one side of the start's fall line, so the run ahead is lit.
    this.sunPick = chooseSun(start.fallLine.points, terrain.near);
    this.sunDir.set(...this.sunPick.dir).normalize();
    sceneUniforms.uSunDir.value.copy(this.sunDir);
    const params: BakeParams = {
      originPx: layout.centerPx,
      originPy: layout.centerPy,
      spacing: layout.nearSpacing,
      sunDir: [this.sunDir.x, this.sunDir.y, this.sunDir.z],
      treeLine: treeLineFor(layout.lat),
      // A place always grows the same forest, whichever spot it was reached from.
      seed: 0x5eed,
    };
    // Sky seen from the start altitude.
    this.setSky(buildSkyTable([this.sunDir.x, this.sunDir.y, this.sunDir.z], Math.max(0, start.y)));
    const streamer = new TerrainStreamer({
      service: terrainService(),
      renderer: this.renderer,
      layout,
      field,
      near: terrain.near,
      params,
      settings: this.streamSettings(),
    });
    this.streamer = streamer;
    this.scene.add(streamer.group);
    await streamer.prime(start.x, start.z, onProgress, signal);
    const forest: Forest = { trees: new Float32Array(0), count: 0 };
    const treeIndex = new TreeIndex(forest);
    treeIndex.useLookup(streamer.treeHits);
    this.spot = { terrain, group: streamer.group, forest, treeIndex };
    this.trails.clear();
    this.shadowFocus.set(start.x, start.y, start.z);
    this.trails.follow(start.x, start.z);
    return this.spot;
  }

  /**
   * One streaming update around the camera with no per-frame budget: every
   * baked tile attached and every forest in range built now. For load time,
   * after a course has cleared its corridor (which drops the trees already
   * built), so the first ridden frame has the forest in place.
   */
  settleStreaming(): void {
    const cam = this.camera.position;
    this.streamer?.update(cam.x, cam.z, true);
    // The last load step before the ride (main.ts calls this once the rider and course are in the scene).
    this.warmUp();
  }

  /**
   * Pays the first-time costs of the next frame now, at load, instead of in the first ridden frame:
   * compiles every material for the target the scene really draws into (the post chain's half-float
   * target on medium and high, whose programs differ from the screen's; the screen on low), objects
   * hidden by distance included, then draws one frame, which links the post programs and uploads every
   * buffer and texture. compile() skips shadow programs and the shadow pass culls to the sun's frustum,
   * so with shadows on it also draws the whole scene once, unculled and hidden objects included, into
   * the off-screen post target: every caster's shadow program is linked now, not when it first comes
   * near the rider (a 50 ms stall 100 s into a Matterhorn race on high). With parallel shader
   * compilation the compiles overlap, so this costs about what the first frame used to.
   */
  warmUp(): void {
    const hidden: Object3D[] = [];
    const culled: Object3D[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
    });
    const previous = this.renderer.getRenderTarget();
    const target = this.post.sceneTarget();
    try {
      this.renderer.setRenderTarget(target);
      this.renderer.compile(this.scene, this.camera);
      // Off screen only: with no post target (low) the draw would reach the canvas, and low has no shadows.
      if (target && this.renderer.shadowMap.enabled) this.renderer.render(this.scene, this.camera);
    } finally {
      for (const o of hidden) o.visible = false;
      for (const o of culled) o.frustumCulled = true;
      this.renderer.setRenderTarget(previous);
    }
    this.render();
  }

  /** Debug/stills: the tree nearest (x, z) as [x, groundY, z, height], or null. */
  nearestTree(x: number, z: number): [number, number, number, number] | null {
    return this.streamer?.nearestTree(x, z) ?? null;
  }

  clearTerrain(): void {
    if (this.streamer) {
      this.scene.remove(this.streamer.group);
      this.streamer.dispose();
      this.streamer = null;
    }
    this.rockSight.clear();
    // Courses belong to the spot they were laid on.
    resetTreeCorridors();
    this.spot = null;
  }

  private streamSettings(): StreamSettings {
    const q = this.quality;
    return { tileRadiusM: q.tileRadiusM, l1M: q.l1M, l0M: q.l0M, treeRadiusM: q.treeFarM + 1800, low: q.terrainLow };
  }

  /** Applies a quality level: resolution, shadows, post, terrain and tree ranges. */
  applyQuality(q: QualitySettings): void {
    this.quality = q;
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(Math.max(0.35, Math.min(dpr, q.maxPixelRatio) * q.renderScale));
    this.renderer.setSize(this.width, this.height, false);
    this.sun.castShadow = q.shadowMapSize > 0;
    this.renderer.shadowMap.enabled = q.shadowMapSize > 0;
    if (q.shadowMapSize > 0) {
      this.sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      const cam = this.sun.shadow.camera;
      cam.left = -q.shadowHalfM;
      cam.right = q.shadowHalfM;
      cam.top = q.shadowHalfM;
      cam.bottom = -q.shadowHalfM;
      cam.near = 1;
      cam.far = 800;
      cam.updateProjectionMatrix();
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.speedFx.setTier(q.speedFx);
    // The direct path has no grade pass to lift the blue of the haze, so the haze carries it in the scene.
    sceneUniforms.uHazeSat.value = q.post === 'none' ? DIRECT_HAZE_SAT : 0;
    setTreeRanges(q.treeNearM, q.treeFarM);
    setTreeDetail(q.terrainLow);
    setGateDrawDistance(q.terrainLow ? GATE_DRAW_LOW_M : GATE_DRAW_M);
    this.scene.remove(this.sky);
    (this.sky.material as { dispose(): void }).dispose();
    this.sky.geometry.dispose();
    this.sky = createSky(60_000, q.terrainLow ? 24 : 48);
    this.scene.add(this.sky);
    this.streamer?.setSettings(this.streamSettings());
    this.trails.setEnabled(q.trails);
    this.post.configure(q, this.width, this.height);
    // Materials pick up changed defines (shadows on/off, cheaper shaders) on their next compile.
    this.scene.traverse((o) => {
      const m = (o as { material?: { needsUpdate: boolean } | Array<{ needsUpdate: boolean }> }).material;
      if (Array.isArray(m)) for (const x of m) x.needsUpdate = true;
      else if (m) m.needsUpdate = true;
    });
  }

  get qualitySettings(): QualitySettings {
    return this.quality;
  }

  /**
   * Keeps the sun's shadow box on the rider, snapped to shadow texels to stop shimmering. The box is
   * fitted to the view rather than centred: it is pushed ahead of the rider along the camera's level
   * view direction by `shadowAhead` of its half-size, so the ground the player looks at (trees, gates
   * and the rider's own shadow ahead) gets the texels, not the slope behind the camera. The push moves
   * in whole texels with the box, so it does not shimmer either.
   */
  followWithShadow(target: Vector3): void {
    this.shadowFocus.copy(target);
    const half = this.quality.shadowHalfM;
    const texel = (half * 2) / Math.max(1, this.quality.shadowMapSize);
    const ahead = this.camera.getWorldDirection(this.viewDir).setY(0);
    const al = ahead.length();
    const push = al > 1e-3 ? (half * this.quality.shadowAhead) / al : 0;
    const x = Math.round((target.x + ahead.x * push) / texel) * texel;
    const y = Math.round(target.y / texel) * texel;
    const z = Math.round((target.z + ahead.z * push) / texel) * texel;
    this.sun.target.position.set(x, y, z);
    this.sun.position.set(x + this.sunDir.x * 400, y + this.sunDir.y * 400, z + this.sunDir.z * 400);
    this.sun.target.updateMatrixWorld();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.post.setSize(this.width, this.height);
  }

  /** Advances streaming, sun and trails; draws the frame only when `draw` (false while something opaque covers the view). */
  render(draw = true): void {
    this.renderer.info.reset();
    const cam = this.camera.position;
    this.streamer?.update(cam.x, cam.z);
    this.rockSight.refresh(this.scene, cam.x, cam.z, performance.now() / 1000);
    // In a mountain's shadow the rider (and anything else without the baked
    // shadow) loses the sun too; the terrain and trees undo this scale.
    if (this.streamer) {
      const target = this.streamer.sunAt(this.shadowFocus.x, this.shadowFocus.z);
      this.riderSun += (target - this.riderSun) * 0.15;
    }
    const vis = Math.max(0.03, this.riderSun);
    this.sun.intensity = this.sunBase * vis;
    sceneUniforms.uSunScale.value = 1 / vis;
    this.sky.position.copy(cam);
    sceneUniforms.uCloudTime.value = performance.now() / 1000;
    this.trails.update();
    // Speed effects follow the view; the field-of-view kick is added for this draw only, so the camera's
    // own field of view (its framing, src/camera/) is what everything else reads.
    this.camera.updateMatrixWorld();
    const at = this.camAt;
    at[0] = cam.x;
    at[1] = cam.y;
    at[2] = cam.z;
    this.speedFx.update(at, performance.now() / 1000, this.project);
    this.post.setSpeedFx(this.speedFx.blur, this.speedFx.focus, this.speedFx.vignette);
    if (!draw) return;
    const kick = this.speedFx.fovKickDeg;
    if (kick > 0.01) {
      const fov = this.camera.fov;
      this.camera.fov = fov + kick;
      this.camera.updateProjectionMatrix();
      try {
        this.post.render(this.scene, this.camera);
      } finally {
        this.camera.fov = fov;
        this.camera.updateProjectionMatrix();
      }
    } else {
      this.post.render(this.scene, this.camera);
    }
  }

  /** The sky table in use (for tests and tuning). */
  get skyModel(): SkyTable | null {
    return this.skyTable;
  }
}

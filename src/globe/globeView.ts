// The world map: an animated globe to spin, search and fly around, then drop
// into any mountain. Loaded lazily by entry.ts; talks to the game only through
// window events:
//   in:  steez:open-globe { lat?, lon? }   show the globe (pull back from a spot)
//   out: steez:spawn { lat, lon, name }    the player committed to a spot
//   in:  steez:ride-ready                  the rider can move: fade the globe out
//   out: steez:globe-closed                the player left with Back (no ride)

import * as THREE from 'three';
import './globe.css';
import { GlobeControls, type OrbitPose } from './controls.ts';
import { countryName, formatMetres, kindLabel, mergeMountains, parseMountainFile, presetMountains, type Mountain } from './data.ts';
import { Background, createAtmosphere, createEarth, createSharedUniforms, type SharedUniforms } from './earth.ts';
import { planFlight, poseToCamera, type CameraPose, type Flight } from './flight.ts';
import { EARTH_RADIUS_KM, latLonToVec, length, normalize, raySphere, surfaceDistanceKm, vecToLatLon, wrapLon, type LatLon } from './geo.ts';
import { HeightCache } from './heights.ts';
import { Markers, describeMountain, mountainStats } from './markers.ts';
import { PlaceLookup, type PlaceHit } from './places.ts';
import { DEFAULT_RADIUS_M, RELIEF_ZOOM, judgeDrop, sampleRelief, tilesForRadius, type ReliefSample } from './relief.ts';
import { searchMountains } from './search.ts';
import { TileLayer } from './tileLayer.ts';
import { buildDom, formatLatLon, type GlobeDom } from './ui.ts';

export interface OpenRequest {
  readonly lat?: number;
  readonly lon?: number;
}

export interface SpawnDetail {
  readonly lat: number;
  readonly lon: number;
  readonly name: string;
  /** The curated mountain's id when a featured mountain was picked (the game rides its stored start). */
  readonly id?: string;
}

type Mode = 'closed' | 'browsing' | 'flying' | 'dropping' | 'holding' | 'stalled' | 'leaving';

interface Selection {
  readonly lat: number;
  readonly lon: number;
  readonly name: string;
  readonly mountain: Mountain | null;
  sample: ReliefSample | null;
  ok: boolean;
  token: number;
}

const FOV_DEG = 40;
const RIDE_READY_TIMEOUT_MS = 20_000;
// Close enough to read the mountain, far enough that 10 m satellite pixels stay crisp.
const DROP_DISTANCE_KM = 11;
const DROP_PITCH = 1.05;
const BASE = import.meta.env.BASE_URL;

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Tilt that comes in automatically as the camera nears the ground. */
export function autoPitch(distanceKm: number): number {
  return 1.0 * smoothstep(Math.log(2500), Math.log(12), Math.log(Math.max(1e-3, distanceKm)));
}

/** Vertical exaggeration: true scale near the ground, relief made readable from orbit. */
export function exaggeration(altitudeKm: number): number {
  return 1 + 1.6 * smoothstep(30, 900, altitudeKm);
}

export class GlobeView {
  private readonly dom: GlobeDom;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 1, 100_000);
  private readonly shared: SharedUniforms;
  private readonly background: Background;
  private readonly atmosphere: { mesh: THREE.Mesh; strength: { value: number } };
  private readonly heights: HeightCache;
  private readonly tiles: TileLayer;
  private readonly markers: Markers;
  private readonly controls: GlobeControls;
  private readonly places = new PlaceLookup();
  private readonly raycaster = new THREE.Raycaster();
  private readonly touch: boolean;
  private readonly reducedMotion: boolean;

  private mode: Mode = 'closed';
  private readonly pose: OrbitPose = { lat: 25, lon: 0, targetHeight: 0, distance: 20_000, heading: 0, pitchOffset: 0 };
  private flight: { plan: Flight; start: number; done: () => void } | null = null;
  private mountains: Mountain[] = presetMountains();
  private selection: Selection | null = null;
  private selectionToken = 0;
  private results: (Mountain | PlaceHit)[] = [];
  private activeResult = -1;
  private lastInteraction = 0;
  private lastFrame = 0;
  private raf = 0;
  private rideTimer = 0;
  private holdStart = 0;
  private markerOpacity = 1;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private frameTimes: number[] = [];
  private spawned: SpawnDetail | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor() {
    this.touch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.dom = buildDom(this.touch);
    document.body.append(this.dom.root);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.dom.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.autoClear = false;
    this.renderer.setClearColor(0x020308, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.shared = createSharedUniforms();
    const earth = createEarth(this.shared);
    // Slightly under the true radius, so flat tiles never fight the base sphere's vertices.
    earth.scale.setScalar((EARTH_RADIUS_KM - 0.8) / EARTH_RADIUS_KM);
    this.scene.add(earth);
    this.atmosphere = createAtmosphere(this.shared);
    this.scene.add(this.atmosphere.mesh);
    this.background = new Background(this.shared);

    const lowMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    this.heights = new HeightCache(lowMemory !== undefined && lowMemory <= 4 ? 70 : 140);
    this.tiles = new TileLayer(this.heights, this.shared, this.renderer, this.touch ? { maxTiles: 140, texelPixels: 1.6 } : {});
    this.scene.add(this.tiles.group);

    this.markers = new Markers(
      this.dom.dots,
      this.dom.labels,
      (m) => this.selectMountain(m, true),
      (m, x, y) => this.showTip(m, x, y),
    );
    this.markers.setData(this.mountains);

    this.controls = new GlobeControls({
      element: this.dom.canvas,
      pose: this.pose,
      fovY: () => (this.camera.fov * Math.PI) / 180,
      viewportHeight: () => this.height,
      minDistance: () => 1.5,
      maxDistance: () => this.orbitDistance() * 1.6,
      pitch: () => this.pitch(),
      pick: (x, y) => this.pick(x, y),
      interacted: () => this.interacted(),
      tap: (x, y, type) => this.tap(x, y, type),
      hover: (x, y) => this.hover(x, y),
      activate: () => this.activateCenter(),
      enabled: () => this.mode === 'browsing' || this.mode === 'flying',
    });

    this.loadTextures();
    void this.loadMountains();
    this.wireUi();
    const onResize = (): void => this.resize();
    window.addEventListener('resize', onResize);
    this.cleanup.push(() => window.removeEventListener('resize', onResize));
    this.resize();
  }

  // ---------------------------------------------------------------- loading

  private loadTextures(): void {
    const loader = new THREE.TextureLoader();
    const prep = (t: THREE.Texture): THREE.Texture => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      t.wrapS = THREE.RepeatWrapping;
      return t;
    };
    const night = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    night.needsUpdate = true;
    this.shared.uNight.value = night;
    const blank = new THREE.DataTexture(new Uint8Array([10, 24, 48, 255]), 1, 1);
    blank.needsUpdate = true;
    this.shared.uDay.value = blank;
    loader.load(`${BASE}globe/earth-day-2k.webp`, (t) => {
      if (this.shared.uDay.value === blank) this.shared.uDay.value = prep(t);
      // The sharper map only where the GPU and screen can use it.
      const big = this.renderer.capabilities.maxTextureSize >= 4096 && !this.touch;
      if (big) {
        loader.load(`${BASE}globe/earth-day-4k.webp`, (t4) => {
          this.shared.uDay.value = prep(t4);
          t.dispose();
        });
      }
    });
    loader.load(`${BASE}globe/earth-night-2k.webp`, (t) => {
      t.colorSpace = THREE.NoColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      this.shared.uNight.value = t;
      night.dispose();
    });
  }

  private async loadMountains(): Promise<void> {
    try {
      const res = await fetch(`${BASE}globe/mountains.json`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.mountains = mergeMountains(presetMountains(), parseMountainFile(await res.json()));
      this.markers.setData(this.mountains.filter((m) => m.kind !== 'town'));
      if (this.dom.searchInput.value) this.runSearch();
    } catch (err) {
      // The presets still work; say so quietly rather than failing the map.
      console.warn('Mountain list unavailable, showing featured mountains only:', err);
    }
  }

  // ---------------------------------------------------------------- open / close

  open(request: OpenRequest): void {
    window.clearTimeout(this.rideTimer);
    this.spawned = null;
    this.selection = null;
    this.hideCard();
    this.hideStatus();
    this.dom.root.hidden = false;
    this.dom.root.classList.remove('is-leaving', 'is-flying');
    this.dom.root.classList.add('is-entering');
    requestAnimationFrame(() => this.dom.root.classList.remove('is-entering'));
    this.dom.hint.classList.remove('is-gone');
    this.markerOpacity = 1;
    this.resize();
    const orbit = this.orbitPose();
    const lat = request.lat;
    const lon = request.lon;
    if (lat !== undefined && lon !== undefined) {
      // Start low over the mountain the player was on, then pull back to orbit.
      Object.assign(this.pose, { lat, lon, targetHeight: 1.5, distance: DROP_DISTANCE_KM * 1.2, heading: 0, pitchOffset: DROP_PITCH - autoPitch(DROP_DISTANCE_KM * 1.2) });
      this.prefetchAround(lat, lon);
      const to: CameraPose = { ...orbit, lat: Math.max(-50, Math.min(55, lat)), lon };
      this.mode = 'flying';
      this.startFlight(to, { monotonic: true, msPerUnit: 620 }, () => this.setMode('browsing'));
    } else {
      // Arrive from deeper space, turning into place.
      Object.assign(this.pose, { lat: orbit.lat - 8, lon: wrapLon(orbit.lon - 28), targetHeight: 0, distance: orbit.distance * 1.9, heading: 0, pitchOffset: 0 });
      this.mode = 'flying';
      this.startFlight(orbit, { monotonic: true, minMs: 2200, maxMs: 2200 }, () => this.setMode('browsing'));
    }
    this.lastInteraction = performance.now();
    this.lastFrame = 0;
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.dom.canvas.focus({ preventScroll: true });
  }

  private close(): void {
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.rideTimer);
    this.flight = null;
    this.mode = 'closed';
    this.dom.root.hidden = true;
    this.dom.root.classList.remove('is-leaving', 'is-flying');
    this.markers.clear();
  }

  /** The game says the rider can move: finish the drop-in with a crossfade. */
  rideReady(): void {
    if (this.mode === 'closed' || this.mode === 'leaving') return;
    if (this.mode !== 'holding' && this.mode !== 'stalled' && this.mode !== 'dropping') return;
    window.clearTimeout(this.rideTimer);
    this.flight = null;
    this.mode = 'leaving';
    this.hideStatus();
    this.dom.root.classList.add('is-leaving');
    window.setTimeout(() => {
      if (this.mode === 'leaving') this.close();
    }, this.reducedMotion ? 50 : 950);
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.dom.root.classList.toggle('is-flying', mode === 'dropping' || mode === 'holding' || mode === 'stalled' || mode === 'leaving');
  }

  // ---------------------------------------------------------------- camera

  private orbitDistance(): number {
    // Fit the globe with some sky around it, in whichever direction is narrower.
    const half = (FOV_DEG * Math.PI) / 360;
    const halfMin = Math.min(half, Math.atan(Math.tan(half) * (this.width / this.height)));
    return EARTH_RADIUS_KM / Math.sin(halfMin) / 0.82;
  }

  private orbitPose(): CameraPose {
    // Start over the player's own longitude (from the time zone), tilted to the northern mountains.
    const lon = wrapLon(-new Date().getTimezoneOffset() / 4 - 20);
    return { lat: 28, lon, targetHeight: 0, distance: this.orbitDistance(), pitch: 0, heading: 0 };
  }

  private pitch(): number {
    return Math.max(0, Math.min(1.32, autoPitch(this.pose.distance) + this.pose.pitchOffset));
  }

  private currentPose(): CameraPose {
    return { lat: this.pose.lat, lon: this.pose.lon, targetHeight: this.pose.targetHeight, distance: this.pose.distance, pitch: this.pitch(), heading: this.pose.heading };
  }

  private applyPose(p: CameraPose): void {
    this.pose.lat = p.lat;
    this.pose.lon = p.lon;
    this.pose.targetHeight = p.targetHeight;
    this.pose.distance = p.distance;
    this.pose.heading = p.heading;
    this.pose.pitchOffset = p.pitch - autoPitch(p.distance);
  }

  private startFlight(to: CameraPose, opts: { monotonic?: boolean; msPerUnit?: number; minMs?: number; maxMs?: number }, done: () => void): void {
    const plan = planFlight(this.currentPose(), to, {
      fovY: (FOV_DEG * Math.PI) / 180,
      maxDistance: this.orbitDistance() * 1.4,
      ...opts,
      ...(this.reducedMotion ? { minMs: 400, maxMs: 700 } : {}),
    });
    this.controls.stop();
    this.flight = { plan, start: performance.now(), done };
  }

  private exag(): number {
    return exaggeration(this.camera.position.length() - EARTH_RADIUS_KM);
  }

  /** Terrain height (km, exaggerated) under a point, or null when no elevation is cached there. */
  private groundKm(lat: number, lon: number): number | null {
    const h = this.heights.sample(lat, lon);
    return h === null ? null : (Math.max(0, h) / 1000) * this.exag();
  }

  private updateCamera(): void {
    // Orbit the ground, not sea level, once elevation is known.
    if (!this.flight) {
      const g = this.groundKm(this.pose.lat, this.pose.lon);
      if (g !== null) this.pose.targetHeight += (g - this.pose.targetHeight) * 0.12;
    }
    let { position, target, up } = poseToCamera(this.currentPose());
    // Keep the camera above the terrain under it.
    for (let i = 0; i < 12; i++) {
      const under = vecToLatLon(position);
      const g = this.groundKm(under.lat, under.lon) ?? 0;
      if (length(position) - EARTH_RADIUS_KM > g + 0.35) break;
      this.pose.distance *= 1.08;
      ({ position, target, up } = poseToCamera(this.currentPose()));
    }
    this.camera.position.set(position.x, position.y, position.z);
    this.camera.up.set(up.x, up.y, up.z);
    this.camera.lookAt(target.x, target.y, target.z);
    const alt = length(position) - EARTH_RADIUS_KM;
    const under = vecToLatLon(position);
    const ground = Math.max(0, alt - (this.groundKm(under.lat, under.lon) ?? 0));
    const horizon = Math.sqrt(Math.max(0, length(position) ** 2 - EARTH_RADIUS_KM ** 2));
    this.camera.near = Math.max(0.01, Math.min(ground * 0.3, 0.5 * (length(position) - EARTH_RADIUS_KM - 9)));
    this.camera.near = Math.max(0.01, this.camera.near);
    this.camera.far = horizon + 1300 + Math.min(alt, 60_000);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private updateLighting(alt: number): void {
    // A sun that follows the view: from the upper right, a little behind the viewer.
    const up = this.camera.position.clone().normalize();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const back = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 2);
    this.shared.uSun.value.copy(up.multiplyScalar(0.8).addScaledVector(right, 0.62).addScaledVector(back, 0.32)).normalize();
    this.shared.uExag.value = exaggeration(alt);
    this.shared.uHaze.value = 0.42 * smoothstep(160, 4, alt);
    this.shared.uHazeScale.value = 70 + alt * 3;
    this.shared.uLimb.value = smoothstep(120, 1200, alt);
    this.shared.uGlint.value = 0.12 + 0.88 * smoothstep(1500, 5000, alt);
    this.atmosphere.strength.value = smoothstep(20, 160, alt);
  }

  // ---------------------------------------------------------------- frame

  private frame(now: number): void {
    if (this.mode === 'closed') return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 1 / 60;
    if (this.lastFrame) {
      this.frameTimes.push(now - this.lastFrame);
      if (this.frameTimes.length > 600) this.frameTimes.shift();
    }
    this.lastFrame = now;

    if (this.flight) {
      const t = (performance.now() - this.flight.start) / this.flight.plan.duration;
      this.applyPose(this.flight.plan.sample(Math.min(1, t)));
      if (t >= 1) {
        const done = this.flight.done;
        this.flight = null;
        done();
      }
    } else if (this.mode === 'browsing') {
      this.controls.tick(dt);
      const idle = performance.now() - this.lastInteraction;
      if (!this.reducedMotion && idle > 2500 && this.pose.distance > 6000 && !this.selection) {
        // Slow idle spin, eased in.
        this.pose.lon = wrapLon(this.pose.lon + dt * 2.4 * smoothstep(2500, 5500, idle));
      }
    } else if (this.mode === 'holding' || this.mode === 'stalled') {
      // A soft, slow drift toward the summit while the game builds the mountain.
      const held = (performance.now() - this.holdStart) / 1000;
      this.pose.distance = Math.max(7, this.pose.distance * Math.exp(-dt * 0.02));
      this.pose.heading += dt * 0.018 * smoothstep(0, 2, held);
    } else if (this.mode === 'leaving') {
      this.pose.distance = Math.max(1.6, this.pose.distance * Math.exp(-dt * 0.35));
    }

    this.updateCamera();
    const alt = this.camera.position.length() - EARTH_RADIUS_KM;
    this.updateLighting(alt);
    this.tiles.update({ camera: this.camera, viewportHeight: this.height * this.dpr, imageryWeight: smoothstep(2600, 800, alt), enabled: alt < 3200 });
    this.background.update(this.camera, smoothstep(260, 30, alt), this.dpr);

    const targetOpacity = this.mode === 'browsing' || (this.mode === 'flying' && !this.spawned) ? 1 : 0;
    this.markerOpacity += (targetOpacity - this.markerOpacity) * Math.min(1, dt * 8);
    const frame = { camera: this.camera, width: this.width, height: this.height, exag: this.exag(), altitudeKm: alt, opacity: this.markerOpacity, compact: this.width < 640 };
    this.markers.highlight = this.selection?.mountain ?? null;
    this.markers.update(frame);
    this.updatePin(frame);

    this.renderer.clear();
    this.renderer.render(this.background.scene, this.background.camera);
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, this.touch ? 2 : 1.75);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.markers.resize(this.width, this.height, this.dpr);
  }

  // ---------------------------------------------------------------- picking

  /** Ground under a client pixel: ray against the sphere, then marched against cached terrain. */
  pick(clientX: number, clientY: number): LatLon | null {
    const rect = this.dom.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;
    const origin = { x: o.x, y: o.y, z: o.z };
    const dir = normalize({ x: d.x, y: d.y, z: d.z });
    const exag = this.exag();
    const top = EARTH_RADIUS_KM + 9 * exag;
    const tSea = raySphere(origin, dir, EARTH_RADIUS_KM);
    let t0 = length(origin) <= top ? 0 : raySphere(origin, dir, top);
    if (t0 === null) return null;
    const t1 = tSea ?? t0 + 2 * Math.sqrt(Math.max(0, top * top - EARTH_RADIUS_KM * EARTH_RADIUS_KM));
    const above = (t: number): number => {
      const p = { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t };
      const ll = vecToLatLon(p);
      return length(p) - EARTH_RADIUS_KM - (this.groundKm(ll.lat, ll.lon) ?? 0);
    };
    const steps = 240;
    const step = Math.max(0.005, (t1 - t0) / steps);
    let prev = t0;
    let hit: number | null = null;
    for (let t = t0; t <= t1 + step; t += step) {
      if (above(t) <= 0) {
        let lo = prev;
        let hi = t;
        for (let k = 0; k < 18; k++) {
          const mid = (lo + hi) / 2;
          if (above(mid) <= 0) hi = mid;
          else lo = mid;
        }
        hit = hi;
        break;
      }
      prev = t;
    }
    if (hit === null) {
      if (tSea === null) return null;
      hit = tSea;
    }
    t0 = hit;
    return vecToLatLon({ x: origin.x + dir.x * t0, y: origin.y + dir.y * t0, z: origin.z + dir.z * t0 });
  }

  // ---------------------------------------------------------------- interaction

  private interacted(): void {
    this.lastInteraction = performance.now();
    this.dom.hint.classList.add('is-gone');
    if (this.flight && this.mode === 'flying' && !this.spawned) {
      // Grabbing the globe mid-flight takes over from the flight.
      this.flight = null;
      this.setMode('browsing');
    }
  }

  private tap(x: number, y: number, pointerType: string): void {
    if (this.mode !== 'browsing' && this.mode !== 'flying') return;
    this.closeResults();
    const radius = pointerType === 'mouse' ? 12 : 22;
    const m = this.markers.hitTest(x, y, radius);
    if (m) {
      this.selectMountain(m, true);
      return;
    }
    const at = this.pick(x, y);
    if (!at) return;
    this.selectSpot(at.lat, at.lon, null, false);
  }

  private hover(x: number, y: number): void {
    if (this.mode !== 'browsing') return;
    const m = this.markers.hitTest(x, y, 12);
    this.showTip(m, x, y);
    this.dom.canvas.style.cursor = m ? 'pointer' : '';
  }

  private showTip(m: Mountain | null, x: number, y: number): void {
    const tip = this.dom.tip;
    if (!m || this.mode !== 'browsing') {
      tip.hidden = true;
      return;
    }
    (tip.querySelector('.gl-tip-name') as HTMLElement).textContent = m.name;
    (tip.querySelector('.gl-tip-meta') as HTMLElement).textContent = m.region ?? describeMountain(m);
    (tip.querySelector('.gl-tip-stats') as HTMLElement).textContent = mountainStats(m);
    tip.hidden = false;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.min(this.width - w - 8, x + 16);
    const top = Math.min(this.height - h - 8, Math.max(8, y + 14));
    tip.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }

  /** Enter on the focused globe: drop in if a spot is ready, otherwise pin the ground at the centre. */
  private activateCenter(): void {
    if (this.selection?.ok) {
      this.dropIn();
      return;
    }
    const at = this.pick(this.width / 2, this.height / 2);
    if (at) this.selectSpot(at.lat, at.lon, null, false);
  }

  private selectMountain(m: Mountain, fly: boolean): void {
    if (this.mode !== 'browsing' && this.mode !== 'flying') return;
    this.showTip(null, 0, 0);
    this.selectSpot(m.lat, m.lon, m, fly);
  }

  /** Puts the pin on a spot, flies there if asked, measures the terrain around it. */
  private selectSpot(lat: number, lon: number, m: Mountain | null, fly: boolean): void {
    const token = ++this.selectionToken;
    const near = m ? null : this.nearestMountain(lat, lon, 8);
    const name = m?.name ?? (near ? `Near ${near.name}` : formatLatLon(lat, lon));
    this.selection = { lat, lon, name, mountain: m, sample: null, ok: false, token };
    this.showCard();
    // Start fetching the ride's tiles now; the player reads the card while they arrive.
    const featured = m?.kind === 'preset' ? m.id.replace(/^preset:/, '') : null;
    window.dispatchEvent(new CustomEvent('steez:prefetch', { detail: featured ? { lat, lon, id: featured } : { lat, lon } }));
    this.announce(m ? `${m.name} selected. Measuring the terrain.` : 'Pin dropped. Measuring the terrain.');
    if (fly) {
      const close = Math.min(this.pose.distance, 160);
      const to: CameraPose = { lat, lon, targetHeight: this.pose.targetHeight, distance: close, pitch: autoPitch(close), heading: this.pose.heading };
      this.setMode('flying');
      this.startFlight(to, {}, () => this.setMode('browsing'));
    }
    void this.measure(token);
  }

  private async measure(token: number): Promise<void> {
    const sel = this.selection;
    if (!sel || sel.token !== token) return;
    this.renderCard();
    try {
      const needed = tilesForRadius(sel.lat, sel.lon, DEFAULT_RADIUS_M, RELIEF_ZOOM);
      await Promise.race([
        Promise.all(needed.map((t) => this.heights.request(RELIEF_ZOOM, t.x, t.y, -10))),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15_000)),
      ]);
      if (this.selection?.token !== token) return;
      sel.sample = sampleRelief(sel.lat, sel.lon, this.heights.get);
      const verdict = judgeDrop(sel.lat, sel.sample);
      sel.ok = verdict.ok;
      this.renderCard(verdict.ok ? null : verdict.message);
      if (verdict.ok) this.announce(`${Math.round(sel.sample.vertical)} metres of vertical. Drop in is ready.`);
      else this.announce(verdict.message);
    } catch {
      if (this.selection?.token !== token) return;
      sel.ok = false;
      this.renderCard('Could not read the terrain here. Check your connection and try again.', true);
    }
  }

  /** The closest listed mountain within `maxKm`, to name a dropped pin. */
  private nearestMountain(lat: number, lon: number, maxKm: number): Mountain | null {
    let best: Mountain | null = null;
    let bestKm = maxKm;
    const here = { lat, lon };
    for (const m of this.mountains) {
      // Cheap reject before the exact distance: 1 degree of latitude is 111 km.
      if (Math.abs(m.lat - lat) * 111 > bestKm) continue;
      const km = surfaceDistanceKm(here, m);
      if (km < bestKm) {
        bestKm = km;
        best = m;
      }
    }
    return best;
  }

  private showCard(): void {
    this.dom.card.hidden = false;
    this.dom.root.classList.add('has-card');
    // Restart the entrance animation.
    this.dom.card.style.animation = 'none';
    void this.dom.card.offsetWidth;
    this.dom.card.style.animation = '';
  }

  private hideCard(): void {
    this.dom.card.hidden = true;
    this.dom.root.classList.remove('has-card');
  }

  private renderCard(problem: string | null = null, retry = false): void {
    const sel = this.selection;
    if (!sel) return;
    const d = this.dom;
    const m = sel.mountain;
    d.cardKicker.textContent = m ? [kindLabel(m.kind), countryName(m.country)].filter(Boolean).join(' · ') : 'Dropped pin';
    d.cardTitle.textContent = m ? m.name : sel.name.startsWith('Near ') ? sel.name : 'Somewhere on Earth';
    d.cardCoords.textContent = m?.region ? `${m.region} · ${formatLatLon(sel.lat, sel.lon)}` : formatLatLon(sel.lat, sel.lon);
    const s = sel.sample;
    const pending = !s && !problem;
    // A listed mountain shows its surveyed height; 30 m elevation tiles round summits down.
    const elevation = m?.elevation ?? s?.elevation ?? null;
    d.cardElevation.textContent = elevation !== null ? formatMetres(elevation) : pending ? 'Measuring' : '–';
    d.cardVertical.textContent = s ? formatMetres(s.vertical) : pending ? 'Measuring' : '–';
    d.cardElevation.classList.toggle('is-pending', !s && pending && m?.elevation == null);
    d.cardVertical.classList.toggle('is-pending', pending);
    d.cardMessage.textContent = problem ?? (s ? `Highest ground within 3 km: ${formatMetres(s.max)}.` : '');
    d.cardMessage.classList.toggle('is-bad', problem !== null);
    d.cardDrop.hidden = problem !== null;
    d.cardDrop.disabled = !sel.ok;
    d.cardDrop.textContent = sel.ok ? `Drop in` : pending ? 'Measuring the terrain…' : 'Drop in';
    d.cardRetry.hidden = !retry;
  }

  private dropIn(): void {
    const sel = this.selection;
    if (!sel?.ok || (this.mode !== 'browsing' && this.mode !== 'flying')) return;
    const sample = sel.sample;
    const exagEnd = exaggeration(DROP_DISTANCE_KM);
    const targetHeight = ((sample?.elevation ?? 0) / 1000) * exagEnd;
    const to: CameraPose = { lat: sel.lat, lon: sel.lon, targetHeight, distance: DROP_DISTANCE_KM, pitch: DROP_PITCH, heading: this.pose.heading };
    this.hideCard();
    this.closeResults();
    this.showTip(null, 0, 0);
    this.setMode('dropping');
    this.prefetchAround(sel.lat, sel.lon);
    // Imagery and relief for the last frame of the flight, so it lands sharp.
    this.tiles.prefetch(poseToCamera(to).position, (FOV_DEG * Math.PI) / 180, this.height * this.dpr, this.width / this.height);
    this.announce(`${droppingInto(sel.name)}.`);
    this.startFlight(to, { monotonic: true, msPerUnit: 700, minMs: 1600, maxMs: 6000 }, () => this.spawn(sel));
  }

  private spawn(sel: Selection): void {
    this.setMode('holding');
    this.holdStart = performance.now();
    const id = sel.mountain?.kind === 'preset' ? sel.mountain.id.replace(/^preset:/, '') : null;
    this.spawned = id ? { lat: sel.lat, lon: sel.lon, name: sel.name, id } : { lat: sel.lat, lon: sel.lon, name: sel.name };
    this.showStatus(droppingInto(sel.name), 'Building the mountain from elevation data.', false);
    window.dispatchEvent(new CustomEvent<SpawnDetail>('steez:spawn', { detail: this.spawned }));
    window.clearTimeout(this.rideTimer);
    this.rideTimer = window.setTimeout(() => this.stalled(), RIDE_READY_TIMEOUT_MS);
  }

  private stalled(): void {
    if (this.mode !== 'holding' || !this.spawned) return;
    this.setMode('stalled');
    this.showStatus(`Still building ${inSentence(this.spawned.name)}`, 'The elevation tiles are taking longer than usual. You can try again, or pick another spot.', true);
    this.dom.statusRetry.focus();
  }

  private retrySpawn(): void {
    if (!this.spawned) return;
    this.setMode('holding');
    this.showStatus(droppingInto(this.spawned.name), 'Trying again.', false);
    window.dispatchEvent(new CustomEvent<SpawnDetail>('steez:spawn', { detail: this.spawned }));
    window.clearTimeout(this.rideTimer);
    this.rideTimer = window.setTimeout(() => this.stalled(), RIDE_READY_TIMEOUT_MS);
  }

  private backToGlobe(): void {
    window.clearTimeout(this.rideTimer);
    this.spawned = null;
    this.hideStatus();
    this.setMode('flying');
    const d = 260;
    this.startFlight({ ...this.currentPose(), distance: d, pitch: autoPitch(d) }, { monotonic: true }, () => {
      this.setMode('browsing');
      if (this.selection) {
        this.showCard();
        this.renderCard();
      }
    });
    this.dom.canvas.focus({ preventScroll: true });
  }

  private showStatus(title: string, text: string, stalled: boolean): void {
    const d = this.dom;
    d.status.hidden = false;
    d.status.classList.toggle('is-stalled', stalled);
    d.statusTitle.textContent = title;
    d.statusText.textContent = text;
    d.statusActions.hidden = !stalled;
  }

  private hideStatus(): void {
    this.dom.status.hidden = true;
  }

  private prefetchAround(lat: number, lon: number): void {
    // Elevation for the final view, so the hold frame has relief straight away.
    for (const z of [8, 10, 11, 12]) {
      for (const t of tilesForRadius(lat, lon, 4000, z)) this.heights.want(z, t.x, t.y, -5);
    }
  }

  private updatePin(f: { camera: THREE.PerspectiveCamera; width: number; height: number; exag: number }): void {
    const sel = this.selection;
    const pin = this.dom.pin;
    if (!sel || this.mode === 'leaving' || this.mode === 'holding' || this.mode === 'stalled' || this.mode === 'dropping') {
      pin.hidden = true;
      return;
    }
    const h = sel.sample?.elevation ?? sel.mountain?.elevation ?? 0;
    const at = this.markers.project(sel.lat, sel.lon, h, { ...f, altitudeKm: 0, opacity: 1, compact: false });
    if (!at) {
      pin.hidden = true;
      return;
    }
    if (pin.hidden) {
      pin.hidden = false;
      // Replay the drop animation for a new pin.
      const svg = pin.querySelector('svg');
      if (svg) {
        svg.style.animation = 'none';
        void (svg as unknown as HTMLElement).getBoundingClientRect();
        svg.style.animation = '';
      }
    }
    pin.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`;
  }

  private announce(text: string): void {
    this.dom.announcer.textContent = text;
  }

  // ---------------------------------------------------------------- search

  private wireUi(): void {
    const d = this.dom;
    const on = <T extends EventTarget>(el: T, type: string, fn: (e: Event) => void): void => {
      el.addEventListener(type, fn);
      this.cleanup.push(() => el.removeEventListener(type, fn));
    };
    on(d.searchInput, 'input', () => this.runSearch());
    on(d.searchInput, 'focus', () => {
      if (d.searchInput.value) this.runSearch();
    });
    on(d.searchInput, 'keydown', (e) => this.searchKey(e as KeyboardEvent));
    on(d.searchForm, 'submit', (e) => {
      e.preventDefault();
      void this.submitSearch();
    });
    on(d.results, 'pointerdown', (e) => e.preventDefault());
    on(d.results, 'click', (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>('.gl-result');
      if (li) this.pickResult(Number(li.dataset['index']));
    });
    on(d.back, 'click', () => this.leaveWithoutRide());
    const creditsToggle = d.credits.querySelector<HTMLButtonElement>('.gl-credits-toggle');
    if (creditsToggle) {
      on(creditsToggle, 'click', () => {
        const open = d.credits.classList.toggle('is-open');
        creditsToggle.setAttribute('aria-expanded', String(open));
      });
    }
    on(d.cardClose, 'click', () => {
      this.selection = null;
      this.hideCard();
      this.dom.canvas.focus({ preventScroll: true });
    });
    on(d.cardDrop, 'click', () => this.dropIn());
    on(d.cardRetry, 'click', () => {
      if (this.selection) void this.measure(this.selection.token);
    });
    on(d.statusRetry, 'click', () => this.retrySpawn());
    on(d.statusBack, 'click', () => this.backToGlobe());
    // Keys inside the globe never reach the game's window listeners.
    on(d.root, 'keydown', (e) => {
      const k = e as KeyboardEvent;
      if (k.key === 'Escape') {
        if (!d.results.hidden) this.closeResults();
        else if (!d.card.hidden) {
          this.selection = null;
          this.hideCard();
          d.canvas.focus({ preventScroll: true });
        }
        k.preventDefault();
      }
      k.stopPropagation();
    });
    on(d.root, 'keyup', (e) => e.stopPropagation());
    on(document, 'pointerdown', (e) => {
      if (!d.searchForm.contains(e.target as Node)) this.closeResults();
    });
  }

  private leaveWithoutRide(): void {
    this.close();
    window.dispatchEvent(new CustomEvent('steez:globe-closed'));
  }

  private runSearch(): void {
    const q = this.dom.searchInput.value;
    this.results = searchMountains(q, this.mountains, 8).map((h) => h.mountain);
    this.activeResult = this.results.length ? 0 : -1;
    this.renderResults(q.trim() ? null : '');
  }

  private renderResults(note: string | null): void {
    const d = this.dom;
    d.results.replaceChildren();
    this.results.forEach((r, i) => {
      const li = document.createElement('li');
      li.className = 'gl-result';
      li.id = `gl-result-${i}`;
      li.setAttribute('role', 'option');
      li.dataset['index'] = String(i);
      li.setAttribute('aria-selected', String(i === this.activeResult));
      const icon = document.createElement('span');
      icon.className = 'gl-result-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = resultIcon('kind' in r ? r.kind : 'place');
      const text = document.createElement('span');
      text.style.minWidth = '0';
      const name = document.createElement('span');
      name.className = 'gl-result-name';
      name.textContent = r.name;
      const meta = document.createElement('span');
      meta.className = 'gl-result-meta';
      meta.textContent = 'kind' in r ? (r.region ?? describeMountain(r)) : r.detail || 'Place from OpenStreetMap';
      text.append(name, meta);
      const elev = document.createElement('span');
      elev.className = 'gl-result-elev';
      elev.textContent = 'kind' in r && r.elevation !== null ? formatMetres(r.elevation) : '';
      li.append(icon, text, elev);
      d.results.append(li);
    });
    const q = d.searchInput.value.trim();
    const open = this.results.length > 0;
    d.results.hidden = !open;
    d.searchInput.setAttribute('aria-expanded', String(open));
    if (this.activeResult >= 0) d.searchInput.setAttribute('aria-activedescendant', `gl-result-${this.activeResult}`);
    else d.searchInput.removeAttribute('aria-activedescendant');
    const message = note ?? (q && !open ? `No mountain called “${q}” in the list. Press Enter to search places on OpenStreetMap.` : '');
    d.resultsNote.hidden = !message;
    d.resultsNote.textContent = message;
  }

  private closeResults(): void {
    this.dom.results.hidden = true;
    this.dom.resultsNote.hidden = true;
    this.dom.searchInput.setAttribute('aria-expanded', 'false');
  }

  private searchKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!this.results.length) return;
      e.preventDefault();
      const n = this.results.length;
      this.activeResult = (this.activeResult + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      this.renderResults(null);
    } else if (e.key === 'Escape') {
      if (!this.dom.results.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.closeResults();
      } else if (this.dom.searchInput.value) {
        e.preventDefault();
        e.stopPropagation();
        this.dom.searchInput.value = '';
      }
    }
  }

  private async submitSearch(): Promise<void> {
    const q = this.dom.searchInput.value.trim();
    if (!q) return;
    if (this.results.length && this.activeResult >= 0) {
      this.pickResult(this.activeResult);
      return;
    }
    // Nothing local: one place lookup, on Enter only.
    this.dom.resultsNote.hidden = false;
    this.dom.resultsNote.textContent = `Searching places for “${q}”…`;
    try {
      const places = await this.places.search(q);
      if (this.dom.searchInput.value.trim() !== q) return;
      this.results = places;
      this.activeResult = places.length ? 0 : -1;
      const note = document.createElement('span');
      this.renderResults(places.length ? '' : `No places found for “${q}”.`);
      if (places.length) {
        this.dom.resultsNote.hidden = false;
        this.dom.resultsNote.replaceChildren(note);
        note.innerHTML =
          'Places from <a href="https://nominatim.openstreetmap.org" target="_blank" rel="noopener">Nominatim</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.';
      }
    } catch {
      this.dom.resultsNote.textContent = 'Place search is unavailable right now. Try a mountain name, or click the globe to drop a pin.';
    }
  }

  private pickResult(i: number): void {
    const r = this.results[i];
    if (!r) return;
    this.closeResults();
    this.dom.searchInput.value = r.name;
    this.dom.searchInput.blur();
    if ('kind' in r) this.selectMountain(r, true);
    else this.selectSpot(r.lat, r.lon, null, true);
    this.dom.canvas.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- test hooks

  debug(): Record<string, unknown> {
    const alt = this.camera.position.length() - EARTH_RADIUS_KM;
    const slice = this.frameTimes.slice(-240);
    const sorted = [...slice].sort((a, b) => a - b);
    return {
      mode: this.mode,
      lat: this.pose.lat,
      lon: this.pose.lon,
      distance: this.pose.distance,
      altitudeKm: alt,
      pitch: this.pitch(),
      tiles: this.tiles.selected.length,
      maxZoom: this.tiles.selected.reduce((z, t) => Math.max(z, t.z), 0),
      settled: this.tiles.settled,
      imageryReady: this.tiles.readyImagery,
      imageryFailures: this.tiles.imageryFailures,
      mountains: this.mountains.length,
      selection: this.selection ? { name: this.selection.name, lat: this.selection.lat, lon: this.selection.lon, ok: this.selection.ok, vertical: this.selection.sample?.vertical ?? null } : null,
      frameAvgMs: slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length),
      frameP95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      frames: slice.length,
      triangles: this.renderer.info.render.triangles,
      calls: this.renderer.info.render.calls,
    };
  }

  /** Screen position of a lat/lon on the current frame, for tests. */
  screenOf(lat: number, lon: number): { x: number; y: number } | null {
    const p = latLonToVec(lat, lon, EARTH_RADIUS_KM + (this.groundKm(lat, lon) ?? 0));
    const v = new THREE.Vector3(p.x, p.y, p.z).project(this.camera);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * this.width, y: (-v.y * 0.5 + 0.5) * this.height };
  }

  /** Name of the marker under a client point (touch-sized radius), for tests. */
  markerAt(x: number, y: number): string | null {
    return this.markers.hitTest(x, y, 22)?.name ?? null;
  }

  /** Jumps the camera (tests and stills). */
  lookAt(lat: number, lon: number, distanceKm: number, heading = 0): void {
    this.flight = null;
    this.setMode('browsing');
    Object.assign(this.pose, { lat, lon, distance: distanceKm, heading, pitchOffset: 0 });
    this.lastInteraction = performance.now();
  }
}

/** A spot name inside a sentence: "Near X" becomes "near X". */
function inSentence(name: string): string {
  return name.startsWith('Near ') ? `near ${name.slice(5)}` : name;
}

function droppingInto(name: string): string {
  return name.startsWith('Near ') ? `Dropping in ${inSentence(name)}` : `Dropping into ${name}`;
}

function resultIcon(kind: string): string {
  switch (kind) {
    case 'preset':
      return '<svg viewBox="0 0 22 22"><circle cx="11" cy="11" r="6.5" fill="rgba(255,138,87,.25)" stroke="#ff8a57" stroke-width="2"/><circle cx="11" cy="11" r="2.2" fill="#fff4ee"/></svg>';
    case 'ski':
    case 'town':
      return '<svg viewBox="0 0 22 22"><path d="M11 5.5 16.5 11 11 16.5 5.5 11Z" fill="#ffc3a6"/></svg>';
    case 'place':
      return '<svg viewBox="0 0 22 22"><path d="M11 3.5c-3 0-5.5 2.4-5.5 5.4 0 3.8 4.6 8.9 5.1 9.5a.5.5 0 0 0 .8 0c.5-.6 5.1-5.7 5.1-9.5 0-3-2.5-5.4-5.5-5.4Z" fill="none" stroke="#e6edf6" stroke-width="1.6"/><circle cx="11" cy="9" r="2" fill="#e6edf6"/></svg>';
    default:
      return '<svg viewBox="0 0 22 22"><path d="M11 5 17 16H5Z" fill="#eef3fa"/></svg>';
  }
}

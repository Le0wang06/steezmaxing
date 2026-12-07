// steezmaxing entry point: menu, loading and error states, the frame loop.
//
// URL parameters (optional): ?peak=<preset id> or ?lat=..&lon=.. starts a ride
// straight away; ?autopilot=1 lets the deterministic autopilot ride (demos and
// the recorded run).

import './styles.css';
import { PEAKS, findPeak } from './config/peaks.ts';
import { Game } from './game/game.ts';
import { KeyboardInput } from './game/input.ts';
import { bindQuality, qualityController } from './render/quality.ts';
import { World } from './render/world.ts';
import { loadTerrain, type LoadProgress } from './terrain/loadTiles.ts';
import { findStart, findSummit } from './terrain/startPoint.ts';
import { validateLonLat } from './terrain/terrainSpec.ts';
import { Hud } from './ui/hud.ts';

type AppState = 'menu' | 'loading' | 'error' | 'playing' | 'paused';

interface RideTarget {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const canvas = el<HTMLCanvasElement>('view');
const menu = el<HTMLElement>('menu');
const resumeButton = el<HTMLButtonElement>('resume');
const peakList = el<HTMLUListElement>('peaks');
const spotForm = el<HTMLFormElement>('spot-form');
const spotLat = el<HTMLInputElement>('spot-lat');
const spotLon = el<HTMLInputElement>('spot-lon');
const spotError = el<HTMLElement>('spot-error');
const status = el<HTMLElement>('status');
const statusTitle = el<HTMLElement>('status-title');
const statusText = el<HTMLElement>('status-text');
const statusBar = el<HTMLElement>('status-bar');
const statusFill = el<HTMLElement>('status-bar-fill');
const statusActions = el<HTMLElement>('status-actions');
const statusRetry = el<HTMLButtonElement>('status-retry');
const statusBack = el<HTMLButtonElement>('status-back');

const params = new URLSearchParams(window.location.search);
const autopilot = params.get('autopilot') === '1';

const world = new World(canvas);
bindQuality({
  applyQuality: (q) => world.applyQuality(q),
  isRiding: () => state === 'playing' && !frozenView,
  rendererName: () => {
    const gl = world.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  },
});
const hud = new Hud();
let game: Game | null = null;
let state: AppState = 'menu';
let lastTarget: RideTarget | null = null;
let loadAbort: AbortController | null = null;
const frameTimes: number[] = [];
/** Debug/stills: a fixed camera that the game loop leaves alone while set. */
let frozenView: { pos: [number, number, number]; target: [number, number, number] } | null = null;

const keyboard = new KeyboardInput(window, (action) => {
  if (action === 'restart' && state === 'playing') game?.restart();
  if (action === 'menu') {
    if (state === 'playing') setState('paused');
    else if (state === 'paused' || (state === 'menu' && game)) setState('playing');
    else if (state === 'loading' || state === 'error') cancelLoad();
  }
});

function setState(next: AppState, focusMenu = true): void {
  state = next;
  document.body.dataset['state'] = next;
  menu.hidden = !(next === 'menu' || next === 'paused');
  status.hidden = !(next === 'loading' || next === 'error');
  hud.show(next === 'playing' || next === 'paused');
  keyboard.setEnabled(next === 'playing');
  resumeButton.hidden = !game;
  if (!menu.hidden && focusMenu) {
    const first = game ? resumeButton : peakList.querySelector('button');
    first?.focus({ preventScroll: true });
  }
}

function showProgress(target: RideTarget, p: LoadProgress): void {
  statusTitle.textContent = `Building ${target.name}`;
  statusText.textContent = `Elevation tiles ${p.loaded} of ${p.total}`;
  const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
  statusFill.style.width = `${pct}%`;
  statusBar.setAttribute('aria-valuenow', String(pct));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function startRide(target: RideTarget): Promise<void> {
  loadAbort?.abort();
  const abort = new AbortController();
  loadAbort = abort;
  lastTarget = target;
  statusActions.hidden = true;
  statusBar.hidden = false;
  showProgress(target, { loaded: 0, total: 0 });
  setState('loading');
  try {
    const terrain = await loadTerrain(target.lon, target.lat, (p) => showProgress(target, p), abort.signal);
    if (abort.signal.aborted) return;
    statusText.textContent = 'Shaping the mountain';
    await nextFrame();
    if (abort.signal.aborted) return;
    const summit = findSummit(terrain.near, terrain.layout.spotX, terrain.layout.spotZ, 300);
    const start = findStart(terrain.near, summit);
    game?.dispose();
    game = null;
    const spot = await world.setTerrain(
      terrain,
      start,
      (done, total) => {
        statusText.textContent = `Shaping the mountain ${done} of ${total}`;
      },
      abort.signal,
    );
    if (abort.signal.aborted) return;
    game = new Game(world, spot, start, hud, keyboard, autopilot);
    // Compile shaders and upload buffers now rather than on the first ridden frame.
    world.renderer.compile(world.scene, world.camera);
    setState('playing');
  } catch (err) {
    if (abort.signal.aborted) return;
    const message = err instanceof Error ? err.message : String(err);
    statusTitle.textContent = `Could not build ${target.name}`;
    statusText.textContent = `${message} Check your connection and try again.`;
    statusBar.hidden = true;
    statusActions.hidden = false;
    setState('error');
    statusRetry.focus();
  }
}

function cancelLoad(): void {
  loadAbort?.abort();
  loadAbort = null;
  setState(game ? 'paused' : 'menu');
}

// Menu: presets.
for (const peak of PEAKS) {
  const li = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'peak';
  button.dataset['peak'] = peak.id;
  const name = document.createElement('span');
  name.className = 'peak-name';
  name.textContent = peak.name;
  const height = document.createElement('span');
  height.className = 'peak-height';
  height.textContent = `${peak.summitM.toLocaleString('en-US')} m`;
  const region = document.createElement('span');
  region.className = 'peak-region';
  region.textContent = peak.region;
  button.append(name, height, region);
  button.addEventListener('click', () => void startRide({ name: peak.name, lon: peak.lon, lat: peak.lat }));
  li.append(button);
  peakList.append(li);
}

// Menu: any spot.
function parseCoord(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  return cleaned === '' ? Number.NaN : Number(cleaned);
}

spotForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const lat = parseCoord(spotLat.value);
  const lon = parseCoord(spotLon.value);
  const problem = validateLonLat(lon, lat);
  spotLat.setAttribute('aria-invalid', String(!Number.isFinite(lat) || Math.abs(lat) > 84));
  spotLon.setAttribute('aria-invalid', String(!Number.isFinite(lon) || Math.abs(lon) > 180));
  if (problem) {
    spotError.textContent = `${problem} Example: 46.5582, 8.5612.`;
    return;
  }
  spotError.textContent = '';
  void startRide({ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lon, lat });
});

resumeButton.addEventListener('click', () => setState('playing'));
statusRetry.addEventListener('click', () => {
  if (lastTarget) void startRide(lastTarget);
});
statusBack.addEventListener('click', () => cancelLoad());

if (window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
  el<HTMLElement>('touch-note').hidden = false;
}

// Rendering.
function resize(): void {
  world.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();
world.camera.position.set(0, 2000, 0);
world.camera.lookAt(1000, 2100, 1000);

let lastTime: number | null = null;
function loop(time: number): void {
  const elapsed = lastTime === null ? 1 / 60 : (time - lastTime) / 1000;
  lastTime = time;
  frameTimes.push(elapsed * 1000);
  if (frameTimes.length > 600) frameTimes.shift();
  qualityController.frame(time);
  if (game && state === 'playing' && !frozenView) game.frame(elapsed);
  if (frozenView) {
    world.camera.position.set(...frozenView.pos);
    world.camera.lookAt(...frozenView.target);
  }
  world.render();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Test and debug hook (read-only views, plus starting a preset).
declare global {
  interface Window {
    __steez?: unknown;
  }
}
window.__steez = {
  state: () => state,
  frameStats: (last = 240) => {
    const slice = frameTimes.slice(-last);
    const avg = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
    const sorted = [...slice].sort((a, b) => a - b);
    return { frames: slice.length, avgMs: avg, p95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0 };
  },
  rider: () => {
    if (!game) return null;
    const r = game.sim.rider;
    return {
      x: r.pos.x,
      y: r.pos.y,
      z: r.pos.z,
      mode: r.mode,
      speedKmh: game.sim.speed * 3.6,
      drop: game.sim.drop,
      score: game.sim.scorer.score,
      time: r.time,
      phase: game.autopilot?.currentPhase ?? null,
    };
  },
  terrain: () => {
    const spot = world.loaded;
    if (!spot) return null;
    const { min, max } = spot.terrain.near.minMax();
    return { min, max, spacing: spot.terrain.near.spacing, ...world.stats() };
  },
  /** Renders `frames` frames back to back, forcing the GPU to finish each one; average ms per frame. */
  benchRender: (frames = 60) => {
    const gl = world.renderer.getContext();
    const pixel = new Uint8Array(4);
    const t0 = performance.now();
    for (let k = 0; k < frames; k++) {
      world.render();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    }
    return (performance.now() - t0) / frames;
  },
  /** Stills and debugging: the start spot with its fall line, ground height, and a fixed camera. */
  start: () => {
    if (!game) return null;
    const s = game.sim.start;
    return { x: s.x, y: s.y, z: s.z, heading: s.heading, fallLine: s.fallLine.points.map((p) => [p.x, p.y, p.z]) };
  },
  nearestTree: (x: number, z: number) => world.nearestTree(x, z),
  quality: () => qualityController.describe(),
  stream: () => world.stats(),
  /** Press scripted tracks into the snow (tests and stills). */
  stampTrail: (s: { x: number; z: number; dirX: number; dirZ: number; width: number; depth: number }) => world.trails.stamp(s),
  followTrail: (x: number, z: number) => world.trails.follow(x, z),
  clearTrails: () => world.trails.clear(),
  // The streamed window follows the camera even while a fixed view freezes the ride.
  heightAt: (x: number, z: number) => (world.physicsHeightmap() ?? game?.sim.near)?.heightAt(x, z) ?? null,
  view: (pos: [number, number, number] | null, target?: [number, number, number]) => {
    frozenView = pos && target ? { pos, target } : null;
  },
  gl: () => {
    const gl = world.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
      vendor: ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR)),
      triangles: world.renderer.info.render.triangles,
      calls: world.renderer.info.render.calls,
    };
  },
};

// Start state (no focus ring on first paint for mouse users), or straight into a ride from the URL.
setState('menu', false);
const presetParam = params.get('peak');
const latParam = params.get('lat');
const lonParam = params.get('lon');
if (presetParam) {
  const peak = findPeak(presetParam);
  if (peak) void startRide({ name: peak.name, lon: peak.lon, lat: peak.lat });
} else if (latParam !== null && lonParam !== null) {
  const lat = parseCoord(latParam);
  const lon = parseCoord(lonParam);
  if (!validateLonLat(lon, lat)) void startRide({ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lon, lat });
}

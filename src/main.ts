// steezmaxing entry point: menu, loading and error states, pause, results,
// settings, the input devices and the frame loop.
//
// URL parameters (optional): ?peak=<preset id> or ?lat=..&lon=.. starts a ride
// straight away; ?mode=free picks free ride for that start; ?autopilot=1 lets
// the deterministic autopilot ride (demos and the recorded run).

import './styles.css';
import { AudioEngine } from './audio/audio.ts';
import { PEAKS, findPeak } from './config/peaks.ts';
import { buildCourse } from './game/course.ts';
import { Controls, type PadAction } from './game/devices.ts';
import { Game } from './game/game.ts';
import { KeyboardInput } from './game/input.ts';
import { BestsStore, bestsKey, browserStorage, mountainKey } from './game/records.ts';
import type { RunMode } from './game/run.ts';
import { Session, type Finished } from './game/session.ts';
import { announceDiscipline, announceQuality, SettingsStore, type Settings } from './game/settings.ts';
import { World } from './render/world.ts';
import { loadRiderAsset } from './render/riderAsset.ts';
import { loadTerrain, type LoadProgress } from './terrain/loadTiles.ts';
import { findStart, findSummit } from './terrain/startPoint.ts';
import { validateLonLat } from './terrain/terrainSpec.ts';
import { moveFocus, trapTab } from './ui/focus.ts';
import { Hud } from './ui/hud.ts';
import { Onboarding } from './ui/onboarding.ts';
import { fillCardBest, ResultsScreen, SettingsPanel } from './ui/screens.ts';
import { isTouchDevice, TouchControls } from './ui/touch.ts';

type AppState = 'menu' | 'loading' | 'error' | 'playing' | 'paused' | 'results';

interface RideTarget {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly presetId?: string;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const canvas = el<HTMLCanvasElement>('view');
const menu = el<HTMLElement>('menu');
const pause = el<HTMLElement>('pause');
const results = el<HTMLElement>('results');
const rotate = el<HTMLElement>('rotate');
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

const storage = browserStorage();
const settings = new SettingsStore(storage);
const bests = new BestsStore(storage);
const world = new World(canvas);
// Fetch the rider while the menu is up; startRide awaits the same promise.
loadRiderAsset().catch(() => undefined);
const hud = new Hud();
const audio = new AudioEngine();
const onboarding = new Onboarding(storage, el<HTMLElement>('hud-hints'));
const resultsScreen = new ResultsScreen();
const settingsPanel = new SettingsPanel(settings, () => audio.play('click'));
const touchMode = isTouchDevice();
let game: Game | null = null;
let session: Session | null = null;
let state: AppState = 'menu';
let lastTarget: RideTarget | null = null;
let loadAbort: AbortController | null = null;
const frameTimes: number[] = [];

const disciplineInputs = [...menu.querySelectorAll<HTMLInputElement>('input[name="discipline"]')];

const keyboard = new KeyboardInput(window, (action) => {
  if (action === 'restart' && state === 'playing') restartRun();
  if (action === 'menu') back();
});
const controls = new Controls(keyboard);
const touch = touchMode ? new TouchControls(() => togglePause()) : null;
controls.setTouch(touch);
if (touchMode) {
  document.body.dataset['touch'] = 'true';
  controls.noteDevice('touch');
}
controls.onDeviceChange((d) => onboarding.setDevice(d));

function applySettings(s: Settings, previous: Settings | null): void {
  audio.setVolume(s.volume, s.muted);
  controls.invertSteer = s.invertSteer;
  session?.setShowFps(s.showFps);
  if (!previous || previous.quality !== s.quality) announceQuality(s.quality);
  if (!previous || previous.discipline !== s.discipline) announceDiscipline(s.discipline);
  for (const input of disciplineInputs) input.checked = input.value === s.discipline;
  if (previous && previous.discipline !== s.discipline) refreshCards();
}
settings.subscribe(applySettings);
applySettings(settings.current, null);

/** The dialog on top, for focus trapping and gamepad navigation. */
function topOverlay(): HTMLElement | null {
  if (settingsPanel.open) return settingsPanel.root;
  if (!results.hidden) return results;
  if (!pause.hidden) return pause;
  if (!status.hidden) return status;
  if (!menu.hidden) return menu;
  return null;
}

function portraitBlocked(): boolean {
  return touchMode && window.matchMedia('(orientation: portrait)').matches;
}

function setState(next: AppState, focus = true): void {
  state = next;
  document.body.dataset['state'] = next;
  menu.hidden = next !== 'menu';
  pause.hidden = next !== 'paused';
  results.hidden = next !== 'results';
  status.hidden = !(next === 'loading' || next === 'error');
  hud.show(next === 'playing' || next === 'paused');
  keyboard.setEnabled(next === 'playing');
  touch?.show(next === 'playing');
  audio.setActive(next === 'playing');
  if (next !== 'playing' && next !== 'paused') settingsPanel.close();
  updateRotate();
  if (next === 'menu') refreshCards();
  if (!focus) return;
  if (next === 'menu') peakList.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  if (next === 'paused') el<HTMLButtonElement>('pause-resume').focus({ preventScroll: true });
  if (next === 'results') el<HTMLButtonElement>('results-again').focus({ preventScroll: true });
}

function updateRotate(): void {
  rotate.hidden = !(state === 'playing' && portraitBlocked());
}

function togglePause(): void {
  if (state === 'playing') setState('paused');
  else if (state === 'paused') setState('playing');
}

function restartRun(): void {
  if (!session) return;
  session.restart();
  if (state !== 'playing') setState('playing');
}

function quitToMenu(): void {
  session?.dispose();
  session = null;
  game?.dispose();
  game = null;
  setState('menu');
}

/** Esc, B on a gamepad, or the back gesture: one step back out of whatever is open. */
function back(): void {
  if (settingsPanel.open) {
    settingsPanel.close();
    return;
  }
  if (state === 'playing' || state === 'paused') togglePause();
  else if (state === 'results') quitToMenu();
  else if (state === 'loading' || state === 'error') cancelLoad();
}

function openSettings(): void {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  settingsPanel.show(() => opener?.focus({ preventScroll: true }));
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

function chosenMode(): RunMode {
  return settings.current.mode;
}

async function startRide(target: RideTarget, mode: RunMode = chosenMode()): Promise<void> {
  audio.unlock();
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
    const rider = await loadRiderAsset();
    if (abort.signal.aborted) return;
    session?.dispose();
    session = null;
    game?.dispose();
    game = null;
    const spot = world.setTerrain(terrain);
    game = new Game(world, spot, start, hud, controls, autopilot, rider);
    const course = mode === 'race' ? buildCourse(start.fallLine.points, { blocked: (x, z, r) => spot.treeIndex.hits(x, z, r) }) : null;
    const discipline = settings.current.discipline;
    // The rider picks the discipline up from this event; send it before the first step.
    announceDiscipline(discipline);
    session = new Session(
      { world, game, hud, audio, controls, onboarding, storage, autopilot, onFinish: showResults },
      { key: mountainKey(target), name: target.name, discipline },
      mode,
      course,
    );
    session.setShowFps(settings.current.showFps);
    // Compile shaders and upload buffers now rather than on the first ridden frame.
    world.renderer.compile(world.scene, world.camera);
    setState('playing');
    window.dispatchEvent(new CustomEvent('steez:ride-ready', { detail: { lat: target.lat, lon: target.lon, name: target.name } }));
    if (mode === 'race' && !course) hud.showBanner('no-course', 'Too flat here for a race course. Free ride instead.', 'info', 6);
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
  setState('menu');
}

function showResults(f: Finished): void {
  resultsScreen.fill(f);
  setState('results');
}

// Menu: mode.
const modeInputs = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')];
for (const input of modeInputs) {
  input.checked = input.value === settings.current.mode;
  input.addEventListener('change', () => {
    if (input.checked) settings.update({ mode: input.value === 'free' ? 'free' : 'race' });
    refreshCards();
  });
}

// Menu: presets, with each mountain's best and a number key.
const cardBests = new Map<string, HTMLElement>();
PEAKS.forEach((peak, i) => {
  const li = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'peak';
  button.dataset['peak'] = peak.id;
  const name = document.createElement('span');
  name.className = 'peak-name';
  name.textContent = peak.name;
  const key = document.createElement('kbd');
  key.className = 'peak-key';
  key.textContent = String(i + 1);
  key.setAttribute('aria-hidden', 'true');
  const height = document.createElement('span');
  height.className = 'peak-height';
  height.textContent = `${peak.summitM.toLocaleString('en-US')} m`;
  const region = document.createElement('span');
  region.className = 'peak-region';
  region.textContent = peak.region;
  const best = document.createElement('span');
  best.className = 'peak-best';
  cardBests.set(peak.id, best);
  button.append(name, height, key, region, best);
  button.addEventListener('click', () => void startRide({ name: peak.name, lon: peak.lon, lat: peak.lat, presetId: peak.id }));
  li.append(button);
  peakList.append(li);
});

function refreshCards(): void {
  for (const [id, node] of cardBests) fillCardBest(node, bests.get(bestsKey(id, settings.current.discipline)), settings.current.mode);
}

// Menu: snowboard or ski.
for (const input of disciplineInputs) {
  input.addEventListener('change', () => {
    if (input.checked) settings.update({ discipline: input.value === 'ski' ? 'ski' : 'snowboard' });
  });
}

// The globe (src/globe/*, built separately) talks to the game through window events:
// steez:open-globe opens it (with the loaded mountain's position, if any), steez:spawn
// asks for a ride at a spot it picked, steez:ride-ready tells it the ride has started.
function openGlobe(): void {
  const detail = game && lastTarget ? { lat: lastTarget.lat, lon: lastTarget.lon } : {};
  window.dispatchEvent(new CustomEvent('steez:open-globe', { detail }));
}

window.addEventListener('steez:spawn', (e) => {
  const d: unknown = (e as CustomEvent<unknown>).detail;
  if (typeof d !== 'object' || d === null) return;
  const { lat, lon, name } = d as { lat?: unknown; lon?: unknown; name?: unknown };
  if (typeof lat !== 'number' || typeof lon !== 'number' || validateLonLat(lon, lat)) return;
  const label = typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 60) : `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  void startRide({ name: label, lon, lat });
});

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

statusRetry.addEventListener('click', () => {
  if (lastTarget) void startRide(lastTarget);
});
statusBack.addEventListener('click', () => cancelLoad());
el<HTMLButtonElement>('menu-settings').addEventListener('click', () => openSettings());
el<HTMLButtonElement>('pause-resume').addEventListener('click', () => setState('playing'));
el<HTMLButtonElement>('pause-restart').addEventListener('click', () => restartRun());
el<HTMLButtonElement>('pause-settings').addEventListener('click', () => openSettings());
el<HTMLButtonElement>('menu-globe').addEventListener('click', () => openGlobe());
el<HTMLButtonElement>('pause-globe').addEventListener('click', () => openGlobe());
el<HTMLButtonElement>('pause-quit').addEventListener('click', () => quitToMenu());
el<HTMLButtonElement>('results-again').addEventListener('click', () => restartRun());
el<HTMLButtonElement>('results-menu').addEventListener('click', () => quitToMenu());

// Soft clicks on every button (sound starts with the first gesture).
document.addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('.btn, .peak, .mode-option, .segmented')) audio.play('click');
});

// Keys the rider input does not own: P pause, Enter to ride again, R outside a run, 1-5 on the menu, Tab inside dialogs.
window.addEventListener('keydown', (e) => {
  const overlay = topOverlay();
  if (overlay && overlay !== status) trapTab(overlay, e);
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = e.target instanceof HTMLInputElement && (e.target.type === 'text' || e.target.inputMode === 'decimal');
  if (e.code === 'KeyP' && (state === 'playing' || state === 'paused') && !settingsPanel.open) {
    e.preventDefault();
    togglePause();
  } else if (e.code === 'KeyR' && (state === 'paused' || state === 'results') && !settingsPanel.open) {
    e.preventDefault();
    restartRun();
  } else if ((e.code === 'Enter' || e.code === 'NumpadEnter') && state === 'results' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    restartRun();
  } else if (state === 'menu' && !typing && !settingsPanel.open && /^Digit[1-9]$/.test(e.code)) {
    const peak = PEAKS[Number(e.code.slice(5)) - 1];
    if (peak) {
      e.preventDefault();
      void startRide({ name: peak.name, lon: peak.lon, lat: peak.lat, presetId: peak.id });
    }
  }
});

controls.onPadAction((a: PadAction) => {
  if (a === 'pause') {
    if (state === 'results') restartRun();
    else togglePause();
  } else if (a === 'restart') {
    if (state === 'playing' || state === 'paused' || state === 'results') restartRun();
  } else if (a === 'back') {
    back();
  } else if (a === 'confirm') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && topOverlay()?.contains(active)) active.click();
    else if (topOverlay()) moveFocus(topOverlay() as HTMLElement, 'down');
  } else {
    const overlay = topOverlay();
    if (overlay) moveFocus(overlay, a);
  }
});

// A hidden tab pauses the run; turning a phone upright holds it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'playing') setState('paused', false);
});
window.matchMedia('(orientation: portrait)').addEventListener('change', updateRotate);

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
  controls.poll(Math.min(elapsed, 0.1), state === 'playing');
  if (game && session && state === 'playing' && !portraitBlocked()) {
    game.frame(elapsed);
    session.frame(Math.min(elapsed, 0.1));
  }
  world.render();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Test and debug hook (read-only views, plus finishing a race on demand).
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
      score: session?.run.score ?? 0,
      time: r.time,
      phase: game.autopilot?.currentPhase ?? null,
    };
  },
  race: () => {
    if (!session) return null;
    const run = session.run;
    return {
      mode: session.mode,
      time: run.time,
      penalty: run.penaltyTime,
      gates: [...run.gates],
      nextGate: run.nextGate,
      finished: run.finished,
      score: run.score,
      chain: run.chain,
      progress: run.progress,
      offCourse: run.offCourse,
      courseLength: run.course?.length ?? 0,
      courseDrop: run.course?.drop ?? 0,
    };
  },
  /** Test hook: ends the race where the rider is (remaining gates count as missed) and shows the results. */
  finishRace: () => session?.forceFinish(),
  terrain: () => {
    const spot = world.loaded;
    if (!spot) return null;
    const { min, max } = spot.terrain.near.minMax();
    return { min, max, trees: spot.forest.count, spacing: spot.terrain.near.spacing };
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
const modeParam: RunMode | undefined = params.get('mode') === 'free' ? 'free' : params.get('mode') === 'race' ? 'race' : undefined;
if (presetParam) {
  const peak = findPeak(presetParam);
  if (peak) void startRide({ name: peak.name, lon: peak.lon, lat: peak.lat, presetId: peak.id }, modeParam);
} else if (latParam !== null && lonParam !== null) {
  const lat = parseCoord(latParam);
  const lon = parseCoord(lonParam);
  if (!validateLonLat(lon, lat)) void startRide({ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lon, lat }, modeParam);
}

// steezmaxing entry point: menu, loading and error states, pause, results,
// settings, the input devices and the frame loop.
//
// URL parameters (optional): ?peak=<preset id> or ?lat=..&lon=.. starts a ride
// straight away; ?mode=free picks free ride for that start; ?autopilot=1 lets
// the deterministic autopilot ride (demos and the recorded run).

import './styles.css';
import { AudioEngine } from './effects/audio.ts';
import { MOUNTAINS, findMountain, startForMountain, type Mountain } from './geospatial/mountains.ts';
import { BENCH_MOUNTAIN } from './terrain/benchCourse.ts';
import { COURSE, buildCourse, type Course, type LinePoint } from './gameplay/course.ts';
import { Controls, type PadAction } from './camera/devices.ts';
import { parseDiscipline, type Discipline } from './core/discipline.ts';
import { Game } from './core/game.ts';
import { KeyboardInput } from './camera/input.ts';
import { placeKickers } from './environment/kickers.ts';
import { BestsStore, bestsKey, browserStorage, mountainKey } from './gameplay/records.ts';
import type { RunMode } from './gameplay/run.ts';
import { Session, type Finished } from './gameplay/session.ts';
import { announceDiscipline, announceQuality, SettingsStore, type Settings } from './gameplay/settings.ts';
import { bindQuality, isQualityLevel, qualityController } from './rendering/quality.ts';
import { clearTreesAlong } from './environment/trees.ts';
import { World, type LoadedSpot } from './rendering/world.ts';
import { loadRiderAsset } from './character/riderAsset.ts';
import { loadTerrain, type LoadProgress } from './geospatial/loadTiles.ts';
import { prefetchSpot, prefetchStats } from './geospatial/prefetch.ts';
import { findStart, findSummit } from './geospatial/startPoint.ts';
import { validateLonLat } from './geospatial/terrainSpec.ts';
import { moveFocus, trapTab } from './ui/focus.ts';
import { Hud } from './ui/hud.ts';
import { FramePacer } from './performance/framePacer.ts';
import type { PerfTap } from './performance/probe.ts';
import { Onboarding } from './ui/onboarding.ts';
import { MountainPicker } from './ui/picker.ts';
import { ResultsScreen, SettingsPanel } from './ui/screens.ts';
import { isTouchDevice, TouchControls } from './camera/touch.ts';
import './globe/entry.ts';

type AppState = 'menu' | 'loading' | 'error' | 'playing' | 'paused' | 'results';

interface RideTarget {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly presetId?: string;
  /** A curated mountain: lon/lat above is its terrain centre and the start comes from the list. */
  readonly mountain?: Mountain;
}

/** The ride for a curated mountain: terrain around its centre, the stored start. */
function targetFor(m: Mountain): RideTarget {
  return { name: m.name, lon: m.center.lon, lat: m.center.lat, presetId: m.id, mountain: m };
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
const peakList = el<HTMLElement>('peaks');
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
/** `?quality=` fixes the graphics level for this visit (quality.ts reads it); the saved setting does not override it. */
const qualityFromUrl = isQualityLevel(params.get('quality'));
/** `?discipline=` picks snowboard or ski for this visit, until the player picks one in the menu. */
let disciplineFromUrl: Discipline | null = parseDiscipline(params.get('discipline'));
/** Trees are cleared this far either side of a race course's centre line, metres. */
const COURSE_CLEAR_HALF_WIDTH_M = COURSE.clearHalfWidthM;

const storage = browserStorage();
const settings = new SettingsStore(storage);
const bests = new BestsStore(storage);
const world = new World(canvas);
// Fetch the rider while the menu is up; startRide awaits the same promise.
loadRiderAsset().catch(() => undefined);
bindQuality({
  applyQuality: (q) => world.applyQuality(q),
  // Frames under the world map time the globe, not the ride.
  isRiding: () => state === 'playing' && !frozenView && globePhase === 'closed',
  rendererName: () => {
    const gl = world.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  },
});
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
/** Debug/stills: a fixed camera that the game loop leaves alone while set. */
let frozenView: { pos: [number, number, number]; target: [number, number, number] } | null = null;

const disciplineInputs = [...menu.querySelectorAll<HTMLInputElement>('input[name="discipline"]')];

const keyboard = new KeyboardInput(window, (action) => {
  // The world map owns the keys while it is up (its own Escape closes its card or search).
  if (globeActive()) return;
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
  if (previous ? previous.quality !== s.quality : !qualityFromUrl) announceQuality(s.quality);
  // A choice made in the menu replaces the URL's discipline from then on.
  if (previous && previous.discipline !== s.discipline) disciplineFromUrl = null;
  if (!previous || previous.discipline !== s.discipline) announceDiscipline(rideDiscipline());
  for (const input of disciplineInputs) input.checked = input.value === rideDiscipline();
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
  applyLiveInput();
  if (next !== 'playing' && next !== 'paused') settingsPanel.close();
  updateRotate();
  if (next === 'menu') refreshCards();
  if (!focus) return;
  if (next === 'menu') picker.focusFirst();
  if (next === 'paused') el<HTMLButtonElement>('pause-resume').focus({ preventScroll: true });
  if (next === 'results') el<HTMLButtonElement>('results-again').focus({ preventScroll: true });
}

/** Keys, touch controls and game audio are live only while riding with nothing (the world map) on top. */
function applyLiveInput(): void {
  const live = state === 'playing' && !globeActive();
  keyboard.setEnabled(live);
  touch?.show(live);
  audio.setActive(live);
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

/** The discipline the next ride uses: the URL's until the player picks one, then the saved setting. */
function rideDiscipline(): Discipline {
  return disciplineFromUrl ?? settings.current.discipline;
}

/**
 * Lays the race course down the fall line on the streamed world: the forest is
 * cleared along the centre line first (tiles streamed in later are baked
 * without those trees), then the gates are placed, sliding clear of any tree
 * still standing beside the cut. Null when the slope is too short or flat.
 */
function layCourse(fallLine: readonly LinePoint[], spot: LoadedSpot): Course | null {
  const line = buildCourse(fallLine)?.line;
  if (!line) return null;
  clearTreesAlong([...line], COURSE_CLEAR_HALF_WIDTH_M);
  return buildCourse(fallLine, { blocked: (x, z, r) => spot.treeIndex.hits(x, z, r) });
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
    // A curated mountain starts where its stored start says; any other spot searches near the summit.
    const start = target.mountain
      ? startForMountain(terrain, target.mountain)
      : findStart(terrain.near, findSummit(terrain.near, terrain.layout.spotX, terrain.layout.spotZ, 300));
    const rider = await loadRiderAsset();
    if (abort.signal.aborted) return;
    session?.dispose();
    session = null;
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
    const discipline = rideDiscipline();
    // The first run is in the menu's discipline; a later pick swaps model, physics and tracks at a restart.
    game = new Game(world, spot, start, hud, controls, autopilot, rider, discipline);
    const course = mode === 'race' ? layCourse(start.fallLine.points, spot) : null;
    game.camera.freeride = !course;
    // The jumps on the course are part of the ground the rider rides; the session draws them as snow.
    const kickers = course ? placeKickers(course, spot.terrain.near, { blocked: (x, z, r) => spot.treeIndex.hits(x, z, r) }) : null;
    game.sim.setKickers(kickers);
    // The rider picks the discipline up from this event; send it before the first step.
    announceDiscipline(discipline);
    session = new Session(
      { world, game, hud, audio, controls, onboarding, storage, autopilot, onFinish: showResults },
      { key: mountainKey(target), name: target.name, discipline },
      mode,
      course,
    );
    session.setShowFps(settings.current.showFps);
    // The autopilot rides the race gate to gate.
    game.autopilot?.setCourse(course, kickers);
    // Rebuild the forests the course corridor just cleared, then compile every program the ride draws
    // (shadow casters included) and upload its buffers, before the first frame.
    world.settleStreaming();
    setState('playing');
    // Fired only now: the streamed world around the start is baked, the course is laid and the rider steps from the next frame.
    // A curated mountain reports its summit (the spot the globe showed), not the terrain centre it loaded around.
    const where = target.mountain ? target.mountain.summit : target;
    window.dispatchEvent(new CustomEvent('steez:ride-ready', { detail: { lat: where.lat, lon: where.lon, name: target.name } }));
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

// Menu: the mountain picker (grouped, searchable, best times, number keys 1 to 5).
const picker = new MountainPicker(peakList, el<HTMLInputElement>('peak-search'), el<HTMLElement>('peaks-empty'), el<HTMLElement>('peaks-count'), {
  onPick: (m) => void startRide(targetFor(m)),
  onPreview: (m) => prefetchSpot(m.center.lon, m.center.lat),
});

function refreshCards(): void {
  picker.refresh((id, discipline) => bests.get(bestsKey(id, discipline)), settings.current.mode);
}

// Menu: snowboard or ski.
for (const input of disciplineInputs) {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    const picked: Discipline = input.value === 'ski' ? 'ski' : 'snowboard';
    const hadUrlChoice = disciplineFromUrl !== null;
    disciplineFromUrl = null;
    if (settings.current.discipline !== picked) settings.update({ discipline: picked });
    else if (hadUrlChoice) {
      // The saved setting already matches: only the URL's choice is dropped.
      announceDiscipline(picked);
      refreshCards();
    }
  });
}

// The globe (src/globe/*, a lazy chunk) talks to the game through window events:
// steez:open-globe opens it (over the loaded mountain, if any), steez:spawn asks for a
// ride at a spot it picked (in the selected mode and discipline, named as the globe
// names it), steez:ride-ready tells it the ride has started so it fades out, and
// steez:globe-closed says the player left it with Back.
//
// While it is up the globe owns the screen and the keys: 'opening' from the moment
// steez:open-globe fires (its chunk may still be loading; a backdrop in its colour
// covers the page), 'open' once its root is on screen, 'leaving' during its fade
// after ride-ready, 'closed' after Back or once that fade has finished. Until it is
// closed the menus stay hidden and the game neither reads input nor advances; the
// HUD comes back for the fade, and the world is drawn again from the fade on.
type GlobePhase = 'closed' | 'opening' | 'open' | 'leaving';
let globePhase: GlobePhase = 'closed';

function globeActive(): boolean {
  return globePhase !== 'closed';
}

/** The globe's root element while it is on screen (it is built on first open). */
function shownGlobe(): HTMLElement | null {
  const root = document.getElementById('globe');
  return root && !root.hidden ? root : null;
}

function setGlobePhase(next: GlobePhase): void {
  globePhase = next;
  if (next === 'closed') delete document.body.dataset['globe'];
  else document.body.dataset['globe'] = next;
  applyLiveInput();
}

/** Opens the world map, over the current mountain when a ride is loaded. */
function openGlobe(): void {
  // A curated mountain shows on the globe at its summit, not at the terrain centre it loaded around.
  const at = lastTarget?.mountain?.summit ?? lastTarget;
  const detail = game && at ? { lat: at.lat, lon: at.lon } : {};
  window.dispatchEvent(new CustomEvent('steez:open-globe', { detail }));
}

window.addEventListener('steez:open-globe', () => setGlobePhase('opening'));
// The globe has a mountain selected: start loading its tiles while the player looks at the card.
window.addEventListener('steez:prefetch', (e) => {
  const d: unknown = (e as CustomEvent<unknown>).detail;
  if (typeof d !== 'object' || d === null) return;
  const { lat, lon, id } = d as { lat?: unknown; lon?: unknown; id?: unknown };
  const curated = typeof id === 'string' ? findMountain(id) : undefined;
  if (curated) prefetchSpot(curated.center.lon, curated.center.lat);
  else if (typeof lat === 'number' && typeof lon === 'number' && !validateLonLat(lon, lat)) prefetchSpot(lon, lat);
});
window.addEventListener('steez:globe-closed', () => {
  setGlobePhase('closed');
  // Back out of the globe: to where it was opened from. A ride still building under
  // it (the player went back to the globe after a stall) is cancelled; one that
  // finished building there waits paused.
  if (state === 'loading' || state === 'error') cancelLoad();
  else setState(state === 'playing' ? 'paused' : state);
});
// src/globe/entry.ts opens the globe for ?globe=1 as it loads, before this listener exists.
if (params.get('globe') === '1') setGlobePhase('opening');

/** Per frame: notice the globe arriving on screen, starting its fade, and gone after it. */
function trackGlobe(): void {
  if (globePhase === 'closed') return;
  const root = shownGlobe();
  if (!root) {
    if (globePhase !== 'opening') setGlobePhase('closed');
    return;
  }
  const next: GlobePhase = root.classList.contains('is-leaving') ? 'leaving' : 'open';
  if (next !== globePhase) setGlobePhase(next);
}

window.addEventListener('steez:spawn', (e) => {
  const d: unknown = (e as CustomEvent<unknown>).detail;
  if (typeof d !== 'object' || d === null) return;
  const { lat, lon, name, id } = d as { lat?: unknown; lon?: unknown; name?: unknown; id?: unknown };
  if (typeof lat !== 'number' || typeof lon !== 'number' || validateLonLat(lon, lat)) return;
  // A featured mountain picked on the globe rides from its curated start.
  const curated = typeof id === 'string' ? findMountain(id) : undefined;
  if (curated) {
    void startRide(targetFor(curated));
    return;
  }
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
  if (globeActive()) {
    // Keys inside the globe stop there; anything else (focus left on the page) only keeps Tab inside it.
    const globe = shownGlobe();
    if (globe) trapTab(globe, e);
    return;
  }
  const overlay = topOverlay();
  if (overlay && overlay !== status) trapTab(overlay, e);
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = e.target instanceof HTMLInputElement && (e.target.type === 'text' || e.target.type === 'search' || e.target.inputMode === 'decimal');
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
    const peak = picker.forKey(Number(e.code.slice(5)));
    if (peak) {
      e.preventDefault();
      void startRide(targetFor(peak));
    }
  }
});

controls.onPadAction((a: PadAction) => {
  if (globeActive()) {
    // The pad only moves and clicks focus inside the globe.
    const globe = shownGlobe();
    const active = document.activeElement;
    if (!globe) return;
    if (a === 'confirm' && active instanceof HTMLElement && globe.contains(active)) active.click();
    else if (a === 'up' || a === 'down' || a === 'left' || a === 'right') moveFocus(globe, a);
    return;
  }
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
/**
 * Advances the game on the display's beat rather than by the wobble in the rAF stamps
 * (src/performance/framePacer.ts). `?pace=0` turns it off, for A/B measurement of the same ride.
 */
const pacer = params.get('pace') === '0' ? null : new FramePacer();
function loop(time: number): void {
  const raw = lastTime === null ? 1 / 60 : (time - lastTime) / 1000;
  lastTime = time;
  frameTimes.push(raw * 1000);
  const elapsed = pacer ? pacer.pace(raw) : raw;
  if (frameTimes.length > 600) frameTimes.shift();
  qualityController.frame(time);
  trackGlobe();
  const riding = state === 'playing' && !frozenView && !globeActive();
  controls.poll(Math.min(elapsed, 0.1), riding);
  if (game && session && riding && !portraitBlocked()) {
    game.frame(elapsed);
    session.frame(Math.min(elapsed, 0.1));
  }
  if (frozenView) {
    world.camera.position.set(...frozenView.pos);
    world.camera.lookAt(...frozenView.target);
  }
  // Under the opaque globe (or its backdrop) the world keeps streaming but is not drawn.
  world.render(globePhase === 'closed' || globePhase === 'leaving');
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Test and debug hook (read-only views, plus finishing a race on demand).
declare global {
  interface Window {
    __steez?: unknown;
  }
}
/** What the perf probe reads each frame (src/performance/probe.ts): one reused object, so reading it allocates nothing. */
const perfTap: PerfTap = { root: null, head: null, hand: null, eye: null, look: null, steps: 0, alpha: 1, frozen: false, shake: 0, rattle: 0 };
window.__steez = {
  state: () => state,
  perfTap: (): PerfTap | null => {
    if (!game) return null;
    const model = game.riderModel;
    perfTap.root = model.root;
    perfTap.head = model.jointModelPosition('Head');
    perfTap.hand = model.jointModelPosition('hand_l');
    perfTap.eye = game.camera.eye;
    perfTap.look = game.camera.look;
    perfTap.steps = game.lastSteps;
    perfTap.alpha = game.frameView.alpha;
    perfTap.frozen = game.frozen;
    perfTap.shake = game.camera.shakeLevel;
    perfTap.rattle = game.camera.rattleLevel;
    return perfTap;
  },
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
      edge: r.edge,
      lean: r.lean,
      skid: r.skid,
      carveG: r.carveG,
      surface: r.surface,
      speedKmh: game.sim.speed * 3.6,
      drop: game.sim.drop,
      score: session?.run.score ?? 0,
      time: r.time,
      phase: game.autopilot?.currentPhase ?? null,
      discipline: r.discipline,
      model: game.modelDiscipline,
      airTime: r.airTime,
      flipDeg: (r.flip * 180) / Math.PI,
      rollDeg: (r.roll * 180) / Math.PI,
      tight: r.tight,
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
      tricks: run.tricks,
      bonus: run.bonusTime,
      kickerLandings: run.kickerLandings,
    };
  },
  /** The race course's kickers (lip centre, direction, size). */
  kickers: () => game?.sim.kickers.list.map((k) => ({ index: k.index, x: k.x, y: k.y, z: k.z, dirX: k.dirX, dirZ: k.dirZ, s: k.s, height: k.height, tier: k.tier })) ?? [],
  /** Test hook: ends the race where the rider is (remaining gates count as missed) and shows the results. */
  finishRace: () => session?.forceFinish(),
  /** The laid course: gate centres and the finish, with the ground under each from the streamed world and the start heightmap. */
  course: () => {
    const course = session?.run.course;
    if (!course) return null;
    const at = (x: number, z: number) => ({ x, z, streamed: world.groundHeight(x, z), start: world.loaded?.terrain.near.heightAt(x, z) ?? null });
    return { gates: course.gates.map((g) => at(g.x, g.z)), finish: at(course.finish.x, course.finish.z), line: course.line.map((p) => [p.x, p.z]) };
  },
  /** True when a tree stands within `radius` metres of (x, z) (the collision index, after any course clearing). */
  treeAt: (x: number, z: number, radius: number) => world.loaded?.treeIndex.hits(x, z, radius) ?? false,
  /** Baked sun visibility at (x, z): 0 in a mountain's shadow, 1 in sun. */
  sunAt: (x: number, z: number) => world.sunAt(x, z),
  /** The sun chosen for this spot (compass degrees from +x towards +z) and the fall line it was chosen for. */
  sun: () => {
    const p = world.sunPick;
    if (!p) return null;
    const deg = (r: number) => Math.round((r * 180) / Math.PI);
    return { azimuthDeg: deg(p.azimuth), elevationDeg: deg(p.elevation), fallLineDeg: p.fallLineAzimuth === null ? null : deg(p.fallLineAzimuth), litShare: Number(p.score.toFixed(3)) };
  },
  /** Which tracks are drawn: the terrain's pressed grooves or the ribbon fallback, and grooves stamped so far. */
  tracks: () => ({ grooves: world.trails.enabled, stamps: world.trails.stampCount }),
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
  prefetch: () => prefetchStats(),
  mountains: () => MOUNTAINS.length,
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
const modeParam: RunMode | undefined = params.get('mode') === 'free' ? 'free' : params.get('mode') === 'race' ? 'race' : undefined;
if (params.get('course') === 'bench') {
  // The deterministic bench course (src/terrain/benchCourse.ts, docs/BENCH_COURSE.md), always free-ride.
  void startRide(targetFor({ ...BENCH_MOUNTAIN, key: BENCH_MOUNTAIN.id }), 'free');
} else if (presetParam) {
  const peak = findMountain(presetParam);
  if (peak) void startRide(targetFor(peak), modeParam);
} else if (latParam !== null && lonParam !== null) {
  const lat = parseCoord(latParam);
  const lon = parseCoord(lonParam);
  if (!validateLonLat(lon, lat)) void startRide({ name: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lon, lat }, modeParam);
}


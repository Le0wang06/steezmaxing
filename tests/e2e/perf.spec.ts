// Frame-time benchmark: a scripted autopilot race on a fixed mountain, measured by the in-game
// probe (src/performance/probe.ts, ?perf=1). One JSON file and one SVG chart per run.
//
// The first test (the probe smoke check) always runs. The benchmark runs only with PERF=1:
//   PERF=1 PERF_HEADED=1 PERF_PRESETS=high,medium STEEZ_PORT=5211 npx playwright test perf      # real GPU, headed
//   PERF=1 SOFTWARE_GL=1 PERF_PRESETS=low PERF_RUNS=3 STEEZ_PORT=5211 npx playwright test perf  # SwiftShader floor
//   PERF=1 PERF_HEADED=1 PERF_PRESETS=high PERF_RIDE_S=300 PERF_STEP=4 ...                     # 5-minute memory ride
// Options: PERF_PEAK (default matterhorn), PERF_RIDE_S (seconds of riding, default 60), PERF_RUNS
// (default 1), PERF_OUT (output folder, default test-results/perf), PERF_STEP (keep every n-th frame
// in the JSON, default 1), PERF_LABEL (added to file names, e.g. "baseline"), PERF_TRACE=1 (record a
// Chrome performance trace of the ride and report its garbage collections and long main-thread tasks).
//
// To measure the production build rather than the dev server, start `npx vite preview --port 5211
// --strictPort` after `npm run build` and run with STEEZ_PORT=5211: Playwright reuses a server that is
// already up.
//
// The window starts at `steez:ride-ready` (the first ridden frame), so first-time costs count. When the
// race ends before the ride time is up, the run restarts with R and keeps measuring; only riding frames
// count. Viewports: high on the studio machine is a near-fullscreen window at device pixel ratio 2;
// medium and low are 1080p at ratio 1 (the reference laptop's screen).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { frameTimeChartSvg } from '../../src/performance/chart.ts';
import type { Column, Hitch, LongEntry, PerfSummary } from '../../src/performance/probe.ts';

const enabled = process.env['PERF'] === '1';
const software = Boolean(process.env['SOFTWARE_GL']);
const headed = process.env['PERF_HEADED'] === '1';
const peak = process.env['PERF_PEAK'] ?? 'matterhorn';
const presets = (process.env['PERF_PRESETS'] ?? (software ? 'low' : 'high,medium')).split(',').filter(Boolean);
const runs = Number(process.env['PERF_RUNS'] ?? (software ? 3 : 1));
const rideS = Number(process.env['PERF_RIDE_S'] ?? 60);
const step = Number(process.env['PERF_STEP'] ?? 1);
const outDir = process.env['PERF_OUT'] ?? join('test-results', 'perf');
const label = process.env['PERF_LABEL'] ?? '';
const trace = process.env['PERF_TRACE'] === '1';
/** Extra query for an A/B of the same ride, such as `pace=0` (frame pacing off). */
const extraQuery = process.env['PERF_QUERY'] ? `&${process.env['PERF_QUERY']}` : '';

/** Garbage collections and long main-thread tasks in a Chrome trace (the renderer's main thread only). */
interface TraceFindings {
  readonly gcCount: number;
  readonly gcTotalMs: number;
  readonly gcMaxMs: number;
  /** Collections of 5 ms or more: [ms since the trace began, ms, event name]. */
  readonly gcOver5ms: Array<[number, number, string]>;
  readonly tasksOver25ms: number;
  readonly tasksOver50ms: number;
  readonly longestTasksMs: number[];
  /** Tasks over 25 ms in the first 2 s after the ride-ready mark: [ms after it, ms]. */
  readonly startTasks: Array<[number, number]>;
  /** False when the trace had no ride-ready mark (the counts then run from the trace's start). */
  readonly ridden: boolean;
}

function readTrace(path: string): TraceFindings {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { traceEvents?: TraceEvent[] } | TraceEvent[];
  const events = Array.isArray(raw) ? raw : (raw.traceEvents ?? []);
  // The renderer's main thread: the thread named CrRendererMain in the process that ran the most tasks there.
  const mains = new Set<string>();
  for (const e of events) if (e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain') mains.add(`${e.pid}:${e.tid}`);
  const tasks = new Map<string, number[]>();
  for (const e of events) {
    const key = `${e.pid}:${e.tid}`;
    if (!mains.has(key) || e.ph !== 'X' || e.name !== 'RunTask' || typeof e.dur !== 'number') continue;
    const list = tasks.get(key) ?? [];
    list.push(e.dur / 1000);
    tasks.set(key, list);
  }
  let main = '';
  let most = -1;
  for (const [k, v] of tasks) if (v.length > most) [main, most] = [k, v.length];
  // Counted from the ride-ready mark (the first ridden frame); from the trace's start when there is none.
  const mark = events.find((e) => e.name === 'steez-ride-ready' && `${e.pid}:${e.tid}` === main);
  const t0 = mark?.ts ?? events.reduce((m, e) => (typeof e.ts === 'number' && e.ts > 0 ? Math.min(m, e.ts) : m), Number.POSITIVE_INFINITY);
  const gc: Array<[number, number, string]> = [];
  for (const e of events) {
    if (`${e.pid}:${e.tid}` !== main || e.ph !== 'X' || typeof e.dur !== 'number' || e.ts + e.dur < t0) continue;
    if (e.name === 'MinorGC' || e.name === 'MajorGC' || e.name === 'V8.GC_MC_INCREMENTAL' || e.name === 'BlinkGC.AtomicPhase') {
      gc.push([Math.round((e.ts - t0) / 1000), Number((e.dur / 1000).toFixed(2)), e.name]);
    }
  }
  const mainTasks = events
    .filter((e) => `${e.pid}:${e.tid}` === main && e.ph === 'X' && e.name === 'RunTask' && typeof e.dur === 'number' && e.ts + e.dur >= t0)
    .map((e) => (e.dur ?? 0) / 1000)
    .sort((a, b) => b - a);
  const firstSecond = events
    .filter((e) => `${e.pid}:${e.tid}` === main && e.ph === 'X' && e.name === 'RunTask' && typeof e.dur === 'number' && e.ts + e.dur >= t0 && e.ts < t0 + 2e6 && e.dur > 25e3)
    .map((e): [number, number] => [Math.round((e.ts - t0) / 1000), Number(((e.dur ?? 0) / 1000).toFixed(1))]);
  return {
    gcCount: gc.length,
    gcTotalMs: Number(gc.reduce((a, g) => a + g[1], 0).toFixed(1)),
    gcMaxMs: gc.reduce((a, g) => Math.max(a, g[1]), 0),
    gcOver5ms: gc.filter((g) => g[1] >= 5),
    tasksOver25ms: mainTasks.filter((d) => d > 25).length,
    tasksOver50ms: mainTasks.filter((d) => d > 50).length,
    longestTasksMs: mainTasks.slice(0, 10).map((d) => Number(d.toFixed(1))),
    startTasks: firstSecond,
    ridden: Boolean(mark),
  };
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  args?: { name?: string };
}

interface PerfApi {
  summary(): PerfSummary;
  ridingSeconds(): number;
  hitches(limitMs?: number): Hitch[];
  frames(step?: number): Record<Column, Array<number | null>>;
  longTasks(): { longTasks: LongEntry[]; longAnimationFrames: LongEntry[] };
  reset(): void;
  gpuTimer(): boolean;
  programs(): Array<{ name: string; linkedFrame: number | null; linkedMs: number | null; key: string }>;
}

interface Hook {
  state(): string;
  perf?: PerfApi;
  gl(): { renderer: string; vendor: string; triangles: number; calls: number };
  quality(): { requested: string; level: string; judging: boolean; history: unknown[] };
  stream(): Record<string, unknown>;
  race(): { finished: boolean; time: number } | null;
}

declare global {
  interface Window {
    __steez?: unknown;
  }
}

/** Evaluates `fn` against window.__steez (the probe's functions are not serialisable, so the call happens in the page). */
async function hook<T>(page: Page, fn: (h: Hook) => T): Promise<T> {
  return page.evaluate((src) => new Function('h', `return (${src})(h)`)(window.__steez) as T, fn.toString());
}

/** Starts the probe's window on the first ridden frame, before any test code can run. */
async function armProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener('steez:ride-ready', () => {
      const perf = (window.__steez as { perf?: { reset(): void } } | undefined)?.perf;
      perf?.reset();
      (window as unknown as { __rideReadyAt: number }).__rideReadyAt = performance.now();
      // The trace's zero (PERF_TRACE=1): tasks and collections are counted from the first ridden frame.
      performance.mark('steez-ride-ready');
    });
  });
}

// Launch arguments (these replace the config's, so its GPU choice is repeated here) plus exact heap figures.
const gpuArgs = software
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : process.platform === 'darwin'
    ? ['--use-angle=metal', '--ignore-gpu-blocklist']
    : ['--ignore-gpu-blocklist'];
test.use({ headless: !headed, launchOptions: { args: [...gpuArgs, '--enable-precise-memory-info'] } });

test('the probe records riding frames and reports hitches', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await armProbe(page);
  await page.goto('/?peak=mount-hood&autopilot=1&mode=race&quality=low&perf=1');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 150_000 });
  await page.waitForTimeout(3000);
  const summary = await hook(page, (h) => h.perf?.summary() ?? null);
  expect(summary).not.toBeNull();
  if (!summary) return;
  expect(summary.ridingFrames).toBeGreaterThan(10);
  expect(summary.frameMs.p50).toBeGreaterThan(0);
  expect(summary.drawCalls.max).toBeGreaterThan(0);
  expect(summary.programs.end).toBeGreaterThan(0);
  expect(summary.gameSpeed).toBeGreaterThan(0);
  const hitches = await hook(page, (h) => h.perf?.hitches(0) ?? []);
  // With a 0 ms limit every riding frame is listed, each with at least one cause.
  expect(hitches.length).toBeGreaterThan(10);
  for (const x of hitches) expect(x.causes.length).toBeGreaterThan(0);
  const frames = await hook(page, (h) => h.perf?.frames(1) ?? null);
  expect(frames?.frameMs.length).toBeGreaterThan(10);
  // Without ?perf=1 nothing registers.
  await page.goto('/?quality=low');
  await page.waitForFunction(() => !!window.__steez);
  await page.waitForTimeout(200);
  expect(await hook(page, (h) => h.perf === undefined)).toBe(true);
  expect(errors).toEqual([]);
});

test.describe('benchmark', () => {
  test.skip(!enabled, 'set PERF=1 to measure');

  for (const preset of presets) {
    for (let run = 1; run <= runs; run++) {
      test(`${peak} at ${preset}, run ${run}`, async ({ browser }) => {
        test.setTimeout((rideS * 3 + 240) * 1000);
        const studio = preset === 'high' && !software;
        const context = await browser.newContext(
          studio ? { viewport: { width: 1512, height: 860 }, deviceScaleFactor: 2 } : { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
        );
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        // A missing resource is reported by URL (the console line for it carries none) and is not a failure of the run.
        const missing: string[] = [];
        page.on('response', (r) => {
          if (r.status() >= 400) missing.push(`${r.status()} ${r.url()}`);
        });
        page.on('console', (m) => {
          if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
        });
        await armProbe(page);
        const name = `${label ? `${label}-` : ''}${peak}-${preset}${software ? '-swiftshader' : ''}-run${run}`;
        mkdirSync(outDir, { recursive: true });
        const tracePath = join(outDir, `${name}.trace.json`);
        // From before the page loads, so the switch from loading to riding is in it.
        if (trace) await browser.startTracing(page, { path: tracePath, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.gc', 'blink.user_timing'] });
        const load0 = Date.now();
        const loadAvgBefore = loadavg();
        await page.goto(`/?peak=${peak}&autopilot=1&mode=race&quality=${preset}&perf=1${extraQuery}`);
        await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
        const loadMs = Date.now() - load0;
        // Ride until enough riding time is measured, restarting after each finish.
        const wallLimit = Date.now() + rideS * 3000;
        let restarts = 0;
        for (;;) {
          await page.waitForTimeout(1000);
          // The cheap poll: computing the full summary every second would put its own work into the ride.
          const s = await hook(page, (h) => ({ state: h.state(), seconds: h.perf?.ridingSeconds() ?? 0 }));
          if (s.seconds >= rideS || Date.now() > wallLimit) break;
          if (s.state === 'results') {
            await page.keyboard.press('KeyR');
            restarts++;
          }
        }
        if (trace) await browser.stopTracing();
        const traced = trace ? readTrace(tracePath) : null;
        const summary = await hook(page, (h) => h.perf?.summary() ?? null);
        const hitches = await hook(page, (h) => h.perf?.hitches(25) ?? []);
        const frames = await hook(page, new Function(`return (h) => h.perf.frames(${step})`)() as (h: Hook) => Record<Column, Array<number | null>>);
        const long = await hook(page, (h) => h.perf?.longTasks() ?? null);
        const gl = await hook(page, (h) => h.gl());
        const quality = await hook(page, (h) => h.quality());
        const stream = await hook(page, (h) => h.stream());
        const gpuTimer = await hook(page, (h) => h.perf?.gpuTimer() ?? false);
        const programs = await hook(page, (h) => h.perf?.programs() ?? []);
        const screen = await page.evaluate(() => ({ dpr: window.devicePixelRatio, w: window.innerWidth, h: window.innerHeight }));
        expect(summary).not.toBeNull();
        if (!summary) return;

        // Per-minute medians of the heap and GPU resource counts: the leak check.
        const minutes: Array<Record<string, number>> = [];
        const t = frames.t;
        for (let m = 0; m * 60 < (t[t.length - 1] ?? 0); m++) {
          const rows = t.map((v, i) => [v ?? -1, i] as const).filter(([v]) => v >= m * 60 && v < (m + 1) * 60).map(([, i]) => i);
          const med = (c: Column): number => {
            const vals = rows.map((i) => frames[c][i]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
            return vals[Math.floor(vals.length / 2)] ?? Number.NaN;
          };
          minutes.push({ minute: m + 1, heapMB: med('heapMB'), geometries: med('geometries'), textures: med('textures'), programs: med('programs'), drawCalls: med('calls'), tilesHeld: med('tilesHeld') });
        }

        const result = {
          name,
          when: new Date().toISOString(),
          machine: { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, platform: process.platform, loadAvgBefore, loadAvgAfter: loadavg() },
          browser: { headed, software, version: browser.version(), gpu: gl.renderer, vendor: gl.vendor, gpuTimer, screen },
          preset,
          peak,
          rideS,
          restarts,
          loadMs,
          quality,
          stream,
          summary,
          minutes,
          hitches,
          programs,
          longTasks: long,
          frameStep: step,
          frames,
          errors,
          missing,
          trace: traced,
        };
        writeFileSync(join(outDir, `${name}.json`), JSON.stringify(result));
        const svg = frameTimeChartSvg({
          title: `${peak}, ${preset}${software ? ' (SwiftShader)' : ''}: p50 ${summary.frameMs.p50} ms, p95 ${summary.frameMs.p95} ms, p99 ${summary.frameMs.p99} ms, max ${summary.frameMs.max} ms`,
          subtitle: `${gl.renderer} | ${screen.w}x${screen.h} @${screen.dpr} | ${summary.ridingFrames} frames over ${summary.seconds.toFixed(0)} s | over 25 ms: ${summary.framesOver.ms25}, over 50 ms: ${summary.framesOver.ms50} | game speed ${summary.gameSpeed}`,
          t: frames.t.map((v) => v ?? Number.NaN),
          frameMs: frames.frameMs.map((v, i) => (frames.riding[i] === 1 ? (v ?? Number.NaN) : Number.NaN)),
          cpuMs: frames.cpuMs.map((v, i) => (frames.riding[i] === 1 ? (v ?? Number.NaN) : Number.NaN)),
          hitches: hitches.map((h) => ({ t: h.t, ms: h.frameMs, cause: h.causes[0] ?? '' })),
        });
        writeFileSync(join(outDir, `${name}.svg`), svg);
        const line = {
          name,
          gpu: gl.renderer,
          p50: summary.frameMs.p50,
          p95: summary.frameMs.p95,
          p99: summary.frameMs.p99,
          max: summary.frameMs.max,
          cpuP95: summary.cpuMs.p95,
          gpuP95: summary.gpuMs?.p95 ?? null,
          over25: summary.framesOver.ms25,
          over50: summary.framesOver.ms50,
          over20: frames.frameMs.filter((v, i) => frames.riding[i] === 1 && typeof v === 'number' && v > 20).length,
          jitter: {
            screenPx: [summary.jitter.screenPx.p50, summary.jitter.screenPx.p95, summary.jitter.screenPx.p99],
            screenOver1px: summary.jitter.screenOver1px,
            eyeMm: [summary.jitter.eyeMm.p50, summary.jitter.eyeMm.p95, summary.jitter.eyeMm.p99],
            eyeBeatMm: [summary.jitter.eyeBeatMm.p50, summary.jitter.eyeBeatMm.p95, summary.jitter.eyeBeatMm.p99, summary.jitter.eyeBeatMm.max],
            eyeBeatOver5mm: summary.jitter.eyeBeatOver5mm,
            lookMrad: [summary.jitter.lookMrad.p50, summary.jitter.lookMrad.p95, summary.jitter.lookMrad.p99],
            cameraMrad: [summary.jitter.cameraMrad.p50, summary.jitter.cameraMrad.p95, summary.jitter.cameraMrad.p99],
            riderMm: [summary.jitter.riderMm.p50, summary.jitter.riderMm.p95, summary.jitter.riderMm.p99],
            riderMrad: [summary.jitter.riderMrad.p50, summary.jitter.riderMrad.p95, summary.jitter.riderMrad.p99],
            headPoseMm: [summary.jitter.headPoseMm.p50, summary.jitter.headPoseMm.p95, summary.jitter.headPoseMm.p99],
            steps: summary.jitter.steps,
          },
          gc: traced ? { count: traced.gcCount, totalMs: traced.gcTotalMs, maxMs: traced.gcMaxMs, over5ms: traced.gcOver5ms.length } : null,
          longTasks: traced ? { over25: traced.tasksOver25ms, over50: traced.tasksOver50ms, longest: traced.longestTasksMs.slice(0, 5), start: traced.startTasks } : summary.longTasks,
          calls: summary.drawCalls.max,
          programs: summary.programs,
          gameSpeed: summary.gameSpeed,
          heap: summary.heapMB,
          restarts,
          loadMs,
        };
        console.log(`PERF ${JSON.stringify(line)}`);
        await context.close();
        expect(errors).toEqual([]);
      });
    }
  }
});

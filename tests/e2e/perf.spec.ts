// Frame-time benchmark: a scripted autopilot race on a fixed mountain, measured by the in-game
// probe (src/performance/probe.ts, ?perf=1). One JSON file and one SVG chart per run.
//
// The first test (the probe smoke check) always runs. The benchmark runs only with PERF=1:
//   PERF=1 PERF_HEADED=1 PERF_PRESETS=high,medium STEEZ_PORT=5211 npx playwright test perf      # real GPU, headed
//   PERF=1 SOFTWARE_GL=1 PERF_PRESETS=low PERF_RUNS=3 STEEZ_PORT=5211 npx playwright test perf  # SwiftShader floor
//   PERF=1 PERF_HEADED=1 PERF_PRESETS=high PERF_RIDE_S=300 PERF_STEP=4 ...                     # 5-minute memory ride
// Options: PERF_PEAK (default matterhorn), PERF_RIDE_S (seconds of riding, default 60), PERF_RUNS
// (default 1), PERF_OUT (output folder, default test-results/perf), PERF_STEP (keep every n-th frame
// in the JSON, default 1), PERF_LABEL (added to file names, e.g. "baseline").
//
// The window starts at `steez:ride-ready` (the first ridden frame), so first-time costs count. When the
// race ends before the ride time is up, the run restarts with R and keeps measuring; only riding frames
// count. Viewports: high on the studio machine is a near-fullscreen window at device pixel ratio 2;
// medium and low are 1080p at ratio 1 (the reference laptop's screen).

import { mkdirSync, writeFileSync } from 'node:fs';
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

interface PerfApi {
  summary(): PerfSummary;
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
        const load0 = Date.now();
        const loadAvgBefore = loadavg();
        await page.goto(`/?peak=${peak}&autopilot=1&mode=race&quality=${preset}&perf=1`);
        await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
        const loadMs = Date.now() - load0;
        // Ride until enough riding time is measured, restarting after each finish.
        const wallLimit = Date.now() + rideS * 3000;
        let restarts = 0;
        for (;;) {
          await page.waitForTimeout(1000);
          const s = await hook(page, (h) => ({ state: h.state(), seconds: h.perf?.summary().seconds ?? 0 }));
          if (s.seconds >= rideS || Date.now() > wallLimit) break;
          if (s.state === 'results') {
            await page.keyboard.press('KeyR');
            restarts++;
          }
        }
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

        const name = `${label ? `${label}-` : ''}${peak}-${preset}${software ? '-swiftshader' : ''}-run${run}`;
        mkdirSync(outDir, { recursive: true });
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

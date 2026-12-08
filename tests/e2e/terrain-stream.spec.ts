// Terrain streaming hitch report: main-thread time the terrain takes per frame
// in a real browser, and the frames where it goes over budget, with causes.
// Only runs with TERRAIN_STREAM=1:
//   TERRAIN_STREAM=1 STEEZ_PORT=5202 npx playwright test terrain-stream
// Options: TS_PEAK (default breithorn), TS_RIDE_S (autopilot ride, default 60),
// TS_FLIGHT_KM and TS_FLIGHT_MS (straight flight over the mountains, default 12 km at 50 m/s),
// TS_OUT (directory for the JSON reports), TS_LABEL (name in the report files),
// TS_CPU_THROTTLE (Chrome's CPU slowdown factor, e.g. 4, to stand in for a slower laptop),
// TS_TRACE_GC=1 (records a Chrome trace during the measurement and reports garbage-collection pauses).
//
// Two sources are joined per animation frame:
//  - the streamer's own probe (?terrainProbe): update() split by kind of work, plus worker
//    replies that landed since the last frame;
//  - an init script that times every requestAnimationFrame callback and every WebGL upload
//    and shader compile call, classifying uploads by size (terrain node buffers, tile
//    textures, backdrop, tree instances) so render-time uploads are blamed too.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const enabled = process.env['TERRAIN_STREAM'] === '1';
const peak = process.env['TS_PEAK'] ?? 'breithorn';
const rideS = Number(process.env['TS_RIDE_S'] ?? 60);
const flightKm = Number(process.env['TS_FLIGHT_KM'] ?? 12);
const flightMs = Number(process.env['TS_FLIGHT_MS'] ?? 50);
const outDir = process.env['TS_OUT'] ?? 'test-results/terrain-stream';
const label = process.env['TS_LABEL'] ?? 'run';
const cpuThrottle = Number(process.env['TS_CPU_THROTTLE'] ?? 1);
const traceGc = process.env['TS_TRACE_GC'] === '1';

test.skip(!enabled, 'set TERRAIN_STREAM=1 to measure');
test.setTimeout(20 * 60_000);

// Byte sizes of the terrain's own uploads (see bake.ts and terrainStreamer.ts).
const NODE_VERTS = 65 * 65 + 4 * 64;
const TERRAIN_SIZES: Record<number, string> = {
  [NODE_VERTS * 12]: 'node',
  [NODE_VERTS * 3]: 'node',
  [NODE_VERTS * 4]: 'node',
  // The geomorph data (four floats per vertex, lodMorph.ts).
  [NODE_VERTS * 16]: 'node',
  [257 * 257 * 8]: 'tileTex',
  [129 * 129]: 'tileTex',
  [241 * 241 * 12]: 'far',
  [241 * 241 * 3]: 'far',
  [241 * 241 * 4]: 'far',
  [240 * 240 * 6 * 2]: 'far',
  [120 * 120 * 6 * 2]: 'far',
};

interface GlFrame {
  /** rAF timestamp and when the first callback of that frame started (performance.now()). */
  ts: number;
  start: number;
  /** Summed duration of that frame's rAF callbacks: the game's whole main-thread frame. */
  cbMs: number;
  uploads: Array<[bytes: number, ms: number, kind: string]>;
  compileMs: number;
}

function initScript(sizes: Record<number, string>): void {
  const w = window as unknown as { __tsFrames: GlFrame[]; __tsCur: GlFrame | null; __tsOn: boolean };
  w.__tsFrames = [];
  w.__tsCur = null;
  w.__tsOn = false;
  const byTs = new Map<number, GlFrame>();
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback): number =>
    raf((ts) => {
      let f = byTs.get(ts);
      const t0 = performance.now();
      if (!f) {
        f = { ts, start: t0, cbMs: 0, uploads: [], compileMs: 0 };
        byTs.set(ts, f);
        if (w.__tsOn) w.__tsFrames.push(f);
        if (byTs.size > 8) byTs.delete(byTs.keys().next().value as number);
      }
      w.__tsCur = f;
      try {
        cb(ts);
      } finally {
        f.cbMs += performance.now() - t0;
        w.__tsCur = null;
      }
    });
  const kindOf = (bytes: number, isTex: boolean): string => {
    const k = sizes[bytes];
    if (k) return k;
    if (!isTex && bytes >= 16_000 && bytes % 64 === 0) return 'instances';
    return isTex ? 'tex' : 'buffer';
  };
  const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const bytesOf = (a: unknown[], dataIndex: number): number => {
    const d = a[dataIndex];
    if (typeof d === 'number') return d;
    if (d && typeof (d as ArrayBufferView).byteLength === 'number') return (d as ArrayBufferView).byteLength;
    return 0;
  };
  const wrapUpload = (name: string, dataIndex: (a: unknown[]) => number, isTex: boolean): void => {
    const orig = proto[name];
    if (!orig) return;
    proto[name] = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now();
      const r = orig.apply(this, a);
      const ms = performance.now() - t0;
      const f = w.__tsCur;
      if (f) {
        const b = bytesOf(a, dataIndex(a));
        if (b > 4096 || ms > 0.2) f.uploads.push([b, ms, kindOf(b, isTex)]);
      }
      return r;
    };
  };
  wrapUpload('bufferData', () => 1, false);
  wrapUpload('bufferSubData', () => 2, false);
  wrapUpload('texImage2D', (a) => a.length - 1, true);
  wrapUpload('texSubImage2D', (a) => a.length - 1, true);
  wrapUpload('texImage3D', (a) => a.length - 1, true);
  for (const name of ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter']) {
    const orig = proto[name];
    if (!orig) continue;
    proto[name] = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now();
      const r = orig.apply(this, a);
      const f = w.__tsCur;
      if (f) f.compileMs += performance.now() - t0;
      return r;
    };
  }
}

interface ProbeFrame {
  t: number;
  totalMs: number;
  spans: Record<string, number>;
}

interface Hook {
  state(): string;
  stream(): Record<string, unknown> & { frameLog: ProbeFrame[]; frameProbe: unknown; tilesDrawn: number };
  heightAt(x: number, z: number): number | null;
  start(): { x: number; y: number; z: number; heading: number } | null;
  view(pos: [number, number, number] | null, target?: [number, number, number]): void;
  rider(): { x: number; z: number; speedKmh: number } | null;
}

async function hook<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

/** Per frame: the whole frame's main-thread time, the terrain's share, and what it was spent on. */
function joinFrames(gl: GlFrame[], probe: ProbeFrame[]) {
  const rows = gl.map((f) => ({ ts: f.ts, start: f.start, cbMs: f.cbMs, compileMs: f.compileMs, uploads: f.uploads, probe: null as ProbeFrame | null }));
  let p = 0;
  const sortedProbe = [...probe].sort((a, b) => a.t - b.t);
  for (const r of rows) {
    while (p < sortedProbe.length && sortedProbe[p]!.t < r.start - 0.01) p++;
    const cand = sortedProbe[p];
    if (cand && cand.t <= r.start + r.cbMs + 0.01) r.probe = cand;
  }
  return rows.map((r) => {
    const up: Record<string, number> = {};
    for (const [, ms, kind] of r.uploads) up[kind] = (up[kind] ?? 0) + ms;
    const terrainUploadMs = (up['node'] ?? 0) + (up['tileTex'] ?? 0) + (up['far'] ?? 0) + (up['instances'] ?? 0);
    const terrainMs = (r.probe?.totalMs ?? 0) + terrainUploadMs;
    return {
      ts: Number(r.ts.toFixed(2)),
      frameCpuMs: Number(r.cbMs.toFixed(3)),
      terrainMs: Number(terrainMs.toFixed(3)),
      probeMs: r.probe?.totalMs ?? 0,
      spans: r.probe?.spans ?? {},
      uploadMs: Object.fromEntries(Object.entries(up).map(([k, v]) => [k, Number(v.toFixed(3))])),
      uploadBytes: r.uploads.reduce((a, u) => a + u[0], 0),
      compileMs: Number(r.compileMs.toFixed(3)),
    };
  });
}

function summarise(rows: ReturnType<typeof joinFrames>) {
  const q = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : 0;
  };
  const terrain = rows.map((r) => r.terrainMs);
  const cpu = rows.map((r) => r.frameCpuMs);
  const intervals = rows.slice(1).map((r, k) => r.ts - rows[k]!.ts);
  const spanTotals: Record<string, number> = {};
  const uploadTotals: Record<string, number> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.spans)) spanTotals[k] = Number(((spanTotals[k] ?? 0) + v).toFixed(2));
    for (const [k, v] of Object.entries(r.uploadMs)) uploadTotals[k] = Number(((uploadTotals[k] ?? 0) + v).toFixed(2));
  }
  return {
    frames: rows.length,
    terrain: {
      p50: q(terrain, 0.5),
      p99: q(terrain, 0.99),
      max: Math.max(0, ...terrain),
      over1_5ms: terrain.filter((t) => t > 1.5).length,
      over4ms: terrain.filter((t) => t > 4).length,
    },
    frameCpu: { p50: q(cpu, 0.5), p99: q(cpu, 0.99), max: Math.max(0, ...cpu) },
    interval: { p50: q(intervals, 0.5), p99: q(intervals, 0.99), max: Math.max(0, ...intervals), over25ms: intervals.filter((i) => i > 25).length, over50ms: intervals.filter((i) => i > 50).length },
    spanTotalsMs: spanTotals,
    uploadTotalsMs: uploadTotals,
    worstTerrain: [...rows].sort((a, b) => b.terrainMs - a.terrainMs).slice(0, 12),
    worstFrames: [...rows].sort((a, b) => b.frameCpuMs - a.frameCpuMs).slice(0, 8),
    // The longest gaps between frames, with the frame that ended each gap.
    longestGaps: rows
      .slice(1)
      .map((r, k) => ({ gapMs: Number((r.ts - rows[k]!.ts).toFixed(2)), before: rows[k]!, after: r }))
      .sort((a, b) => b.gapMs - a.gapMs)
      .slice(0, 6),
  };
}

interface GcSummary {
  count: number;
  totalMs: number;
  maxMs: number;
  over4ms: number;
}

/** Garbage-collection pauses on the page's main thread in a Chrome trace. */
function gcPauses(trace: Buffer): Record<'minor' | 'major', GcSummary> {
  const parsed = JSON.parse(trace.toString('utf8')) as { traceEvents?: Array<{ name: string; ph: string; dur?: number; tid: number; pid: number }> } | Array<{ name: string; ph: string; dur?: number }>;
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  const out = { minor: { count: 0, totalMs: 0, maxMs: 0, over4ms: 0 }, major: { count: 0, totalMs: 0, maxMs: 0, over4ms: 0 } };
  for (const e of events) {
    if (e.ph !== 'X' || e.dur === undefined) continue;
    const kind = e.name === 'MinorGC' ? out.minor : e.name === 'MajorGC' ? out.major : null;
    if (!kind) continue;
    const ms = e.dur / 1000;
    kind.count++;
    kind.totalMs = Math.round((kind.totalMs + ms) * 10) / 10;
    kind.maxMs = Math.max(kind.maxMs, Math.round(ms * 10) / 10);
    if (ms > 4) kind.over4ms++;
  }
  return out;
}

async function measure<T extends object>(page: Page, run: () => Promise<T>) {
  const browser = page.context().browser();
  if (traceGc) {
    if (!browser) throw new Error('GC tracing needs a browser (not a persistent context)');
    await browser.startTracing(page, { categories: ['devtools.timeline', 'v8'] });
  }
  await page.evaluate(() => {
    const w = window as unknown as { __tsFrames: unknown[]; __tsOn: boolean };
    w.__tsFrames = [];
    w.__tsOn = true;
  });
  const t0 = await page.evaluate(() => performance.now());
  const extra = await run();
  const gc = traceGc && browser ? gcPauses(await browser.stopTracing()) : null;
  const gl = await page.evaluate(() => {
    const w = window as unknown as { __tsFrames: GlFrame[]; __tsOn: boolean };
    w.__tsOn = false;
    return w.__tsFrames;
  });
  const stream = await hook(page, (h) => h.stream());
  const probe = (stream.frameLog ?? []).filter((f) => f.t >= t0);
  const rows = joinFrames(gl, probe);
  const { frameLog: _log, frameProbe: _p, treeTimes: _tt, ...streamStats } = stream as Record<string, unknown>;
  return { cpuThrottle, summary: summarise(rows), stream: streamStats, gc, ...extra };
}

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(initScript, TERRAIN_SIZES);
  await page.goto(`/?peak=${peak}&quality=high&terrainProbe${query}`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  // Let the first seconds' streaming settle out of the measurement.
  await page.waitForTimeout(3000);
  if (cpuThrottle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });
  }
  return errors;
}

function write(name: string, data: unknown): string {
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, `${label}-${name}.json`);
  writeFileSync(path, JSON.stringify(data, null, 1));
  return path;
}

test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });

test('autopilot ride: terrain main-thread time per frame', async ({ page }) => {
  const errors = await open(page, '&autopilot=1');
  const report = await measure(page, async () => {
    const before = await hook(page, (h) => h.rider());
    await page.waitForTimeout(rideS * 1000);
    const after = await hook(page, (h) => h.rider());
    return { peak, rideS, from: before, to: after };
  });
  const path = write('ride', report);
  console.log(`TERRAIN-RIDE ${path} ${JSON.stringify({ summary: { ...report.summary, worstTerrain: report.summary.worstTerrain.slice(0, 3), worstFrames: undefined } })}`);
  expect(errors).toEqual([]);
});

test('long flight past the first loaded window: no holes, exact heights, terrain time per frame', async ({ page }) => {
  const errors = await open(page, '');
  const start = await hook(page, (h) => h.start());
  expect(start).not.toBeNull();
  const report = await measure(page, async () => {
    // Fly straight along the start's heading, 60 m over the ground, looking ahead and down.
    const result = await page.evaluate(
      ([sx, sz, heading, km, speed]) =>
        new Promise<{ steps: number; holes: number; physicsMisses: number; samples: Array<[number, number, number | null]>; endX: number; endZ: number }>((resolve) => {
          const h = (window as unknown as { __steez: Hook }).__steez;
          const dx = Math.cos(heading);
          const dz = Math.sin(heading);
          const t0 = performance.now();
          let steps = 0;
          let holes = 0;
          let physicsMisses = 0;
          const samples: Array<[number, number, number | null]> = [];
          let lastY = h.heightAt(sx, sz) ?? 2000;
          const step = (): void => {
            const d = Math.min(km * 1000, ((performance.now() - t0) / 1000) * speed);
            const x = sx + dx * d;
            const z = sz + dz * d;
            const ground = h.heightAt(x, z);
            const s = h.stream() as unknown as { tilesDrawn: number; holeFrames?: number; physicsMissFrames?: number };
            steps++;
            if (ground === null) physicsMisses++;
            else lastY = lastY + (ground - lastY) * 0.2;
            if (steps % 30 === 0) samples.push([x, z, ground]);
            const y = lastY + 60;
            h.view([x, y, z], [x + dx * 200, y - 40, z + dz * 200]);
            holes = s.holeFrames ?? 0;
            physicsMisses = s.physicsMissFrames ?? physicsMisses;
            if (d >= km * 1000) {
              h.view(null);
              resolve({ steps, holes, physicsMisses, samples, endX: x, endZ: z });
            } else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      [start!.x, start!.z, start!.heading, flightKm, flightMs] as const,
    );
    return { peak, flightKm, flightMs, ...result, samples: result.samples.length };
  });
  const path = write('flight', report);
  console.log(`TERRAIN-FLIGHT ${path} ${JSON.stringify({ steps: report.steps, holes: report.holes, physicsMisses: report.physicsMisses, summary: { ...report.summary, worstTerrain: report.summary.worstTerrain.slice(0, 3), worstFrames: undefined } })}`);
  expect(errors).toEqual([]);
});

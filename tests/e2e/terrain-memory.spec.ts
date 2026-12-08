// Terrain memory over a long autopilot ride: live GPU buffers and textures
// (counted at the WebGL calls, with their bytes) and the terrain streamer's
// pools, sampled through the ride, plus the garbage the streamer makes
// (Chrome's sampling heap profiler, collected objects included, attributed to
// TerrainStreamer.update and everything it calls). Only runs with TERRAIN_MEMORY=1:
//   TERRAIN_MEMORY=1 STEEZ_PORT=5202 TM_OUT=/abs/dir TM_LABEL=after npx playwright test terrain-memory
// Options: TM_PEAK (default matterhorn), TM_RIDE_S (default 300), TM_ALLOC_S (allocation window, default 60).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const enabled = process.env['TERRAIN_MEMORY'] === '1';
const peak = process.env['TM_PEAK'] ?? 'matterhorn';
const rideS = Number(process.env['TM_RIDE_S'] ?? 300);
const allocS = Number(process.env['TM_ALLOC_S'] ?? 60);
const outDir = process.env['TM_OUT'] ?? 'test-results/terrain-memory';
const label = process.env['TM_LABEL'] ?? 'run';

test.skip(!enabled, 'set TERRAIN_MEMORY=1 to measure');
test.setTimeout(rideS * 1000 + 10 * 60_000);

/** Counts live WebGL buffers and textures with their latest upload sizes. */
function glCounter(): void {
  const live = { buffers: new Map<WebGLBuffer, number>(), textures: new Set<WebGLTexture>(), bound: null as WebGLBuffer | null };
  // Where each live buffer was created: the first project frames of its stack, and when.
  const origin = new Map<WebGLBuffer, { t: number; where: string }>();
  const w = window as unknown as {
    __tmGl: () => { buffers: number; bufferBytes: number; textures: number };
    __tmGlSince: (t: number) => Record<string, { buffers: number; bytes: number; sizes: number[] }>;
  };
  w.__tmGl = () => {
    let bytes = 0;
    for (const b of live.buffers.values()) bytes += b;
    return { buffers: live.buffers.size, bufferBytes: bytes, textures: live.textures.size };
  };
  w.__tmGlSince = (t: number) => {
    const out: Record<string, { buffers: number; bytes: number; sizes: number[] }> = {};
    for (const [b, o] of origin) {
      if (o.t < t) continue;
      const e = (out[o.where] ??= { buffers: 0, bytes: 0, sizes: [] });
      const size = live.buffers.get(b) ?? 0;
      e.buffers++;
      e.bytes += size;
      e.sizes.push(size);
    }
    return out;
  };
  const where = (): string => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    const frames = stack
      .split('\n')
      .filter((l) => l.includes('/src/') && !l.includes('node_modules'))
      .slice(0, 3)
      .map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\/src\//, '').replace(/\?[^:]*/, '').replace(/:\d+\)?$/, ''));
    // The renderer frames just inside the wrapper say which kind of object asked for the buffer.
    const inner = stack
      .split('\n')
      .slice(4, 9)
      .map((l) => l.trim().replace(/^at /, '').replace(/ \(.*$/, ''));
    return `${frames.join(' < ') || 'outside src'} | ${inner.join(' < ')}`;
  };
  const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const wrap = (name: string, after: (r: unknown, a: unknown[]) => void): void => {
    const orig = proto[name];
    if (!orig) return;
    proto[name] = function (this: unknown, ...a: unknown[]) {
      const r = orig.apply(this, a);
      after(r, a);
      return r;
    };
  };
  const bound = new Map<number, WebGLBuffer | null>();
  wrap('createBuffer', (r) => {
    live.buffers.set(r as WebGLBuffer, 0);
    origin.set(r as WebGLBuffer, { t: performance.now(), where: where() });
  });
  wrap('deleteBuffer', (_r, a) => {
    live.buffers.delete(a[0] as WebGLBuffer);
    origin.delete(a[0] as WebGLBuffer);
  });
  wrap('bindBuffer', (_r, a) => bound.set(a[0] as number, a[1] as WebGLBuffer | null));
  wrap('bufferData', (_r, a) => {
    const b = bound.get(a[0] as number);
    if (!b) return;
    const d = a[1];
    const size = typeof d === 'number' ? d : ((d as ArrayBufferView | null)?.byteLength ?? 0);
    live.buffers.set(b, size);
  });
  wrap('createTexture', (r) => live.textures.add(r as WebGLTexture));
  wrap('deleteTexture', (_r, a) => live.textures.delete(a[0] as WebGLTexture));
}

interface ProfileNode {
  callFrame: { functionName: string; url: string };
  selfSize: number;
  children: ProfileNode[];
}

/** Bytes allocated under each matching frame (self plus descendants, not double-counting nested matches). */
function bytesUnder(node: ProfileNode, match: (n: ProfileNode) => boolean, inside = false): number {
  const hit = !inside && match(node);
  let total = hit || inside ? node.selfSize : 0;
  for (const c of node.children) total += bytesUnder(c, match, inside || hit);
  return total;
}

function totalBytes(node: ProfileNode): number {
  return node.children.reduce((s, c) => s + totalBytes(c), node.selfSize);
}

test('terrain GPU memory and garbage over a long ride', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(glCounter);
  await page.goto(`/?peak=${peak}&quality=high&autopilot=1`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  const sample = (): Promise<Record<string, unknown>> =>
    page.evaluate(() => {
      const w = window as unknown as { __tmGl: () => Record<string, number>; __steez: { stream(): Record<string, unknown> } };
      const s = w.__steez.stream();
      const pick = ['tilesHeld', 'tilesDrawn', 'nodesDrawn', 'nodePoolCreated', 'nodePoolFree', 'slotsCreated', 'slotsFree', 'bakesDone'];
      return { t: Math.round(performance.now() / 1000), ...w.__tmGl(), ...Object.fromEntries(pick.map((k) => [k, s[k]])) };
    });
  const samples: Array<Record<string, unknown>> = [await sample()];
  const cdp = await page.context().newCDPSession(page);
  const start = Date.now();
  let alloc: { totalMB: number; streamerUpdateMB: number; terrainFolderMB: number; seconds: number } | null = null;
  while ((Date.now() - start) / 1000 < rideS) {
    const elapsed = (Date.now() - start) / 1000;
    if (!alloc && elapsed >= 60) {
      // Allocation window from minute 1: everything allocated, collected or not.
      await cdp.send('HeapProfiler.enable');
      await cdp.send('HeapProfiler.startSampling', { samplingInterval: 16_384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
      const a0 = Date.now();
      await page.waitForTimeout(allocS * 1000);
      const { profile } = (await cdp.send('HeapProfiler.stopSampling')) as { profile: { head: ProfileNode } };
      const secs = (Date.now() - a0) / 1000;
      const mb = (b: number): number => Math.round((b / 1e6 / secs) * 100) / 100;
      alloc = {
        seconds: Math.round(secs),
        totalMB: mb(totalBytes(profile.head)),
        streamerUpdateMB: mb(bytesUnder(profile.head, (n) => n.callFrame.functionName === 'update' && n.callFrame.url.includes('terrainStreamer'))),
        terrainFolderMB: mb(bytesUnder(profile.head, (n) => n.callFrame.url.includes('/src/terrain/'))),
      };
      samples.push(await sample());
      continue;
    }
    await page.waitForTimeout(10_000);
    samples.push(await sample());
  }
  const at = (s: number): Record<string, unknown> => samples.reduce((best, x) => (Math.abs((x['t'] as number) - (samples[0]!['t'] as number) - s) < Math.abs((best['t'] as number) - (samples[0]!['t'] as number) - s) ? x : best));
  const m1 = at(60);
  const m5 = samples[samples.length - 1]!;
  // Buffers created after minute 1 and still alive at the end, by where they were created.
  const m1Ms = ((m1['t'] as number) - 1) * 1000;
  const newBySource = await page.evaluate((t) => (window as unknown as { __tmGlSince: (t: number) => Record<string, { buffers: number; bytes: number; sizes: number[] }> }).__tmGlSince(t), m1Ms);
  const growth = (k: string): number => Math.round((((m5[k] as number) - (m1[k] as number)) / Math.max(1, m1[k] as number)) * 1000) / 10;
  const report = {
    peak,
    rideS,
    label,
    // Per second, MB.
    alloc,
    growthPctFromMinute1: { buffers: growth('buffers'), bufferBytes: growth('bufferBytes'), textures: growth('textures') },
    minute1: m1,
    end: m5,
    newBySource,
    samples,
  };
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, `${label}-memory.json`);
  writeFileSync(path, JSON.stringify(report, null, 1));
  console.log(`TERRAIN-MEMORY ${path} ${JSON.stringify({ alloc, growthPctFromMinute1: report.growthPctFromMinute1, minute1: m1, end: m5, newBySource })}`);
  expect(errors).toEqual([]);
});

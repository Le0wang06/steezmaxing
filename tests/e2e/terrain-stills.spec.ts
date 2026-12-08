// Terrain level-of-detail stills: views across node, level and tile seams,
// and a pop scan. Only runs with TERRAIN_STILLS=1:
//   TERRAIN_STILLS=1 STEEZ_PORT=5202 TSTILLS_DIR=/abs/dir TSTILLS_LABEL=after npx playwright test terrain-stills
// Options: TSTILLS_PEAK (default breithorn), TSTILLS_KM (pop scan length, default 2), TSTILLS_STEP_M (default 4).
//
// The pop scan flies the camera in a straight line at a fixed height, a few
// metres per shot, and compares each shot with the one before. Moving a few
// metres changes the picture a little everywhere (parallax); a level-of-detail
// switch changes the ground's shape at once, which shows as a spike in the
// number of strongly changed pixels. The largest spike's two shots and their
// difference (amplified) are saved, with the whole series in a JSON file.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pngjs from 'pngjs';
import { expect, test, type Page } from '@playwright/test';

const enabled = process.env['TERRAIN_STILLS'] === '1';
const peak = process.env['TSTILLS_PEAK'] ?? 'breithorn';
const outDir = process.env['TSTILLS_DIR'] ?? 'test-results/terrain-stills';
const label = process.env['TSTILLS_LABEL'] ?? 'run';
const scanKm = Number(process.env['TSTILLS_KM'] ?? 2);
const stepM = Number(process.env['TSTILLS_STEP_M'] ?? 4);

test.skip(!enabled, 'set TERRAIN_STILLS=1 to shoot');
test.setTimeout(20 * 60_000);

interface Hook {
  start(): { x: number; y: number; z: number; heading: number } | null;
  heightAt(x: number, z: number): number | null;
  view(pos: [number, number, number] | null, target?: [number, number, number]): void;
  stream(): Record<string, unknown>;
}

type V3 = [number, number, number];

async function frames(page: Page, n: number): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let left = count;
        const tick = (): void => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    n,
  );
}

async function view(page: Page, pos: V3, target: V3, settle = 4): Promise<void> {
  await page.evaluate(([p, t]) => (window as unknown as { __steez: Hook }).__steez.view(p, t), [pos, target] as const);
  await frames(page, settle);
}

async function shot(page: Page): Promise<Buffer> {
  return page.locator('canvas').first().screenshot();
}

/** Pixels whose brightness changed by more than `threshold` (of 255), and the amplified difference image. */
function compare(a: Buffer, b: Buffer, threshold = 48): { changed: number; diff: Buffer } {
  const pa = pngjs.PNG.sync.read(a);
  const pb = pngjs.PNG.sync.read(b);
  if (pa.width !== pb.width || pa.height !== pb.height) throw new Error('Shots differ in size');
  const out = new pngjs.PNG({ width: pa.width, height: pa.height });
  let changed = 0;
  for (let i = 0; i < pa.data.length; i += 4) {
    const la = 0.299 * pa.data[i]! + 0.587 * pa.data[i + 1]! + 0.114 * pa.data[i + 2]!;
    const lb = 0.299 * pb.data[i]! + 0.587 * pb.data[i + 1]! + 0.114 * pb.data[i + 2]!;
    const d = Math.abs(la - lb);
    if (d > threshold) changed++;
    const v = Math.min(255, d * 8);
    out.data[i] = v;
    out.data[i + 1] = v;
    out.data[i + 2] = v;
    out.data[i + 3] = 255;
  }
  return { changed, diff: pngjs.PNG.sync.write(out) };
}

test('terrain seams and level-of-detail pops', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(`/?peak=${peak}&quality=high`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  await page.waitForTimeout(3000);
  const dir = join(outDir, label);
  mkdirSync(dir, { recursive: true });
  const start = await page.evaluate(() => (window as unknown as { __steez: Hook }).__steez.start());
  expect(start).not.toBeNull();
  const { x: sx, z: sz, heading } = start!;
  const dx = Math.cos(heading);
  const dz = Math.sin(heading);
  const ground = async (x: number, z: number): Promise<number> =>
    (await page.evaluate(([a, b]) => (window as unknown as { __steez: Hook }).__steez.heightAt(a, b), [x, z] as const)) ?? start!.y;

  // Seam views: low and grazing (where a crack would show sky or backdrop), and high and oblique over many tiles and levels.
  const gy = await ground(sx, sz);
  const seams: Array<[string, V3, V3]> = [
    ['grazing-ahead', [sx, gy + 25, sz], [sx + dx * 3000, gy - 150, sz + dz * 3000]],
    ['grazing-side', [sx, gy + 40, sz], [sx - dz * 3000, gy - 120, sz + dx * 3000]],
    ['oblique-high', [sx - dx * 1500, gy + 1400, sz - dz * 1500], [sx + dx * 2500, gy - 300, sz + dz * 2500]],
    ['far-ridges', [sx, gy + 300, sz], [sx + dx * 6000, gy - 200, sz + dz * 6000]],
  ];
  for (const [name, pos, target] of seams) {
    await view(page, pos, target, 30);
    writeFileSync(join(dir, `seam-${name}.png`), await shot(page));
  }

  // Pop scan: a straight line at a fixed height over the highest ground along it.
  const n = Math.floor((scanKm * 1000) / stepM);
  let top = -Infinity;
  for (let s = 0; s <= n; s += 10) top = Math.max(top, await ground(sx + dx * s * stepM, sz + dz * s * stepM));
  const y = top + 150;
  const at = (s: number): [V3, V3] => {
    const x = sx + dx * s * stepM;
    const z = sz + dz * s * stepM;
    return [
      [x, y, z],
      [x + dx * 2500, y - 700, z + dz * 2500],
    ];
  };
  await view(page, ...at(0), 60);
  let prev = await shot(page);
  const series: number[] = [];
  let best = { changed: -1, step: 0, before: prev, after: prev, diff: prev };
  for (let s = 1; s <= n; s++) {
    await view(page, ...at(s), 3);
    const cur = await shot(page);
    const c = compare(prev, cur);
    series.push(c.changed);
    if (c.changed > best.changed) best = { changed: c.changed, step: s, before: prev, after: cur, diff: c.diff };
    prev = cur;
  }
  await page.evaluate(() => (window as unknown as { __steez: Hook }).__steez.view(null));
  writeFileSync(join(dir, 'pop-before.png'), best.before);
  writeFileSync(join(dir, 'pop-after.png'), best.after);
  writeFileSync(join(dir, 'pop-diff-x8.png'), best.diff);
  const sorted = [...series].sort((a, b) => a - b);
  const q = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const report = {
    peak,
    label,
    stepM,
    shots: series.length,
    pixels: 960 * 540,
    changedMedian: q(0.5),
    changedP99: q(0.99),
    changedMax: best.changed,
    worstStep: best.step,
    // Shots whose change is over 4x the median: switches, not parallax.
    spikes: series.filter((c) => c > 4 * Math.max(1, q(0.5))).length,
    series,
  };
  writeFileSync(join(dir, 'pop-scan.json'), JSON.stringify(report));
  console.log(`TERRAIN-STILLS ${dir} ${JSON.stringify({ ...report, series: undefined })}`);
  expect(errors).toEqual([]);
});

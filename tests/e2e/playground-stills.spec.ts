// Fixed-camera stills of the playable layer (trails, park, glades, freeride) on Whistler and on the bench
// course, for before-and-after looks. Only runs with PLAY_STILLS_DIR set:
//   PLAY_STILLS_DIR=/path PLAY_STILLS_TAG=before STEEZ_PORT=5203 npx playwright test playground-stills
// Whistler's views are fixed world points (read off its trail network, tools/terrain/trail-map.ts), so the
// same spots are shot before and after a change; the bench course's come from its own layout.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['PLAY_STILLS_DIR'];
const tag = process.env['PLAY_STILLS_TAG'] ?? 'after';
const quality = process.env['PLAY_STILLS_QUALITY'] ?? 'medium';
const only = (process.env['PLAY_STILLS_ONLY'] ?? 'whistler,bench').split(',');
const settleMs = Number(process.env['PLAY_STILLS_SETTLE_MS'] ?? 3500);

type V3 = [number, number, number];

interface Hook {
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
}

test.skip(!dir, 'set PLAY_STILLS_DIR to take stills');
test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

/** A view: camera at (x, z) `up` metres over the ground, looking `ahead` metres towards (tx, tz), `drop` below eye level there. */
interface Spot {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly tx: number;
  readonly tz: number;
  readonly up: number;
  readonly ahead: number;
}

const WHISTLER: readonly Spot[] = [
  // Peak to Creek, 800 m down: the groomed racing run ahead.
  { name: 'groomed', x: 884, z: 1071, tx: 830, tz: 417, up: 2.2, ahead: 70 },
  // The park from above its box: the box, then the tables down the line.
  { name: 'park', x: 905, z: 1693, tx: 690, tz: 1830, up: 7, ahead: 90 },
  // Creekside Glades, in the forest below the tree line.
  { name: 'forest', x: -1103, z: 1041, tx: -1409, tz: 119, up: 2, ahead: 60 },
  // Whistler Bowl, the expert freeride line.
  { name: 'freeride', x: 867, z: 1542, tx: 789, tz: 1075, up: 2.5, ahead: 80 },
  // The runs from above the start.
  { name: 'overview', x: 1060, z: 1900, tx: 700, tz: 1500, up: 60, ahead: 400 },
];

/** Bench views, from its designed line (x = 0 but for the S-turn at 900-1200 m). */
const BENCH_SPOTS: readonly Spot[] = [
  { name: 'intro', x: 0, z: 40, tx: 0, tz: 400, up: 2, ahead: 60 },
  { name: 'turn', x: 0, z: 860, tx: 60, tz: 1000, up: 3, ahead: 60 },
  { name: 'medium', x: 0, z: 1540, tx: 0, tz: 1700, up: 4, ahead: 60 },
  { name: 'large', x: 0, z: 1865, tx: 0, tz: 2000, up: 4, ahead: 60 },
  { name: 'forest', x: 0, z: 2400, tx: 0, tz: 2700, up: 2, ahead: 60 },
  { name: 'park', x: 0, z: 2800, tx: 0, tz: 3000, up: 5, ahead: 60 },
];

async function shoot(page: Page, peak: string, spots: readonly Spot[]): Promise<void> {
  if (!dir) return;
  const ground = async (x: number, z: number): Promise<number> => (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? 0;
  for (const s of spots) {
    const l = Math.hypot(s.tx - s.x, s.tz - s.z) || 1;
    const ax = s.x + ((s.tx - s.x) / l) * s.ahead;
    const az = s.z + ((s.tz - s.z) / l) * s.ahead;
    const pos: V3 = [s.x, (await ground(s.x, s.z)) + s.up, s.z];
    const target: V3 = [ax, (await ground(ax, az)) + 1, az];
    await call(page, (h, a) => h.view((a as V3[])[0] ?? null, (a as V3[])[1]), [pos, target]);
    // Streamed tiles, trees, features and props arrive in the background around the new view.
    await page.waitForTimeout(settleMs);
    await page.screenshot({ path: join(dir, `${peak}-${s.name}-${tag}.png`) });
  }
}

/** A view down each of the park's jumps from 45 m up its run-in, read from the streamer's stats. */
async function jumpSpots(page: Page): Promise<Spot[]> {
  const jumps = await page.evaluate(() => {
    const h = (window as unknown as { __steez: { stream: () => { park: { jumps: Array<{ size: string; x: number; z: number; dirX: number; dirZ: number; len: number }> } | null } } }).__steez;
    return h.stream().park?.jumps ?? [];
  });
  return jumps.map((j) => {
    const sx = j.x - j.dirX * (j.len / 2 + 45);
    const sz = j.z - j.dirZ * (j.len / 2 + 45);
    return { name: `jump-${j.size}`, x: sx, z: sz, tx: j.x + j.dirX * j.len, tz: j.z + j.dirZ * j.len, up: 4, ahead: 50 };
  });
}

async function open(page: Page, url: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
  return errors;
}

test('playground stills at whistler', async ({ page }) => {
  test.skip(!only.includes('whistler'));
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors = await open(page, `/?peak=whistler&mode=free&quality=${quality}`);
  await shoot(page, 'whistler', WHISTLER);
  // Each designed jump, from its run-in (the park only exists after this work, so not on 'before').
  if (tag !== 'before') await shoot(page, 'whistler', await jumpSpots(page));
  if (errors.length > 0) throw new Error(`Page errors: ${errors.join(' | ')}`);
});

test('playground stills on the bench course', async ({ page }) => {
  test.skip(!only.includes('bench') || tag === 'before');
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors = await open(page, `/?course=bench&quality=${quality}`);
  // The jumps the game laid (they must be the ones docs/BENCH_COURSE.md lists).
  const park = await page.evaluate(() => (window as unknown as { __steez: { stream: () => { park: unknown } } }).__steez.stream().park);
  console.log(`BENCH_PARK ${JSON.stringify(park)}`);
  await shoot(page, 'bench', BENCH_SPOTS);
  if (errors.length > 0) throw new Error(`Page errors: ${errors.join(' | ')}`);
});

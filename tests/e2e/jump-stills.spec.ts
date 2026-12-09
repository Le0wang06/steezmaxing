// Stills of each park jump size as a rider sees it coming: from the chase camera's height and distance behind
// the board, 100, 50 and 15 m before the lip, on Whistler and on the bench course. For judging whether a jump
// reads from far off (before and after a change). Only runs with JUMP_STILLS_DIR set:
//   JUMP_STILLS_DIR=/path JUMP_STILLS_TAG=after STEEZ_PORT=5209 npx playwright test jump-stills
// The jumps are read from the streamer's stats (the first of each size the game laid), so the same spec shoots
// whatever park the code under test lays.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['JUMP_STILLS_DIR'];
const tag = process.env['JUMP_STILLS_TAG'] ?? 'after';
const quality = process.env['JUMP_STILLS_QUALITY'] ?? 'medium';
const only = (process.env['JUMP_STILLS_ONLY'] ?? 'whistler,bench').split(',');
const settleMs = Number(process.env['JUMP_STILLS_SETTLE_MS'] ?? 3000);

/** How far before the lip the board is (m), and the chase camera behind and above it (camera.ts CAMERA.followBack and followUp, at about 55 km/h). */
const DISTANCES_M = [100, 50, 15] as const;
const CAM_BACK_M = 4.8;
const CAM_UP_M = 1.8;
/** The camera looks this far ahead of the board, about a metre over the snow. */
const LOOK_AHEAD_M = 25;

type V3 = [number, number, number];

interface ParkJumpStat {
  size: string;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  len: number;
  lipU: number;
}

interface Hook {
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
  stream(): { park: { jumps: ParkJumpStat[] } | null; trails: Array<{ name: string; points: Array<[number, number]> }> };
}

type Line = ReadonlyArray<readonly [number, number]>;

/** The point `s` metres along a polyline from its point `i` (negative: back up it), and the travel direction there. */
function walk(line: Line, i: number, s: number): { x: number; z: number; dx: number; dz: number } {
  const step = s < 0 ? -1 : 1;
  let left = Math.abs(s);
  let k = i;
  for (;;) {
    const a = line[k];
    const b = line[k + step];
    if (!a || !b) {
      const p = line[k] ?? [0, 0];
      const q = line[Math.max(0, k - 1)] ?? p;
      const r = line[Math.min(line.length - 1, k + 1)] ?? p;
      const l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1;
      return { x: p[0], z: p[1], dx: (r[0] - q[0]) / l, dz: (r[1] - q[1]) / l };
    }
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6;
    if (left <= l) {
      const t = left / l;
      const fx = step > 0 ? (b[0] - a[0]) / l : (a[0] - b[0]) / l;
      const fz = step > 0 ? (b[1] - a[1]) / l : (a[1] - b[1]) / l;
      return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: fx, dz: fz };
    }
    left -= l;
    k += step;
  }
}

/** The run a lip sits on (nearest polyline point), and that point's index. */
function nearestRun(trails: ReadonlyArray<{ points: Line }>, x: number, z: number): { line: Line; i: number } | null {
  let best: { line: Line; i: number } | null = null;
  let bestD = 40;
  for (const t of trails) {
    t.points.forEach((p, i) => {
      const d = Math.hypot(p[0] - x, p[1] - z);
      if (d < bestD) {
        bestD = d;
        best = { line: t.points, i };
      }
    });
  }
  return best;
}

test.skip(!dir, 'set JUMP_STILLS_DIR to take stills');
test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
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

/** The first jump of each size the game laid, in the park's order. */
async function firstOfEachSize(page: Page): Promise<ParkJumpStat[]> {
  const jumps = await call(page, (h) => h.stream().park?.jumps ?? []);
  const out: ParkJumpStat[] = [];
  for (const size of ['small', 'medium', 'large']) {
    const j = jumps.find((k) => k.size === size);
    if (j) out.push(j);
  }
  return out;
}

async function shootJumps(page: Page, place: string): Promise<void> {
  if (!dir) return;
  const ground = async (x: number, z: number): Promise<number> => (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? 0;
  const jumps = await firstOfEachSize(page);
  const trails = await call(page, (h) => h.stream().trails.map((t) => ({ points: t.points })));
  console.log(`JUMP_STILLS ${place} ${JSON.stringify(jumps.map((j) => ({ size: j.size, lipU: j.lipU, len: j.len })))}`);
  for (const j of jumps) {
    // The lip, in the world: the feature runs len along (dirX, dirZ) centred on (x, z), the lip lipU from its start.
    const lipX = j.x + j.dirX * (j.lipU - j.len / 2);
    const lipZ = j.z + j.dirZ * (j.lipU - j.len / 2);
    // The rider comes down the run, which bends: walk back up its line from the lip (straight back along the
    // jump where no run is found near it).
    const run = nearestRun(trails, lipX, lipZ);
    for (const d of DISTANCES_M) {
      const board = run && d > 20 ? walk(run.line, run.i, -d) : { x: lipX - j.dirX * d, z: lipZ - j.dirZ * d, dx: j.dirX, dz: j.dirZ };
      const bx = board.x;
      const bz = board.z;
      const cx = bx - board.dx * CAM_BACK_M;
      const cz = bz - board.dz * CAM_BACK_M;
      const ahead = run && d > 20 ? walk(run.line, run.i, -d + LOOK_AHEAD_M) : { x: bx + board.dx * LOOK_AHEAD_M, z: bz + board.dz * LOOK_AHEAD_M };
      const tx = ahead.x;
      const tz = ahead.z;
      const pos: V3 = [cx, (await ground(cx, cz)) + CAM_UP_M, cz];
      const target: V3 = [tx, (await ground(tx, tz)) + 1, tz];
      await call(page, (h, a) => h.view((a as V3[])[0] ?? null, (a as V3[])[1]), [pos, target]);
      await page.waitForTimeout(settleMs);
      await page.screenshot({ path: join(dir, `${place}-${j.size}-${d}m-${tag}.png`) });
    }
  }
}

test('jump approach stills at whistler', async ({ page }) => {
  test.skip(!only.includes('whistler'));
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors = await open(page, `/?peak=whistler&mode=free&quality=${quality}`);
  await shootJumps(page, 'whistler');
  if (errors.length > 0) throw new Error(`Page errors: ${errors.join(' | ')}`);
});

test('jump approach stills on the bench course', async ({ page }) => {
  test.skip(!only.includes('bench'));
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors = await open(page, `/?course=bench&quality=${quality}`);
  await shootJumps(page, 'bench');
  if (errors.length > 0) throw new Error(`Page errors: ${errors.join(' | ')}`);
});

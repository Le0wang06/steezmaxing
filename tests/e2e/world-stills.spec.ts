// Fixed-camera stills of the same four views, for before-and-after looks at
// the rendering. Only runs with STILLS_DIR set:
//   STILLS_DIR=/path STILLS_TAG=after STILLS_QUALITY=high npx playwright test world-stills
// Views are placed from the start spot and its fall line, so they land on the
// same ground whatever the renderer does.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['STILLS_DIR'];
const tag = process.env['STILLS_TAG'] ?? 'after';
const peak = process.env['STILLS_PEAK'] ?? 'mount-hood';
const quality = process.env['STILLS_QUALITY'];
/** Milliseconds to let a view settle (streamed chunks and trees arrive in the background). */
const settleMs = Number(process.env['STILLS_SETTLE_MS'] ?? 2500);

type V3 = [number, number, number];

interface Hook {
  start(): { x: number; y: number; z: number; heading: number; fallLine: V3[] } | null;
  heightAt(x: number, z: number): number | null;
  nearestTree(x: number, z: number): [number, number, number, number] | null;
  view(pos: V3 | null, target?: V3): void;
  stampTrail(s: { x: number; z: number; dirX: number; dirZ: number; width: number; depth: number }): void;
  followTrail(x: number, z: number): void;
}

test.skip(!dir, 'set STILLS_DIR to take stills');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(10 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

test('stills of four fixed views', async ({ page }) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const q = quality ? `&quality=${quality}` : '';
  await page.goto(`/?peak=${peak}${q}`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await page.addStyleTag({ content: '#hud { display: none !important; }' });
  const start = await call(page, (h) => h.start());
  if (!start) throw new Error('No start spot');
  const ground = async (x: number, z: number): Promise<number> =>
    (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? start.y;

  const dx = Math.cos(start.heading);
  const dz = Math.sin(start.heading);
  const views: Array<{ name: string; pos: V3; target: V3 }> = [];

  // 1. The start view, roughly where the chase camera sits.
  views.push({
    name: 'start',
    pos: [start.x - dx * 7, (await ground(start.x - dx * 7, start.z - dz * 7)) + 3.2, start.z - dz * 7],
    target: [start.x + dx * 4, start.y + 0.9, start.z + dz * 4],
  });

  // 2. Mid-run, looking downhill along the fall line.
  const fl = start.fallLine;
  const i = Math.floor(fl.length * 0.45);
  const p = fl[i] ?? [start.x, start.y, start.z];
  const q2 = fl[Math.min(fl.length - 1, i + 6)] ?? p;
  let ex = q2[0] - p[0];
  let ez = q2[2] - p[2];
  const el = Math.hypot(ex, ez) || 1;
  ex /= el;
  ez /= el;
  const ahead: [number, number] = [p[0] + ex * 90, p[2] + ez * 90];
  views.push({
    name: 'downhill',
    pos: [p[0] - ex * 10, (await ground(p[0] - ex * 10, p[2] - ez * 10)) + 5, p[2] - ez * 10],
    target: [ahead[0], await ground(ahead[0], ahead[1]), ahead[1]],
  });

  // 3. Across to distant peaks: from above the start, out over the valley and turned off the fall line.
  const a = start.heading + 0.7;
  views.push({
    name: 'distant',
    pos: [start.x - dx * 15, start.y + 30, start.z - dz * 15],
    target: [start.x + Math.cos(a) * 8000, start.y - 700, start.z + Math.sin(a) * 8000],
  });

  // 4. Forest close-up: the tree nearest the bottom of the fall line, seen from uphill.
  const last = fl[fl.length - 1] ?? p;
  const tree = await call(page, (h, arg) => h.nearestTree((arg as number[])[0] ?? 0, (arg as number[])[1] ?? 0), [last[0], last[2]]);
  if (tree) {
    const cx = tree[0] - ex * 26 + ez * 6;
    const cz = tree[2] - ez * 26 - ex * 6;
    views.push({
      name: 'forest',
      pos: [cx, (await ground(cx, cz)) + 3.5, cz],
      target: [tree[0], tree[1] + tree[3] * 0.4, tree[2]],
    });
  }

  for (const v of views) {
    await call(page, (h, arg) => {
      const { pos, target } = arg as { pos: V3; target: V3 };
      h.view(pos, target);
    }, { pos: v.pos, target: v.target });
    await page.waitForTimeout(settleMs);
    await page.screenshot({ path: join(dir, `${tag}-${v.name}.png`) });
    console.log(`STILL ${tag}-${v.name} pos=${v.pos.map((n) => n.toFixed(0)).join(',')}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
});

interface Stamp {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  width: number;
  depth: number;
}

/** A track along a path (u along the slope, v across), stamped every `step` metres like the physics would. */
function track(o: { x: number; z: number; ex: number; ez: number }, path: (u: number) => number, length: number, width: number, depth: number, offset = 0): Stamp[] {
  const out: Stamp[] = [];
  const step = 0.2;
  for (let u = 0; u < length; u += step) {
    const v = path(u) + offset;
    const v2 = path(u + step) + offset;
    // Along the slope is (ex, ez); across is (-ez, ex).
    const dx = o.ex * step + -o.ez * (v2 - v);
    const dz = o.ez * step + o.ex * (v2 - v);
    const dl = Math.hypot(dx, dz);
    out.push({ x: o.x + o.ex * u - o.ez * v, z: o.z + o.ez * u + o.ex * v, dirX: dx / dl, dirZ: dz / dl, width, depth });
  }
  return out;
}

test('stills of pressed tracks: a snowboard S-carve and a pair of skis', async ({ page }) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(`/?peak=${peak}&quality=${quality ?? 'high'}`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await page.addStyleTag({ content: '#hud { display: none !important; }' });
  const start = await call(page, (h) => h.start());
  if (!start) throw new Error('No start spot');
  // A spot a third of the way down the fall line, and the downhill direction there.
  const fl = start.fallLine;
  const i = Math.floor(fl.length * 0.3);
  const p = fl[i] ?? [start.x, start.y, start.z];
  const q = fl[Math.min(fl.length - 1, i + 4)] ?? p;
  const el = Math.hypot(q[0] - p[0], q[2] - p[2]) || 1;
  const o = { x: p[0], z: p[2], ex: (q[0] - p[0]) / el, ez: (q[2] - p[2]) / el };
  const ground = async (x: number, z: number): Promise<number> =>
    (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? p[1];

  const shots: Array<{ name: string; stamps: Stamp[] }> = [
    // Snowboard: one wide (30 cm) carve swinging 4 m either side, pressed 8 cm.
    { name: 'trail-board', stamps: track(o, (u) => 4 * Math.sin(u * 0.2), 34, 0.3, 0.08) },
    // Skis: two narrow (8 cm) lines 25 cm apart, gentle turns, pressed 6 cm.
    {
      name: 'trail-skis',
      stamps: [
        ...track(o, (u) => 2.2 * Math.sin(u * 0.15), 34, 0.08, 0.06, -0.125),
        ...track(o, (u) => 2.2 * Math.sin(u * 0.15), 34, 0.08, 0.06, 0.125),
      ],
    },
  ];
  for (const shot of shots) {
    // Clear the previous tracks by recentring far away and back (no public clear needed here).
    await call(page, (h, a) => h.followTrail((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [o.x + o.ex * 15, o.z + o.ez * 15]);
    await page.evaluate(() => (window as unknown as { __steez: { clearTrails?: () => void } }).__steez.clearTrails?.());
    for (let k = 0; k < shot.stamps.length; k += 120) {
      await call(page, (h, a) => {
        for (const s of a as Stamp[]) h.stampTrail(s);
      }, shot.stamps.slice(k, k + 120));
      await page.waitForTimeout(60);
    }
    // Looking down the tracks from just behind and above their start.
    const cx = o.x - o.ex * 5;
    const cz = o.z - o.ez * 5;
    const tx = o.x + o.ex * 14;
    const tz = o.z + o.ez * 14;
    const pos: V3 = [cx, (await ground(cx, cz)) + 2.6, cz];
    const target: V3 = [tx, await ground(tx, tz), tz];
    await call(page, (h, a) => {
      const { pos: ps, target: tg } = a as { pos: V3; target: V3 };
      h.view(ps, tg);
    }, { pos, target });
    await page.waitForTimeout(settleMs);
    await page.screenshot({ path: join(dir, `${tag}-${shot.name}.png`) });
    console.log(`STILL ${tag}-${shot.name}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
});

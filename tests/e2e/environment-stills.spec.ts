// Fixed-camera stills of the world close to the rider, for before-and-after looks at the terrain
// detail, the scatter (rocks, trees, resort props) and the off-piste features. Only runs with
// ENV_STILLS_DIR set:
//   ENV_STILLS_DIR=/path ENV_STILLS_TAG=before ENV_STILLS_PEAKS=matterhorn,whistler STEEZ_PORT=5203 npx playwright test environment-stills
// Every view is placed from the start spot, its fall line and the mountain's data package, never from
// anything the environment draws, so the same spots are shot before and after a change.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['ENV_STILLS_DIR'];
const tag = process.env['ENV_STILLS_TAG'] ?? 'after';
const peaks = (process.env['ENV_STILLS_PEAKS'] ?? 'matterhorn,whistler,mount-hood').split(',').filter(Boolean);
const quality = process.env['ENV_STILLS_QUALITY'] ?? 'high';
/** Milliseconds to let a view settle (streamed tiles, trees and scatter arrive in the background). */
const settleMs = Number(process.env['ENV_STILLS_SETTLE_MS'] ?? 3000);

type V3 = [number, number, number];

interface Hook {
  start(): { x: number; y: number; z: number; heading: number; fallLine: V3[] } | null;
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
  gl(): { calls: number; triangles: number };
}

interface PackageLift {
  type: string;
  pts: number[];
}

test.skip(!dir, 'set ENV_STILLS_DIR to take stills');
test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

for (const peak of peaks) {
  test(`environment stills at ${peak}`, async ({ page }) => {
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto(`/?peak=${peak}&mode=free&quality=${quality}`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
    await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
    const start = await call(page, (h) => h.start());
    if (!start) throw new Error('No start spot');
    const ground = async (x: number, z: number): Promise<number> =>
      (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? start.y;

    const fl = start.fallLine;
    const at = (f: number): V3 => fl[Math.min(fl.length - 1, Math.max(0, Math.floor(fl.length * f)))] ?? [start.x, start.y, start.z];
    const dirAt = (f: number): [number, number] => {
      const p = at(f);
      const q = at(f + 0.04);
      const l = Math.hypot(q[0] - p[0], q[2] - p[2]) || 1;
      return [(q[0] - p[0]) / l, (q[2] - p[2]) / l];
    };
    const views: Array<{ name: string; pos: V3; target: V3 }> = [];

    // 1. The chase camera's view at the start.
    const dx = Math.cos(start.heading);
    const dz = Math.sin(start.heading);
    views.push({
      name: 'start',
      pos: [start.x - dx * 7, (await ground(start.x - dx * 7, start.z - dz * 7)) + 3.2, start.z - dz * 7],
      target: [start.x + dx * 12, start.y - 1, start.z + dz * 12],
    });

    // 2. Rider's eye off the line: 90 m to the side of the fall line a third of the way down, looking down and across.
    {
      const p = at(0.33);
      const [ex, ez] = dirAt(0.33);
      const sx = p[0] - ez * 90;
      const sz = p[2] + ex * 90;
      const tx = sx + ex * 70 + ez * 25;
      const tz = sz + ez * 70 - ex * 25;
      views.push({ name: 'offpiste', pos: [sx, (await ground(sx, sz)) + 1.8, sz], target: [tx, (await ground(tx, tz)) + 1, tz] });
    }

    // 3. Close to the snow: 1.2 m up, looking 25 m down the fall line halfway down the run.
    {
      const p = at(0.5);
      const [ex, ez] = dirAt(0.5);
      const tx = p[0] + ex * 25;
      const tz = p[2] + ez * 25;
      views.push({ name: 'snow', pos: [p[0], (await ground(p[0], p[2])) + 1.2, p[2]], target: [tx, await ground(tx, tz), tz] });
    }

    // 4. The lift nearest the start in the mountain's data package, seen from beside its middle (if it has lifts).
    const lifts = await page.evaluate(async (id) => {
      const r = await fetch(`/mountains/${id}.json`);
      if (!r.ok) return [] as PackageLift[];
      const j = (await r.json()) as { lifts?: PackageLift[] };
      return j.lifts ?? [];
    }, peak);
    let best: { p: V3; q: V3; d: number } | null = null;
    for (const l of lifts) {
      const n = Math.floor(l.pts.length / 3);
      if (n < 2) continue;
      const a: V3 = [l.pts[0] ?? 0, l.pts[2] ?? 0, l.pts[1] ?? 0];
      const b: V3 = [l.pts[(n - 1) * 3] ?? 0, l.pts[(n - 1) * 3 + 2] ?? 0, l.pts[(n - 1) * 3 + 1] ?? 0];
      const mx = (a[0] + b[0]) / 2;
      const mz = (a[2] + b[2]) / 2;
      const d = Math.hypot(mx - start.x, mz - start.z);
      if (Math.hypot(b[0] - a[0], b[2] - a[2]) > 150 && (!best || d < best.d)) best = { p: a, q: b, d };
    }
    if (best) {
      const mx = (best.p[0] + best.q[0]) / 2;
      const mz = (best.p[2] + best.q[2]) / 2;
      const lx = best.q[0] - best.p[0];
      const lz = best.q[2] - best.p[2];
      const l = Math.hypot(lx, lz) || 1;
      const cx = mx - (lz / l) * 60 - (lx / l) * 60;
      const cz = mz + (lx / l) * 60 - (lz / l) * 60;
      views.push({ name: 'lift', pos: [cx, (await ground(cx, cz)) + 6, cz], target: [mx, (await ground(mx, mz)) + 8, mz] });
    }

    // 5. The free-ride starter line (after the change only): from 30 m above its first kicker row, beside it.
    const starter = await page.evaluate(() => {
      const w = window as unknown as { __steez: { stream(): { starter?: Array<{ kind: string; x: number; z: number; dirX: number; dirZ: number }> } } };
      return w.__steez.stream().starter ?? [];
    });
    const kicker = starter.find((f) => f.kind === 'kicker');
    if (kicker) {
      const cx = kicker.x - kicker.dirX * 30 + kicker.dirZ * 10;
      const cz = kicker.z - kicker.dirZ * 30 - kicker.dirX * 10;
      const tx = kicker.x + kicker.dirX * 12;
      const tz = kicker.z + kicker.dirZ * 12;
      views.push({ name: 'kickers', pos: [cx, (await ground(cx, cz)) + 3, cz], target: [tx, await ground(tx, tz), tz] });
    }

    for (const v of views) {
      await call(page, (h, arg) => {
        const { pos, target } = arg as { pos: V3; target: V3 };
        h.view(pos, target);
      }, { pos: v.pos, target: v.target });
      await page.waitForTimeout(settleMs);
      const file = join(dir, `${peak}-${v.name}-${tag}.png`);
      await page.screenshot({ path: file });
      const gl = await call(page, (h) => h.gl());
      console.log(`STILL ${file} pos=${v.pos.map((n) => n.toFixed(0)).join(',')} calls=${gl.calls} triangles=${gl.triangles}`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  });
}

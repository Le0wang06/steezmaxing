// Stills from autopilot races on a paused clock, at fixed seconds of riding, plus a look across at
// the steep slopes around the start. For before-and-after looks at the snow at speed (where it read
// as sand) and at grazing far slopes. Only runs with RSTILLS_DIR set:
//   RSTILLS_DIR=/path RSTILLS_TAG=before STEEZ_PORT=5188 npx playwright test race-stills
// RSTILLS_RUNS=matterhorn,aoraki-ski picks the runs, RSTILLS_AT=2,8,12 the ride seconds.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['RSTILLS_DIR'];
const tag = process.env['RSTILLS_TAG'] ?? 'after';
const at = (process.env['RSTILLS_AT'] ?? '2,8,12').split(',').map(Number).filter((s) => s > 0);
const RUNS: Array<{ name: string; query: string }> = [
  { name: 'matterhorn', query: 'peak=matterhorn&mode=race&quality=high' },
  { name: 'aoraki-ski', query: 'peak=aoraki&mode=race&quality=high&discipline=ski' },
];
const only = process.env['RSTILLS_RUNS']?.split(',') ?? null;

type V3 = [number, number, number];

interface Hook {
  rider(): { time: number; speedKmh: number; x: number; y: number; z: number } | null;
  start(): { x: number; y: number; z: number; heading: number } | null;
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
}

test.skip(!dir, 'set RSTILLS_DIR to take the race stills');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

for (const run of RUNS.filter((r) => !only || only.includes(r.name))) {
  test(`race stills: ${run.name}`, async ({ page }) => {
    const out = dir as string;
    mkdirSync(out, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    // A paused clock steps the ride at an exact 60 frames per second, so the same run gives the same frames.
    await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
    await page.goto(`/?${run.query}&autopilot=1`);
    for (let k = 0; k < 900; k++) {
      if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
      await page.clock.runFor(50);
      await page.waitForTimeout(100);
    }
    if ((await page.evaluate(() => document.body.dataset['state'])) !== 'playing') throw new Error('Ride never started');
    await page.addStyleTag({ content: '#hud { display: none !important; }' });
    for (const s of at) {
      for (let k = 0; k < 2000; k++) {
        const r = await call(page, (h) => h.rider());
        if (!r || r.time >= s) break;
        await page.clock.runFor(100);
      }
      const r = await call(page, (h) => h.rider());
      await page.screenshot({ path: join(out, `${tag}-race-${run.name}-${s}s.png`) });
      console.log(`RACE ${JSON.stringify({ run: run.name, at: s, time: r?.time, speedKmh: r?.speedKmh })}`);
    }
    // Across at the steepest ground 1.5 to 4 km from the start: grazing rock and snow far off.
    const start = await call(page, (h) => h.start());
    if (start) {
      const pts: number[][] = [];
      for (let i = -16; i <= 16; i++) for (let j = -16; j <= 16; j++) pts.push([start.x + i * 250, start.z + j * 250]);
      const res = await call(page, (h, a) => {
        const o: number[][] = [];
        for (const [x, z] of a as number[][]) {
          const c = h.heightAt(x ?? 0, z ?? 0);
          const ex = h.heightAt((x ?? 0) + 20, z ?? 0);
          const ez = h.heightAt(x ?? 0, (z ?? 0) + 20);
          if (c !== null && ex !== null && ez !== null) o.push([x ?? 0, z ?? 0, Math.hypot(ex - c, ez - c) / 20, c]);
        }
        return o;
      }, pts);
      let best: number[] | null = null;
      for (const p of res) {
        const d = Math.hypot((p[0] ?? 0) - start.x, (p[1] ?? 0) - start.z);
        if (d < 1500 || d > 4000) continue;
        if (!best || (p[2] ?? 0) > (best[2] ?? 0)) best = p;
      }
      if (best) {
        await call(page, (h, a) => {
          const { p, t } = a as { p: V3; t: V3 };
          h.view(p, t);
        }, { p: [start.x, start.y + 250, start.z] as V3, t: [best[0] ?? 0, best[3] ?? 0, best[1] ?? 0] as V3 });
        // A few rendered frames on the paused clock for streaming to catch up.
        for (let k = 0; k < 30; k++) {
          await page.clock.runFor(100);
          await page.waitForTimeout(30);
        }
        await page.screenshot({ path: join(out, `${tag}-race-${run.name}-steep.png`) });
        console.log(`STEEP ${JSON.stringify({ run: run.name, x: best[0], z: best[1], slopeDeg: Math.round((Math.atan(best[2] ?? 0) * 180) / Math.PI) })}`);
      }
    }
    if (errors.length) throw new Error(errors.join('\n'));
  });
}

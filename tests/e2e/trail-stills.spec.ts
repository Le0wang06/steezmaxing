// Stills of the mapped runs as the game lays them (public/trails/<id>.json, src/terrain/realRuns.ts): a look
// down over the network from above the start, each chosen run's trailhead sign, and chase-camera views 400 m and
// 1500 m into the run. Only runs with TRAIL_STILLS_DIR set:
//   TRAIL_STILLS_DIR=/path CI=1 STEEZ_PORT=5216 npx playwright test trail-stills
// The runs and signs are read from the streamer's stats, so the same spec shoots whatever the code under test lays.
// It also prints where the trails came from and the time the network took (TRAIL_STILLS lines).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const dir = process.env['TRAIL_STILLS_DIR'];
const tag = process.env['TRAIL_STILLS_TAG'] ?? 'after';
const quality = process.env['TRAIL_STILLS_QUALITY'] ?? 'medium';
const settleMs = Number(process.env['TRAIL_STILLS_SETTLE_MS'] ?? 3500);

/** Peaks and the runs to shoot on each (the first runs laid where none are named). */
const PEAKS: ReadonlyArray<{ id: string; runs: readonly string[] }> = [
  { id: 'whistler', runs: ['Peak to Creek', 'Dave Murray Downhill', "Franz's"] },
  { id: 'mammoth-mountain', runs: [] },
  { id: 'matterhorn', runs: [] },
];
const only = (process.env['TRAIL_STILLS_ONLY'] ?? PEAKS.map((p) => p.id).join(',')).split(',');

/** Chase camera behind and above the board (camera.ts at about 55 km/h), looking this far ahead. */
const CAM_BACK_M = 4.8;
const CAM_UP_M = 1.8;
const LOOK_AHEAD_M = 25;

type V3 = [number, number, number];
type Line = ReadonlyArray<readonly [number, number]>;

interface TrailStat {
  name: string;
  cls: string;
  osm: number;
  leadInM: number;
  lengthM: number;
  points: Array<[number, number]>;
}

interface Hook {
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
  stream(): {
    trails: TrailStat[];
    trailSource: string;
    runsWaitMs: number;
    networkMs: number;
    runSigns: Array<{ name: string; cls: string; x: number; z: number; yaw: number }>;
  };
}

test.skip(!dir, 'set TRAIL_STILLS_DIR to take stills');
test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
test.setTimeout(20 * 60_000);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

/** The point `s` metres along a polyline from its start, and the travel direction there. */
function along(line: Line, s: number): { x: number; z: number; dx: number; dz: number } {
  let left = Math.max(0, s);
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k]!;
    const b = line[k + 1]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6;
    if (left <= l || k + 2 === line.length) {
      const t = Math.min(1, left / l);
      return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / l, dz: (b[1] - a[1]) / l };
    }
    left -= l;
  }
  const p = line[0] ?? [0, 0];
  return { x: p[0], z: p[1], dx: 0, dz: 1 };
}

async function shootPeak(page: Page, peak: { id: string; runs: readonly string[] }): Promise<void> {
  if (!dir) return;
  const ground = async (x: number, z: number): Promise<number> => (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? 0;
  const look = async (name: string, from: { x: number; z: number; up: number }, to: { x: number; z: number; up: number }): Promise<void> => {
    const pos: V3 = [from.x, (await ground(from.x, from.z)) + from.up, from.z];
    const target: V3 = [to.x, (await ground(to.x, to.z)) + to.up, to.z];
    await call(page, (h, a) => h.view((a as V3[])[0] ?? null, (a as V3[])[1]), [pos, target]);
    // Streamed tiles, trees and props arrive in the background around the new view.
    await page.waitForTimeout(settleMs);
    await page.screenshot({ path: join(dir, `${peak.id}-${name}-${tag}.png`) });
  };
  const s = await call(page, (h) => {
    const st = h.stream();
    return { trails: st.trails, trailSource: st.trailSource, runsWaitMs: st.runsWaitMs, networkMs: st.networkMs, runSigns: st.runSigns };
  });
  console.log(
    `TRAIL_STILLS ${peak.id} source=${s.trailSource} trails=${s.trails.length} signs=${s.runSigns.length} networkMs=${Math.round(s.networkMs)} runsWaitMs=${Math.round(s.runsWaitMs)} names=${JSON.stringify(s.trails.map((t) => t.name))}`,
  );
  expect(s.trailSource).toBe('osm');
  expect(s.runSigns.length).toBeGreaterThan(0);

  // Over the start: the first run's first 600 m below, from 120 m up.
  const first = s.trails[0]!;
  const top = along(first.points, 0);
  const down = along(first.points, 600);
  await look('overview', { x: top.x - top.dx * 80, z: top.z - top.dz * 80, up: 120 }, { x: down.x, z: down.z, up: 0 });

  const named = s.trails.filter((t) => t.name && t.osm > 0);
  const chosen = peak.runs.length > 0 ? peak.runs.map((n) => named.find((t) => t.name === n)).filter((t) => t !== undefined) : named.slice(0, 2);
  expect(chosen.length, 'runs to shoot').toBeGreaterThan(0);
  for (const t of chosen) {
    const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    // Its sign, as a rider coming down sees it: 14 m in front of its face (which looks along (-sin yaw, cos yaw)), a
    // little to the run's side of it.
    const sign = s.runSigns.find((sg) => sg.name === t.name);
    if (sign) {
      const fx = -Math.sin(sign.yaw);
      const fz = Math.cos(sign.yaw);
      await look(`${slug}-sign`, { x: sign.x + fx * 14 + fz * 4, z: sign.z + fz * 14 - fx * 4, up: CAM_UP_M }, { x: sign.x, z: sign.z, up: 1.9 });
    }
    // Chase views on the mapped run itself.
    for (const into of [400, 1500]) {
      if (t.leadInM + into > t.lengthM - 50) continue;
      const b = along(t.points, t.leadInM + into);
      const a = along(t.points, t.leadInM + into + LOOK_AHEAD_M);
      await look(`${slug}-${into}m`, { x: b.x - b.dx * CAM_BACK_M, z: b.z - b.dz * CAM_BACK_M, up: CAM_UP_M }, { x: a.x, z: a.z, up: 1 });
    }
  }
}

for (const peak of PEAKS) {
  test(`mapped run stills at ${peak.id}`, async ({ page }) => {
    test.skip(!only.includes(peak.id));
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
      if (m.text().startsWith('TRAIL_STILLS')) console.log(m.text());
    });
    await page.goto(`/?peak=${peak.id}&mode=free&quality=${quality}`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
    await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
    await shootPeak(page, peak);
    if (errors.length > 0) throw new Error(`Page errors: ${errors.join(' | ')}`);
  });
}

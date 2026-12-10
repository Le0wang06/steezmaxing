// Rendering (agent 07): before-and-after stills of the look, a GPU-synced frame-time bench per quality
// preset, and an always-on smoke check of the speed effects.
//
//   RSTILLS_DIR=/path RSTILLS_TAG=before STEEZ_PORT=5207 npx playwright test rendering -g stills
//   RBENCH=1 RBENCH_RUNS=3 RBENCH_TAG=before STEEZ_PORT=5207 npx playwright test rendering -g bench
//
// Stills: for each peak (RSTILLS_PEAKS, default matterhorn,whistler,aoraki) at RSTILLS_QUALITY (default
// high), three views placed from the start spot and its fall line, so they land on the same ground
// whatever the renderer does: `chase` (behind and above the start, down the fall line), `vista` (higher
// up, out along the fall line, for aerial perspective) and `across` (side-on to the fall line, towards
// the sun's side, so sunlit and shaded slopes share a frame). With RSTILLS_SPEED set (m/s) a fourth
// still, `speed`, is the chase view with the speed effects driven at that speed.
//
// Bench: for each preset (RBENCH_PRESETS, default high,medium,low), RBENCH_RUNS page loads of the
// Matterhorn start; each freezes the chase view, lets streaming settle, warms up, then times
// `benchRender(120)` (each frame read back, so the GPU finishes it). High uses the studio window
// (1512x860 at device pixel ratio 2), medium and low 1080p at ratio 1, as PERFORMANCE_BUDGET does.
// RBENCH_SPEED (m/s) drives the speed effects during the timing.

import { mkdirSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];

interface Hook {
  start(): { x: number; y: number; z: number; heading: number; fallLine: V3[] } | null;
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
  benchRender(frames?: number): number;
  sun(): { azimuthDeg: number; elevationDeg: number } | null;
  nearestTree(x: number, z: number): [number, number, number, number] | null;
  gl(): { renderer: string; calls: number; triangles: number };
  quality(): { level: string };
}

interface RenderHook {
  speedFx(): { speed: number; source: string; amount: number; blur: number; enabled: boolean; fovKickDeg: number };
  setSpeed(mps: number | null): void;
}

const stillsDir = process.env['RSTILLS_DIR'] ?? '';
const stillsTag = process.env['RSTILLS_TAG'] ?? 'after';
const stillsQuality = process.env['RSTILLS_QUALITY'] ?? 'high';
const stillsPeaks = (process.env['RSTILLS_PEAKS'] ?? 'matterhorn,whistler,aoraki').split(',');
const stillsSpeed = Number(process.env['RSTILLS_SPEED'] ?? 0);
const benchOn = process.env['RBENCH'] === '1';
const benchRuns = Number(process.env['RBENCH_RUNS'] ?? 3);
const benchPresets = (process.env['RBENCH_PRESETS'] ?? 'high,medium,low').split(',');
const benchTag = process.env['RBENCH_TAG'] ?? 'after';
const benchSpeed = Number(process.env['RBENCH_SPEED'] ?? 0);

async function call<T>(page: Page, fn: (h: Hook, arg: unknown) => T, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([src, a]) => new Function('h', 'a', `return (${src})(h, a)`)((window as unknown as { __steez: Hook }).__steez, a),
    [fn.toString(), arg] as const,
  ) as Promise<T>;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
  });
  return errors;
}

async function ride(page: Page, peak: string, quality: string): Promise<void> {
  await page.goto(`/?peak=${peak}&mode=free&quality=${quality}`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
}

interface Views {
  chase: [V3, V3];
  vista: [V3, V3];
  across: [V3, V3];
  /** Up into the sky 40 degrees round from the sun, 16 degrees above the level: the dome, the clouds and the glow. */
  sky: [V3, V3];
  /** The nearest tree to a point 120 m down the fall line, from 30 m on its sunlit side, 4 m up: the near conifer. */
  trees: [V3, V3] | null;
}

/** Camera placements from the start and its fall line (the same ground on every build). */
async function views(page: Page): Promise<Views> {
  const start = await call(page, (h) => h.start());
  if (!start) throw new Error('No start spot');
  const ground = async (x: number, z: number): Promise<number> =>
    (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? start.y;
  const line = start.fallLine;
  const far = line[Math.min(line.length - 1, Math.floor(line.length * 0.5))] ?? line[line.length - 1];
  if (!far) throw new Error('No fall line');
  const dx0 = far[0] - start.x;
  const dz0 = far[2] - start.z;
  const l = Math.hypot(dx0, dz0) || 1;
  const ex = dx0 / l;
  const ez = dz0 / l;
  const cx = start.x - ex * 9;
  const cz = start.z - ez * 9;
  const ax = start.x + ex * 60;
  const az = start.z + ez * 60;
  const chase: [V3, V3] = [
    [cx, (await ground(cx, cz)) + 3.6, cz],
    [ax, (await ground(ax, az)) + 1, az],
  ];
  const vx = start.x + ex * 2500;
  const vz = start.z + ez * 2500;
  const vista: [V3, V3] = [
    [start.x - ex * 20, (await ground(start.x - ex * 20, start.z - ez * 20)) + 40, start.z - ez * 20],
    [vx, (await ground(vx, vz)) + 150, vz],
  ];
  // Side-on: turn towards whichever side of the fall line the sun is on, looking 30 degrees down-slope.
  const sun = await call(page, (h) => h.sun());
  const az0 = ((sun?.azimuthDeg ?? 0) * Math.PI) / 180;
  const sx = Math.cos(az0);
  const sz = Math.sin(az0);
  const side = -ez * sx + ex * sz > 0 ? 1 : -1;
  const px = -ez * side;
  const pz = ex * side;
  const tx = start.x + (px * 0.87 + ex * 0.5) * 900;
  const tz = start.z + (pz * 0.87 + ez * 0.5) * 900;
  const across: [V3, V3] = [
    [start.x, (await ground(start.x, start.z)) + 6, start.z],
    [tx, (await ground(tx, tz)) + 30, tz],
  ];
  const skyAz = az0 + (40 * Math.PI) / 180;
  const sy0 = (await ground(start.x, start.z)) + 10;
  const sky: [V3, V3] = [
    [start.x, sy0, start.z],
    [start.x + Math.cos(skyAz) * 2000, sy0 + Math.tan((16 * Math.PI) / 180) * 2000, start.z + Math.sin(skyAz) * 2000],
  ];
  const tx0 = start.x + ex * 120;
  const tz0 = start.z + ez * 120;
  const tree = await call(page, (h, a) => h.nearestTree((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [tx0, tz0]);
  let trees: [V3, V3] | null = null;
  if (tree) {
    const [tx, ty, tz, th] = tree;
    const cx2 = tx + sx * 30;
    const cz2 = tz + sz * 30;
    trees = [
      [cx2, (await ground(cx2, cz2)) + 4, cz2],
      [tx, ty + th * 0.45, tz],
    ];
  }
  return { chase, vista, across, sky, trees };
}

async function look(page: Page, v: [V3, V3]): Promise<void> {
  await call(page, (h, a) => {
    const [p, t] = a as [V3, V3];
    h.view(p, t);
  }, v);
}

async function setSpeed(page: Page, mps: number | null): Promise<boolean> {
  return page.evaluate((s) => {
    const r = (window as unknown as { __steezRender?: RenderHook }).__steezRender;
    if (!r) return false;
    r.setSpeed(s);
    return true;
  }, mps);
}

async function speedState(page: Page): Promise<ReturnType<RenderHook['speedFx']>> {
  return page.evaluate(() => (window as unknown as { __steezRender: RenderHook }).__steezRender.speedFx());
}

test.describe('speed effects', () => {
  test('follow the rider on a real ride, take a game speed, and switch off', async ({ page }) => {
    test.setTimeout(180_000);
    const errors = collectErrors(page);
    await page.goto('/?peak=matterhorn&autopilot=1&mode=race&quality=high');
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 150_000 });
    // Ride until the autopilot is moving properly, then check the speed effects use the rider's own speed.
    await page.waitForFunction(() => ((window as unknown as { __steez: { rider(): { speedKmh: number } | null } }).__steez.rider()?.speedKmh ?? 0) > 45, null, { timeout: 60_000 });
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(400);
      const rider = await page.evaluate(() => (window as unknown as { __steez: { rider(): { speedKmh: number } | null } }).__steez.rider()?.speedKmh ?? 0);
      const fx = await speedState(page);
      expect(fx.source).toBe('game');
      pairs.push([rider / 3.6, fx.speed]);
    }
    const mean = (k: 0 | 1): number => pairs.reduce((a, p) => a + p[k], 0) / pairs.length;
    console.log(`SPEEDFX rider ${mean(0).toFixed(1)} m/s, camera-measured ${mean(1).toFixed(1)} m/s`);
    expect(mean(1)).toBeGreaterThan(mean(0) * 0.7);
    expect(mean(1)).toBeLessThan(mean(0) * 1.3);
    const riding = await speedState(page);
    expect(riding.enabled).toBe(true);
    expect(riding.amount).toBeGreaterThan(0);

    // The player's switch.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:speed-fx', { detail: false })));
    await page.waitForTimeout(200);
    const off = await speedState(page);
    expect(off.amount).toBe(0);
    expect(off.fovKickDeg).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:speed-fx', { detail: true })));
    await page.waitForTimeout(200);
    expect((await speedState(page)).blur).toBeGreaterThan(0);
    // The game's own reduced-motion setting (the camera options) takes the blur and the kick away too.
    const setReduced = (on: boolean): Promise<void> =>
      page.evaluate(
        async ([url, value]) => {
          const cam = (await import(/* @vite-ignore */ url as string)) as { setCameraOptions(o: { reducedMotion: boolean }): unknown };
          cam.setCameraOptions({ reducedMotion: value as boolean });
        },
        ['/src/camera/camera.ts', on] as const,
      );
    await setReduced(true);
    await page.waitForTimeout(200);
    const reduced = await speedState(page);
    expect(reduced.amount).toBeGreaterThan(0);
    expect(reduced.blur).toBe(0);
    expect(reduced.fovKickDeg).toBe(0);
    await setReduced(false);
    expect(errors).toEqual([]);
  });

  test('?speedfx=0 starts with them off, on every preset', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/?peak=matterhorn&quality=low&speedfx=0');
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 100_000 });
    expect((await speedState(page)).enabled).toBe(false);
  });
});

test.describe('stills', () => {
  test.skip(stillsDir === '', 'set RSTILLS_DIR to take the rendering stills');
  test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });

  for (const peak of stillsPeaks) {
    test(`stills ${peak}`, async ({ page }) => {
      test.setTimeout(300_000);
      mkdirSync(stillsDir, { recursive: true });
      const errors = collectErrors(page);
      await ride(page, peak, stillsQuality);
      const v = await views(page);
      for (const name of ['chase', 'vista', 'across', 'sky', 'trees'] as const) {
        const at = v[name];
        if (!at) continue;
        await look(page, at);
        // The sky look is a still of the dome and its clouds: no speed blur from the camera's jump up to it.
        if (name === 'sky') await setSpeed(page, 0);
        await page.waitForTimeout(3500);
        const path = join(stillsDir, `${stillsTag}-${stillsQuality}-${peak}-${name}.png`);
        await page.screenshot({ path });
        const fx = await page.evaluate(() => (window as unknown as { __steezRender?: RenderHook }).__steezRender?.speedFx() ?? null);
        console.log(`STILL ${path} ${JSON.stringify(fx)}`);
        if (name === 'sky') await setSpeed(page, null);
      }
      if (stillsSpeed > 0) {
        await look(page, v.chase);
        if (await setSpeed(page, stillsSpeed)) {
          await page.waitForTimeout(1500);
          const path = join(stillsDir, `${stillsTag}-${stillsQuality}-${peak}-speed.png`);
          await page.screenshot({ path });
          console.log(`STILL ${path}`);
          await setSpeed(page, null);
        }
      }
      expect(errors).toEqual([]);
    });
  }

  // RSTILLS_RIDE=1: three frames of a real autopilot race on the Matterhorn once the rider is fast, so the
  // speed effects are seen as they play (the camera-measured speed, not an override).
  test('stills ride', async ({ page }) => {
    test.skip(process.env['RSTILLS_RIDE'] !== '1', 'set RSTILLS_RIDE=1 for ride stills');
    test.setTimeout(240_000);
    mkdirSync(stillsDir, { recursive: true });
    const errors = collectErrors(page);
    await page.goto(`/?peak=matterhorn&autopilot=1&mode=race&quality=${stillsQuality}`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 150_000 });
    await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
    const minKmh = Number(process.env['RSTILLS_RIDE_KMH'] ?? 75);
    await page.waitForFunction((k) => ((window as unknown as { __steez: { rider(): { speedKmh: number } | null } }).__steez.rider()?.speedKmh ?? 0) > k, minKmh, { timeout: 120_000 });
    for (let i = 0; i < 3; i++) {
      const fx = await page.evaluate(() => (window as unknown as { __steezRender?: RenderHook }).__steezRender?.speedFx() ?? null);
      const path = join(stillsDir, `${stillsTag}-${stillsQuality}-ride-${i}.png`);
      await page.screenshot({ path });
      console.log(`STILL ${path} ${JSON.stringify(fx)}`);
      await page.waitForTimeout(1500);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('bench', () => {
  test.skip(!benchOn, 'set RBENCH=1 to time the renderer');
  for (const preset of benchPresets) {
    test(`bench ${preset}`, async ({ browser }) => {
      test.setTimeout(benchRuns * 240_000);
      const studio = preset === 'high';
      const results: number[] = [];
      let gpu = '';
      let calls = 0;
      for (let run = 0; run < benchRuns; run++) {
        const context = await browser.newContext(
          studio ? { viewport: { width: 1512, height: 860 }, deviceScaleFactor: 2 } : { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
        );
        const page = await context.newPage();
        const errors = collectErrors(page);
        await ride(page, 'matterhorn', preset);
        const v = await views(page);
        await look(page, v.chase);
        await page.waitForTimeout(5000);
        if (benchSpeed > 0) await setSpeed(page, benchSpeed);
        await call(page, (h) => h.benchRender(30));
        const ms = await call(page, (h) => h.benchRender(120));
        const g = await call(page, (h) => h.gl());
        gpu = g.renderer;
        calls = g.calls;
        results.push(ms);
        expect(errors).toEqual([]);
        await context.close();
      }
      const sorted = [...results].sort((a, b) => a - b);
      console.log(
        `RBENCH ${JSON.stringify({ tag: benchTag, preset, speed: benchSpeed, runsMs: results.map((r) => Number(r.toFixed(2))), medianMs: Number((sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(2)), drawCalls: calls, gpu, cpu: cpus()[0]?.model, load: loadavg().map((x) => Number(x.toFixed(1))) })}`,
      );
    });
  }
});

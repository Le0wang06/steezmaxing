// Frame-time and render-cost readings per graphics quality level.
// Only runs with PERF=1:
//   PERF=1 STEEZ_PORT=5181 npx playwright test perf                 # GPU
//   PERF=1 SOFTWARE_GL=1 STEEZ_PORT=5181 npx playwright test perf   # SwiftShader (no GPU)
// PERF_LEVELS=low,medium,high picks the levels (default: all four including auto).

import { test } from '@playwright/test';

const enabled = process.env['PERF'] === '1';
const peak = process.env['PERF_PEAK'] ?? 'mount-hood';
const levels = (process.env['PERF_LEVELS'] ?? 'auto,low,medium,high').split(',').filter(Boolean);
const rideMs = Number(process.env['PERF_RIDE_MS'] ?? 8000);

interface Hook {
  frameStats(last?: number): { frames: number; avgMs: number; p95Ms: number };
  rider(): { time: number; drop: number; speedKmh: number } | null;
  gl(): { renderer: string; triangles: number; calls: number };
  benchRender(frames?: number): number;
  quality?(): unknown;
}

test.skip(!enabled, 'set PERF=1 to measure');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(15 * 60_000);

for (const level of levels) {
  test(`frame time at quality ${level}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.goto(`/?peak=${peak}&autopilot=1&quality=${level}`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
    const t0 = Date.now();
    await page.waitForTimeout(rideMs);
    const wallS = (Date.now() - t0) / 1000;
    const read = <T>(fn: (h: Hook) => T): Promise<T> =>
      page.evaluate((src) => new Function('h', `return (${src})(h)`)((window as unknown as { __steez: Hook }).__steez), fn.toString()) as Promise<T>;
    const stats = await read((h) => h.frameStats(240));
    const rider = await read((h) => h.rider());
    const gl = await read((h) => h.gl());
    const q = await read((h) => (h.quality ? h.quality() : null));
    const benchFrames = process.env['SOFTWARE_GL'] ? 5 : 60;
    const renderMs = await read(new Function(`return (h) => h.benchRender(${benchFrames})`)() as (h: Hook) => number);
    const report = {
      level,
      renderer: gl.renderer,
      triangles: gl.triangles,
      drawCalls: gl.calls,
      renderMsGpuSynced: Number(renderMs.toFixed(2)),
      frameAvgMs: Number(stats.avgMs.toFixed(2)),
      frameP95Ms: Number(stats.p95Ms.toFixed(2)),
      frames: stats.frames,
      // Game seconds per wall second: 1 means real time, below 1 is slow motion.
      gameSpeed: Number(((rider?.time ?? 0) / wallS).toFixed(2)),
      quality: q,
    };
    console.log(`PERF ${JSON.stringify(report)}`);
    if (errors.length) throw new Error(errors.join('\n'));
  });
}

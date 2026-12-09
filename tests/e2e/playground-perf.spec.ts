// What the playable layer (trails, shaped ground, park, markers, banners, masts) costs a frame: paired page
// loads of the same build with `?playground=0` (the layer left out) and without, in ABBA order so drift in
// the machine's state hits both sides alike. Each load freezes the chase view at the Matterhorn start (as
// the rendering bench does), lets streaming settle, warms up, then times `benchRender(120)`.
//
//   PLAY_PERF=1 PLAY_PERF_ROUNDS=6 PLAY_PERF_QUALITY=medium STEEZ_PORT=5203 npx playwright test playground-perf

import { cpus, loadavg } from 'node:os';
import { expect, test, type Page } from '@playwright/test';

type V3 = [number, number, number];

interface Handle {
  start(): { x: number; y: number; z: number; fallLine: V3[] } | null;
  heightAt(x: number, z: number): number | null;
  view(pos: V3 | null, target?: V3): void;
  benchRender(frames?: number): number;
  gl(): { renderer: string; calls: number };
}

const on = process.env['PLAY_PERF'] === '1';
const rounds = Number(process.env['PLAY_PERF_ROUNDS'] ?? 6);
const quality = process.env['PLAY_PERF_QUALITY'] ?? 'medium';
const peak = process.env['PLAY_PERF_PEAK'] ?? 'matterhorn';

async function call<T>(page: Page, fn: (h: Handle, arg: unknown) => T, arg: unknown = null): Promise<T> {
  return page.evaluate(
    ([src, a]) => {
      const h = (window as unknown as { __steez: Handle }).__steez;
      return (new Function('h', 'a', `return (${src as string})(h, a);`) as (h: Handle, a: unknown) => T)(h, a);
    },
    [fn.toString(), arg] as const,
  );
}

async function timeOnce(page: Page, layer: boolean): Promise<{ ms: number; calls: number; gpu: string }> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/?peak=${peak}&mode=free&quality=${quality}${layer ? '' : '&playground=0'}`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 180_000 });
  await page.addStyleTag({ content: '#hud, .hud, #touch { display: none !important; }' });
  const start = await call(page, (h) => h.start());
  if (!start) throw new Error('No start spot');
  const far = start.fallLine[Math.floor(start.fallLine.length / 2)] ?? start.fallLine[start.fallLine.length - 1];
  if (!far) throw new Error('No fall line');
  const l = Math.hypot(far[0] - start.x, far[2] - start.z) || 1;
  const ex = (far[0] - start.x) / l;
  const ez = (far[2] - start.z) / l;
  const ground = async (x: number, z: number): Promise<number> => (await call(page, (h, a) => h.heightAt((a as number[])[0] ?? 0, (a as number[])[1] ?? 0), [x, z])) ?? start.y;
  const cx = start.x - ex * 9;
  const cz = start.z - ez * 9;
  const ax = start.x + ex * 60;
  const az = start.z + ez * 60;
  const pos: V3 = [cx, (await ground(cx, cz)) + 3.6, cz];
  const target: V3 = [ax, (await ground(ax, az)) + 1, az];
  await call(page, (h, a) => h.view((a as V3[])[0] ?? null, (a as V3[])[1]), [pos, target]);
  await page.waitForTimeout(5000);
  await call(page, (h) => h.benchRender(30));
  const ms = await call(page, (h) => h.benchRender(120));
  const g = await call(page, (h) => h.gl());
  expect(errors).toEqual([]);
  return { ms, calls: g.calls, gpu: g.renderer };
}

test('playable layer frame cost (paired A/B)', async ({ browser }) => {
  test.skip(!on, 'set PLAY_PERF=1 to time the playable layer');
  test.setTimeout(rounds * 2 * 120_000);
  const without: number[] = [];
  const withLayer: number[] = [];
  const diffs: number[] = [];
  let callsWithout = 0;
  let callsWith = 0;
  let gpu = '';
  for (let r = 0; r < rounds; r++) {
    // ABBA: even rounds time without first, odd rounds with first.
    const order = r % 2 === 0 ? [false, true] : [true, false];
    const pair: Record<string, number> = {};
    for (const layer of order) {
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const t = await timeOnce(page, layer);
      await context.close();
      gpu = t.gpu;
      if (layer) {
        withLayer.push(t.ms);
        callsWith = t.calls;
      } else {
        without.push(t.ms);
        callsWithout = t.calls;
      }
      pair[String(layer)] = t.ms;
    }
    diffs.push((pair['true'] ?? 0) - (pair['false'] ?? 0));
  }
  const median = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
  const r2 = (a: number[]): number[] => a.map((v) => Number(v.toFixed(2)));
  console.log(
    `PLAYPERF ${JSON.stringify({ peak, quality, withoutMs: r2(without), withMs: r2(withLayer), pairDiffMs: r2(diffs), medianDiffMs: Number(median(diffs).toFixed(2)), drawCalls: { without: callsWithout, with: callsWith }, gpu, cpu: cpus()[0]?.model, load: loadavg().map((x) => Number(x.toFixed(1))) })}`,
  );
});

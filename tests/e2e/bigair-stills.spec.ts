// The big-air jump in the game: the autopilot taking it from the chase camera, frame by frame on a paused clock,
// then the jump from the side. Skipped unless BIGAIR_DIR is set:
//   BIGAIR_DIR=/path BIGAIR_PEAK=whistler [BIGAIR_FRAMES=1] STEEZ_PORT=5203 npx playwright test bigair-stills
// Writes <peak>-chase-NNNN.png every 1/30 s from 3 s before the lip to 2 s after the landing (all of them with
// BIGAIR_FRAMES=1, else every fifth), and <peak>-side.png. Encode the frames with ffmpeg.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const DIR = process.env['BIGAIR_DIR'] ?? '';
const PEAK = process.env['BIGAIR_PEAK'] ?? 'whistler';
const ALL_FRAMES = process.env['BIGAIR_FRAMES'] === '1';

test.skip(DIR === '', 'set BIGAIR_DIR to take big-air stills');
test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

interface Kicker {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  height: number;
}
interface Rider {
  x: number;
  y: number;
  z: number;
  mode: string;
  speedKmh: number;
}
type Steez = { kickers(): Kicker[]; rider(): Rider; view(pos: [number, number, number] | null, target?: [number, number, number]): void; heightAt(x: number, z: number): number | null };

test(`the big air: ${PEAK}`, async ({ page }) => {
  test.setTimeout(20 * 60_000);
  mkdirSync(DIR, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
  await page.goto(`/?peak=${PEAK}&autopilot=1&mode=race&quality=high`);
  for (let k = 0; k < 600; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  const kickers = (await page.evaluate(() => (window.__steez as Steez).kickers())) as Kicker[];
  // The big air is the one tall lip (kickers stand 0.9 to 1.5 m, the big air 2.5 to 3.5 m).
  const k = kickers.find((q) => q.height >= 2.4);
  if (!k) throw new Error(`no big air on ${PEAK}`);
  const rider = async (): Promise<Rider> => (await page.evaluate(() => (window.__steez as Steez).rider())) as Rider;
  const along = (r: Rider): number => (r.x - k.x) * k.dirX + (r.z - k.z) * k.dirZ;
  // Fast-forward (no screenshots) to about 3 s before the lip.
  for (let i = 0; i < 20000; i++) {
    const r = await rider();
    if (along(r) > -(r.speedKmh / 3.6) * 3 - 5) break;
    await page.clock.runFor(100);
  }
  let frame = 0;
  let wasAir = false;
  let landedAt = -1;
  let maxAir = 0;
  let airFrames = 0;
  for (let f = 0; f < 30 * 14; f++) {
    await page.clock.runFor(f % 3 === 2 ? 34 : 33);
    const r = await rider();
    if (r.mode === 'air' && along(r) > -1) {
      wasAir = true;
      airFrames++;
    }
    if (wasAir && r.mode !== 'air' && landedAt < 0) landedAt = f;
    maxAir = Math.max(maxAir, airFrames / 30);
    if (ALL_FRAMES || f % 5 === 0) await page.screenshot({ path: join(DIR, `${PEAK}-chase-${String(frame).padStart(4, '0')}.png`) });
    frame++;
    if (landedAt >= 0 && f - landedAt > 60) break;
  }
  console.log(`BIGAIR ${PEAK}: lip ${k.height.toFixed(2)} m, about ${maxAir.toFixed(2)} s in the air, ${frame} frames`);
  // From the side: across the jump, level with the deck, looking at the knuckle.
  const side: [number, number, number] = [k.x + k.dirX * 22 - k.dirZ * 70, k.y + 4, k.z + k.dirZ * 22 + k.dirX * 70];
  const look: [number, number, number] = [k.x + k.dirX * 22, k.y - 8, k.z + k.dirZ * 22];
  await page.evaluate(([p, t]) => (window.__steez as Steez).view(p, t), [side, look] as const);
  await page.clock.runFor(500);
  await page.screenshot({ path: join(DIR, `${PEAK}-side.png`) });
  await page.evaluate(() => (window.__steez as Steez).view(null));
  expect(wasAir).toBe(true);
  expect(errors).toEqual([]);
});

declare global {
  interface Window {
    __steez?: unknown;
  }
}

// Frame-by-frame recording of an autopilot run on a paused clock.
// Only runs with RECORD_DIR set:
//   RECORD_DIR=/path/to/frames RECORD_PEAK=mount-hood RECORD_SECONDS=20 [RECORD_DISCIPLINE=ski] npx playwright test record
// then encode with ffmpeg (see README).
// RECORD_AIRS=1 makes a trick reel: it rides RECORD_SECONDS of the run and keeps only the airs, from
// 0.4 s before each take-off to 0.8 s after the landing, numbered in one sequence.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';

const dir = process.env['RECORD_DIR'];
const peak = process.env['RECORD_PEAK'] ?? 'mount-hood';
const discipline = process.env['RECORD_DISCIPLINE'] ?? 'snowboard';
const seconds = Number(process.env['RECORD_SECONDS'] ?? 20);
const fps = 30;
const airsOnly = process.env['RECORD_AIRS'] === '1';

test.skip(!dir, 'set RECORD_DIR to record');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(30 * 60_000);

test('record an autopilot run', async ({ page }) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
  await page.goto(`/?peak=${peak}&autopilot=1&discipline=${discipline}`);
  // Tiles load over the real network; nudge the paused clock until the ride starts.
  for (let k = 0; k < 600; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  if ((await page.evaluate(() => document.body.dataset['state'])) !== 'playing') throw new Error('Ride never started');
  const total = Math.round(seconds * fps);
  const mode = (): Promise<string> =>
    page.evaluate(() => (window as unknown as { __steez: { rider(): { mode: string } | null } }).__steez.rider()?.mode ?? 'none');
  const before = Math.round(0.4 * fps);
  const after = Math.round(0.8 * fps);
  const ring: Buffer[] = [];
  let written = 0;
  let tail = 0;
  let airs = 0;
  for (let f = 0; f < total; f++) {
    const step = Math.round(((f + 1) * 1000) / fps) - Math.round((f * 1000) / fps);
    await page.clock.runFor(step);
    if (!airsOnly) {
      await page.screenshot({ path: join(dir, `${String(f).padStart(5, '0')}.png`) });
      continue;
    }
    const shot = await page.screenshot();
    const now = await mode();
    const inAir = now === 'air';
    if (f % (10 * fps) === 0) console.log(`t ${(f / fps).toFixed(0)} s: ${now}`);
    if (inAir && tail === 0) {
      airs++;
      console.log(`AIR ${airs} at ${(f / fps).toFixed(1)} s`);
      for (const b of ring) writeFileSync(join(dir, `${String(written++).padStart(5, '0')}.png`), b);
      ring.length = 0;
    }
    if (inAir) tail = after;
    if (tail > 0) {
      writeFileSync(join(dir, `${String(written++).padStart(5, '0')}.png`), shot);
      if (!inAir) tail--;
    } else {
      ring.push(shot);
      if (ring.length > before) ring.shift();
    }
  }
  if (airsOnly) console.log(`AIRS ${airs}, ${written} frames kept`);
  const rider = await page.evaluate(() => (window as unknown as { __steez: { rider(): unknown } }).__steez.rider());
  console.log(`RECORDED ${total} frames, rider ${JSON.stringify(rider)}`);
  if (errors.length) throw new Error(errors.join('\n'));
});

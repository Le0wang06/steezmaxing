// Stills of the autopilot taking a kicker: on the ramp, then three moments in the air. Skipped unless STILLS_DIR is set.
//   STILLS_DIR=/path STILLS_PEAK=whistler STEEZ_PORT=5189 npx playwright test kicker-stills
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const DIR = process.env['STILLS_DIR'] ?? '';
const PEAK = process.env['STILLS_PEAK'] ?? 'whistler';

test.skip(DIR === '', 'set STILLS_DIR to take stills');
test.use({ viewport: { width: 1920, height: 1080 } });

interface Kicker {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
}
interface Rider {
  x: number;
  z: number;
  mode: string;
}

test(`a kicker in the air: ${PEAK}`, async ({ page }) => {
  test.setTimeout(300_000);
  mkdirSync(DIR, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(`/?peak=${PEAK}&autopilot=1&mode=race&quality=high`);
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  const kickers = (await page.evaluate(() => (window.__steez as { kickers(): Kicker[] }).kickers())) as Kicker[];
  const k = kickers[Number(process.env['STILLS_KICKER'] ?? 0)];
  if (!k) throw new Error('no kicker');
  const rider = async (): Promise<Rider> => (await page.evaluate(() => (window.__steez as { rider(): Rider }).rider())) as Rider;
  const along = (r: Rider): number => (r.x - k.x) * k.dirX + (r.z - k.z) * k.dirZ;
  // On the ramp, a few metres before the lip.
  let shots = 0;
  for (let i = 0; i < 3000 && shots < 5; i++) {
    const r = await rider();
    const a = along(r);
    if (shots === 0 && a > -7 && a < -1) {
      await page.screenshot({ path: join(DIR, `kicker-${PEAK}-0-ramp.png`) });
      shots++;
    } else if (shots >= 1 && r.mode === 'air' && a > 0) {
      // Up to four moments in the air, a few tenths of a second apart.
      await page.screenshot({ path: join(DIR, `kicker-${PEAK}-${shots}-air.png`) });
      shots++;
      await page.waitForTimeout(120);
    } else if (shots >= 1 && r.mode !== 'air' && a > 60) break;
    await page.waitForTimeout(40);
  }
  expect(shots).toBeGreaterThanOrEqual(3);
  expect(errors).toEqual([]);
});

declare global {
  interface Window {
    __steez?: unknown;
  }
}

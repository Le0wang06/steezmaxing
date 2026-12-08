// Close-up stills of the rider in each pose, from the dev-only studio page.
// Run with STILLS_DIR=/some/dir npx playwright test rider-stills (skipped otherwise).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const OUT = process.env['STILLS_DIR'];
const POSES = (process.env['STILLS_POSES'] ?? 'ride,heelside,toeside,tuck,brake,charge,grab,method,landing,wipeout,getup').split(',');
const VIEW = process.env['STILLS_VIEW'] ?? '';
/** STILLS_DISCIPLINE=ski poses the skier (pose names from src/character/studio.ts SKI_SHOTS). */
const DISCIPLINE = process.env['STILLS_DISCIPLINE'] ?? '';

test.describe('rider stills', () => {
  test.skip(!OUT, 'set STILLS_DIR to write stills');
  test.use({ viewport: { width: 1280, height: 960 } });

  for (const pose of POSES) {
    test(pose, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`/studio.html?pose=${pose}${VIEW ? `&view=${VIEW}` : ''}${DISCIPLINE ? `&discipline=${DISCIPLINE}` : ''}`);
      await page.waitForFunction(() => (window as unknown as { __studio?: { ready: boolean } }).__studio?.ready === true, null, { timeout: 30_000 });
      mkdirSync(OUT as string, { recursive: true });
      await page.screenshot({ path: join(OUT as string, `${DISCIPLINE ? `${DISCIPLINE}-` : ''}${pose}${VIEW ? `-${VIEW}` : ''}.png`) });
      expect(errors).toEqual([]);
    });
  }
});

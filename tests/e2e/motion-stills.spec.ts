// Sequence sheets of the scripted motions (src/character/motionScripts.ts) from the dev-only studio
// page: eight moments each of the carved S-turn, the ollie to indy and landing, the frontside 360,
// the backflip, the method grab handed to the flip tuck, and the crash and get-up, from the chase
// camera. The same motions are measured in tests/unit/smoothMotion.test.ts.
// Run with STILLS_DIR=/some/dir npx playwright test motion-stills (skipped otherwise).
// MOTION_SHOTS picks shots by name (comma-separated); the default is every motion on both disciplines.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const OUT = process.env['STILLS_DIR'];
const MOTIONS = ['carve', 'ollieGrab', 'spin360', 'backflip', 'flipGrab', 'crash'] as const;

function shots(): { name: string; query: string }[] {
  const out: { name: string; query: string }[] = [];
  for (const d of ['snowboard', 'ski'] as const) {
    for (const m of MOTIONS) out.push({ name: `${d === 'ski' ? 'ski' : 'board'}-motion-${m}`, query: `discipline=${d}&motion=${m}&seq=8` });
  }
  const pick = process.env['MOTION_SHOTS']?.split(',');
  return pick ? out.filter((s) => pick.includes(s.name)) : out;
}

test.describe('motion sheets', () => {
  test.skip(!OUT, 'set STILLS_DIR to write sheets');

  for (const shot of shots()) {
    test(shot.name, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewportSize({ width: 1920, height: 960 });
      await page.goto(`/studio.html?${shot.query}`);
      await page.waitForFunction(() => (window as unknown as { __studio?: { ready: boolean } }).__studio?.ready === true, null, { timeout: 60_000 });
      mkdirSync(OUT as string, { recursive: true });
      await page.screenshot({ path: join(OUT as string, `${shot.name}.png`) });
      expect(errors).toEqual([]);
    });
  }
});

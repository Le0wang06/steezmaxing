// Trick stills and sequence sheets from the dev-only studio page (src/character/studio.ts).
// Run with STILLS_DIR=/some/dir npx playwright test trick-stills (skipped otherwise).
// TRICK_SHOTS picks shots by name (comma-separated); the default is the full set for both disciplines.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const OUT = process.env['STILLS_DIR'];

interface Shot {
  readonly name: string;
  readonly query: string;
  /** Sequence sheets are 4 x 2 tiles of 480 px. */
  readonly sheet?: boolean;
}

function shots(): Shot[] {
  const out: Shot[] = [];
  for (const d of ['snowboard', 'ski'] as const) {
    const p = d === 'ski' ? 'ski-' : 'board-';
    const q = `discipline=${d}`;
    for (const [trick, view] of [
      ['backflip', 'chase'],
      ['backflip', 'side'],
      ['cork720', 'chase'],
      ['cork720', 'side'],
      ['frontflip', 'side'],
      ['frontflip', 'chase'],
      ['doublecork', 'side'],
      ['rodeo', 'side'],
      ['misty', 'side'],
      ['layout', 'side'],
    ] as const) {
      out.push({ name: `${p}seq-${trick}-${view}`, query: `${q}&trick=${trick}&seq=8&view=${view}`, sheet: true });
    }
    for (const deg of [90, 180, 270]) out.push({ name: `${p}backflip-${deg}`, query: `${q}&trick=backflip&at=${deg / 360}&view=side` });
    out.push({ name: `${p}frontflip-tuck`, query: `${q}&trick=frontflip&at=0.4&view=close` });
    out.push({ name: `${p}cork720-mid`, query: `${q}&trick=cork720&at=0.5&view=side` });
    out.push({ name: `${p}doublecork-mid`, query: `${q}&trick=doublecork&at=0.3&view=side` });
    out.push({ name: `${p}rodeo-mid`, query: `${q}&trick=rodeo&at=0.5&view=side` });
    out.push({ name: `${p}misty-mid`, query: `${q}&trick=misty&at=0.5&view=side` });
    out.push({ name: `${p}landing`, query: `${q}&trick=backflip&t=1.47&view=side` });
    out.push({ name: `${p}tuck-close`, query: `${q}&trick=backflip&at=0.45&view=close&focus=hands` });
    out.push({ name: `${p}spot-close`, query: `${q}&trick=backflip&at=0.88&view=close&focus=head` });
  }
  const pick = process.env['TRICK_SHOTS']?.split(',');
  return pick ? out.filter((s) => pick.includes(s.name)) : out;
}

test.describe('trick stills', () => {
  test.skip(!OUT, 'set STILLS_DIR to write stills');

  for (const shot of shots()) {
    test(shot.name, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewportSize(shot.sheet ? { width: 1920, height: 960 } : { width: 1280, height: 960 });
      await page.goto(`/studio.html?${shot.query}`);
      await page.waitForFunction(() => (window as unknown as { __studio?: { ready: boolean } }).__studio?.ready === true, null, { timeout: 60_000 });
      mkdirSync(OUT as string, { recursive: true });
      await page.screenshot({ path: join(OUT as string, `${shot.name}.png`) });
      expect(errors).toEqual([]);
    });
  }
});

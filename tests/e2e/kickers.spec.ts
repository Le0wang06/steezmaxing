// Kickers in the browser: a race course carries two to four of them and at most one big air, the autopilot rides over one in the
// air, lands it clean, scores a trick through the combo and takes the kicker bonus off the time.
//   STEEZ_PORT=5189 npx playwright test kickers
import { expect, test, type Page } from '@playwright/test';

interface KickerView {
  index: number;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  s: number;
  height: number;
  tier: number;
}

interface RaceView {
  score: number;
  tricks: number;
  bonus: number;
  kickerLandings: number;
  time: number;
  finished: boolean;
}

interface RiderView {
  x: number;
  y: number;
  z: number;
  mode: string;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** BIG_AIR.minLipHeightM in src/environment/bigAir.ts (the spec runs in Node, apart from the game's modules). */
const BIG_AIR_MIN_LIP_M = 2.5;

const call = <T>(page: Page, name: string): Promise<T> => page.evaluate(`window.__steez.${name}()`) as Promise<T>;

test('the autopilot clears a kicker in a race: it is airborne over the kicker, lands clean, scores a trick and earns the bonus', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectErrors(page);
  await page.goto('/?peak=whistler&autopilot=1&mode=race&quality=low');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });

  const kickers = await call<KickerView[]>(page, 'kickers');
  // Two to four kickers, plus at most one big air (its lip stands 2.5 to 3.5 m; a kicker's under 2 m).
  const big = kickers.filter((k) => k.height >= BIG_AIR_MIN_LIP_M);
  expect(kickers.length - big.length).toBeGreaterThanOrEqual(2);
  expect(kickers.length - big.length).toBeLessThanOrEqual(4);
  expect(big.length).toBeLessThanOrEqual(1);
  const first = kickers[0]!;

  // Poll until the rider has landed a clean kicker jump, noting that it was in the air over the first kicker's lip.
  let airOverKicker = false;
  const deadline = Date.now() + 200_000;
  let race = await call<RaceView>(page, 'race');
  while (race.kickerLandings < 1 && Date.now() < deadline) {
    const r = await call<RiderView>(page, 'rider');
    const along = (r.x - first.x) * first.dirX + (r.z - first.z) * first.dirZ;
    if (r.mode === 'air' && along > -3 && along < 45) airOverKicker = true;
    await page.waitForTimeout(100);
    race = await call<RaceView>(page, 'race');
  }
  expect(airOverKicker, 'the rider was in the air past the first kicker lip').toBe(true);
  expect(race.kickerLandings).toBeGreaterThanOrEqual(1);
  expect(race.tricks, 'a trick scored off the kicker').toBeGreaterThanOrEqual(1);
  expect(race.score).toBeGreaterThan(0);
  expect(race.bonus).toBeCloseTo(race.kickerLandings * 0.5, 6);
  expect(errors, errors.join('\n')).toEqual([]);
});

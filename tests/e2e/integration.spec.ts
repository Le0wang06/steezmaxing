import { expect, test, type Page } from '@playwright/test';

// Where the game, world and rider meet: the course on the streamed world, its
// cleared corridor, the tracks the rider presses, and when the ride is ready.

interface CourseView {
  gates: { x: number; z: number; streamed: number | null; start: number | null }[];
  finish: { x: number; z: number; streamed: number | null; start: number | null };
  line: [number, number][];
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Calls a debug hook on window.__steez with JSON-able arguments. */
async function hook<T>(page: Page, name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([n, a]) => (window as unknown as { __steez: Record<string, (...x: unknown[]) => unknown> }).__steez[n as string]?.(...(a as unknown[])),
    [name, args] as const,
  ) as Promise<T>;
}

test('ride-ready fires once the streamed world is in and the rider is on it', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    const seen: unknown[] = [];
    (window as unknown as { __ready: unknown[] }).__ready = seen;
    window.addEventListener('steez:ride-ready', () => {
      const s = (window as unknown as { __steez: Record<string, (...a: unknown[]) => unknown> }).__steez;
      const r = s['rider']?.() as { x: number; y: number; z: number; mode: string } | null;
      const stream = s['stream']?.() as { tilesDrawn: number };
      seen.push({ state: s['state']?.(), mode: r?.mode, ground: r ? s['heightAt']?.(r.x, r.z) : null, y: r?.y, tilesDrawn: stream.tilesDrawn });
    });
  });
  await page.goto('/?peak=mount-hood&autopilot=1');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const ready = await page.evaluate(() => (window as unknown as { __ready: { state: string; mode: string; ground: number; y: number; tilesDrawn: number }[] }).__ready);
  expect(ready).toHaveLength(1);
  const first = ready[0];
  expect(first?.state).toBe('playing');
  expect(first?.mode).toBe('ground');
  expect(first?.tilesDrawn).toBeGreaterThan(0);
  expect(Math.abs((first?.y ?? 0) - (first?.ground ?? Infinity))).toBeLessThan(0.5);
  expect(errors).toEqual([]);
});

test('the race course stands on the streamed terrain with its corridor cleared of trees', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const course = await hook<CourseView | null>(page, 'course');
  expect(course).not.toBeNull();
  if (!course) return;
  expect(course.gates.length).toBeGreaterThan(5);
  for (const g of [...course.gates, course.finish]) {
    expect(g.streamed).not.toBeNull();
    // Streamed window and start heightmap are the same triangles where they overlap.
    expect(Math.abs((g.streamed ?? 0) - (g.start ?? Infinity))).toBeLessThan(0.01);
  }
  // No tree within 15 m of the centre line (the corridor is 22 m each side).
  const samples = course.line.filter((_, i) => i % 5 === 0);
  let trees = 0;
  for (const [x, z] of samples) if (await hook<boolean>(page, 'treeAt', x, z, 15)) trees++;
  expect(trees).toBe(0);
  // Control: the same probe does see a tree that stands.
  const mid = course.line[Math.floor(course.line.length / 2)] ?? [0, 0];
  const tree = await hook<[number, number, number, number] | null>(page, 'nearestTree', mid[0], mid[1]);
  expect(tree).not.toBeNull();
  if (tree) expect(await hook<boolean>(page, 'treeAt', tree[0], tree[2], 2)).toBe(true);
  expect(errors).toEqual([]);
});

test('tracks: pressed grooves on high, the ribbon on low, switching mid-run', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1&quality=low');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
  const low = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(low.grooves).toBe(false);
  expect(low.stamps).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:quality', { detail: 'high' })));
  await page.waitForFunction(
    () => ((window as unknown as { __steez: { tracks(): { stamps: number } } }).__steez.tracks().stamps ?? 0) > 50,
    null,
    { timeout: 20_000 },
  );
  const high = await hook<{ grooves: boolean; stamps: number }>(page, 'tracks');
  expect(high.grooves).toBe(true);
  expect(errors).toEqual([]);
});

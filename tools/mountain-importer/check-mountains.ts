// npm run check:mountains [-- id id ...]
// Checks every curated mountain on real elevation tiles, with the game's own code:
//   summit   the highest decoded point within 300 m of the listed summit against its
//            Wikidata height (a spire the tiles clip is reported as CLIP, not failed)
//   start    the stored start rebuilt exactly as the game does: ground above sea level,
//            rideable slope, a fall line with at least 800 m of vertical (600 m fails),
//            no cliff, and the stored heading and vertical still true
//   course   the race course built as the game builds it, with every gate and the
//            finish standing on dry ground inside the loaded terrain
//   ride     the autopilot, on the real physics step, from the start to the finish line,
//            on a snowboard and on skis, over the course's kickers: it must take at least one
//            and land a trick off it (airs, tricks and the longest air are printed)
// Prints one table and exits 1 if any mountain fails. Tiles are cached on disk under
// .cache/tiles (git-ignored) and fetched at most four at a time.

import { MOUNTAINS, compassDeg, startForMountain, type Mountain } from '../../src/geospatial/mountains.ts';
import { COURSE } from '../../src/gameplay/course.ts';
import { placeKickers } from '../../src/environment/kickers.ts';
import { placeTrees } from '../../src/environment/forest.ts';
import { EDGE_MARGIN_M, MAX_START_SLOPE_DEG, findSummit } from '../../src/geospatial/startPoint.ts';
import { CLIFF_DEG, assessFallLine, courseVertical } from '../../src/geospatial/startSearch.ts';
import { seedFromLonLat } from '../../src/core/rng.ts';
import { layCourse, ride, type RideResult } from './mountainRide.ts';
import { loadTerrainNode } from './nodeTiles.ts';

const SUMMIT_RADIUS_M = 300;
/** A decoded summit this far under the listed height counts as a clipped spire (and is noted). */
const CLIP_NOTE_M = 40;
/** Below this the tiles are too far from the listed height to trust the coordinates. */
const SUMMIT_LOW_FAIL_M = -200;
const SUMMIT_HIGH_FAIL_M = 100;
const WANT_VERTICAL_M = 800;
const MIN_VERTICAL_M = 600;
const MAX_CLIFF_M = 60;

interface Row {
  id: string;
  summit: string;
  start: string;
  course: string;
  kickers: string;
  board: string;
  ski: string;
  air: string;
  status: 'PASS' | 'FAIL';
  notes: string[];
  fails: string[];
}

function fmtRide(r: RideResult): string {
  const m = Math.floor(r.time / 60);
  const t = `${m}:${(r.time - m * 60).toFixed(1).padStart(4, '0')}`;
  return r.finished ? `${t} ${r.gatesPassed}/${r.gateCount}g ${r.crashes}x` : `DNF ${r.gatesPassed}/${r.gateCount}g ${r.crashes}x`;
}

async function checkOne(m: Mountain): Promise<Row> {
  const row: Row = { id: m.id, summit: '', start: '', course: '', kickers: '', board: '', ski: '', air: '', status: 'PASS', notes: [], fails: [] };
  const fail = (why: string): void => {
    row.fails.push(why);
  };

  // Summit: the window around the listed coordinates.
  const around = await loadTerrainNode(m.summit.lon, m.summit.lat);
  const top = findSummit(around.near, around.layout.spotX, around.layout.spotZ, SUMMIT_RADIUS_M);
  const diff = top.height - m.summit.elevM;
  row.summit = `${m.summit.elevM} ${diff >= 0 ? '+' : ''}${diff.toFixed(0)}`;
  if (diff < SUMMIT_LOW_FAIL_M || diff > SUMMIT_HIGH_FAIL_M) fail(`summit ${diff.toFixed(0)} m off the listed ${m.summit.elevM} m`);
  else if (diff < -CLIP_NOTE_M) {
    row.summit += ' CLIP';
    row.notes.push(`tiles clip the summit by ${(-diff).toFixed(0)} m`);
  }

  // Start and course: the window the game loads.
  const terrain = await loadTerrainNode(m.center.lon, m.center.lat);
  const near = terrain.near;
  const start = startForMountain(terrain, m);
  const fall = start.fallLine;
  const vertical = courseVertical(fall);
  const quality = assessFallLine(near, fall);
  const heading = compassDeg(start.heading);
  row.start = `${vertical.toFixed(0)} m ${start.slopeDeg.toFixed(0)}deg ${heading.toFixed(0)}`;
  if (!near.contains(start.x, start.z, EDGE_MARGIN_M * 3)) fail('start too close to the edge of the loaded terrain');
  if (start.y < 5) fail(`start at ${start.y.toFixed(0)} m is at sea level`);
  if (start.slopeDeg > MAX_START_SLOPE_DEG || start.slopeDeg < 8) fail(`start slope ${start.slopeDeg.toFixed(0)} deg`);
  if (vertical < MIN_VERTICAL_M) fail(`only ${vertical.toFixed(0)} m of vertical`);
  else if (vertical < WANT_VERTICAL_M) row.notes.push(`short: ${vertical.toFixed(0)} m of vertical (terrain-limited)`);
  if (quality.cliffM > MAX_CLIFF_M) fail(`${quality.cliffM} m of the line is steeper than ${CLIFF_DEG} deg`);
  if (quality.openingSlopeDeg < 8) fail(`first 120 m average ${quality.openingSlopeDeg.toFixed(0)} deg: not a downhill`);
  if (Math.abs(vertical - m.start.verticalM) > 25) fail(`vertical ${vertical.toFixed(0)} m differs from the stored ${m.start.verticalM} m`);
  const turn = Math.abs(((heading - m.start.headingDeg + 540) % 360) - 180);
  if (turn > 6) fail(`heading ${heading.toFixed(0)} deg differs from the stored ${m.start.headingDeg}`);

  const forest = placeTrees(near, m.center.lat, seedFromLonLat(m.center.lon, m.center.lat));
  const { course, index } = layCourse(fall.points, forest);
  if (!course) {
    fail('no race course fits the fall line');
    row.course = 'none';
  } else {
    let bad = 0;
    for (const g of [...course.gates, course.finish]) {
      const h = near.heightAt(g.x, g.z);
      const on = near.contains(g.x, g.z, EDGE_MARGIN_M) && Number.isFinite(h) && h > 0.5 && near.slopeDegAt(g.x, g.z) < 55;
      if (!on) bad++;
    }
    row.course = `${course.gates.length}g ${(course.length / 1000).toFixed(1)}km ${course.drop.toFixed(0)}m`;
    if (bad > 0) fail(`${bad} gate(s) not on dry terrain inside the loaded area`);
    if (course.drop < MIN_VERTICAL_M) fail(`course drop ${course.drop.toFixed(0)} m`);
    // Ride it: autopilot on the real step, both disciplines.
    const kickers = placeKickers(course, near, { blocked: (x, z, r) => index.hits(x, z, r) });
    const board = ride('snowboard', near, start, index, course, kickers);
    const ski = ride('ski', near, start, index, course, kickers);
    row.board = fmtRide(board);
    row.ski = fmtRide(ski);
    row.kickers = `${kickers.count} (t${Math.max(0, ...kickers.list.map((k) => k.tier))})`;
    row.air = `${board.airs}a ${board.tricks}t ${board.bestAir.toFixed(1)}s | ${ski.airs}a ${ski.tricks}t ${ski.bestAir.toFixed(1)}s`;
    if (kickers.count < 2) fail(`only ${kickers.count} kicker(s) fit the course`);
    for (const [name, r] of [['board', board], ['ski', ski]] as const) {
      if (r.airs < kickers.count) fail(`${name} autopilot took ${r.airs} of ${kickers.count} kickers`);
      else if (r.tricks < r.airs) fail(`${name} autopilot landed ${r.tricks} tricks off ${r.airs} kicker airs`);
    }
    if (!board.finished) fail(`snowboard autopilot: ${board.why}`);
    if (!ski.finished) fail(`ski autopilot: ${ski.why}`);
    for (const [name, r] of [['board', board], ['ski', ski]] as const) {
      if (r.finished && r.gatesPassed < Math.ceil(r.gateCount * 0.7)) fail(`${name} autopilot passed only ${r.gatesPassed} of ${r.gateCount} gates`);
    }
  }
  if (row.fails.length > 0) row.status = 'FAIL';
  return row;
}

const wanted = new Set(process.argv.slice(2));
const list = MOUNTAINS.filter((m) => wanted.size === 0 || wanted.has(m.id));
if (list.length === 0) {
  console.error(`No curated mountains match ${[...wanted].join(', ') || '(none given)'}.`);
  process.exit(2);
}
console.log(`steezmaxing mountain check: ${list.length} mountains (course target ${COURSE.targetDropM} m, summit tolerance ${SUMMIT_LOW_FAIL_M}..+${SUMMIT_HIGH_FAIL_M} m)\n`);
const rows: Row[] = [];
for (const m of list) {
  try {
    const row = await checkOne(m);
    rows.push(row);
    console.log(`${row.status}  ${m.id}`);
  } catch (err) {
    rows.push({ id: m.id, summit: '-', start: '-', course: '-', kickers: '-', board: '-', ski: '-', air: '-', status: 'FAIL', notes: [], fails: [`error: ${String(err)}`] });
    console.log(`FAIL  ${m.id}  error: ${String(err)}`);
  }
}

const cols: Array<[string, (r: Row) => string]> = [
  ['mountain', (r) => r.id],
  ['summit m (diff)', (r) => r.summit],
  ['start (vert, slope, hdg)', (r) => r.start],
  ['course', (r) => r.course],
  ['kickers', (r) => r.kickers],
  ['autopilot board', (r) => r.board],
  ['autopilot ski', (r) => r.ski],
  ['kicker airs a, tricks t, best air (board | ski)', (r) => r.air],
  ['', (r) => r.status],
];
const widths = cols.map(([h, f]) => Math.max(h.length, ...rows.map((r) => f(r).length)));
const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
console.log(`\n${line(cols.map(([h]) => h))}`);
console.log(line(widths.map((w) => '-'.repeat(w))));
for (const r of rows) console.log(line(cols.map(([, f]) => f(r))));

const notes = rows.filter((r) => r.notes.length > 0);
if (notes.length > 0) {
  console.log('\nNotes:');
  for (const r of notes) console.log(`  ${r.id}: ${r.notes.join('; ')}`);
}
const failed = rows.filter((r) => r.status === 'FAIL');
if (failed.length > 0) {
  console.log('\nFailures:');
  for (const r of failed) for (const f of r.fails) console.log(`  ${r.id}: ${f}`);
}
console.log(`\n${rows.length - failed.length}/${rows.length} mountains pass`);
process.exit(failed.length === 0 ? 0 : 1);

// The bench course's features (src/terrain/benchCourse.ts has its ground and sections): rollers in the
// ollie section, a medium and a large tabletop on their 18 degree sections, and a park line of a box and two
// small tables on the 21 degree park section. Every table is designed and accepted by trajectory (jumpDesign.ts) on the shaped
// ground it sits on, searched only inside its own section, so the course is the same on every machine.

import { BOX, type SnowFeature } from './snowFeatures.ts';
import { JUMP_SIZES, designTable, tableLength, type JumpSize } from './jumpDesign.ts';
import type { Park, ParkGround, ParkJump } from './park.ts';
import type { Trail } from './trails.ts';

/** Where each feature is looked for, as ranges of distance south of the start (m). */
export const BENCH_FEATURES = {
  rollersZ: [1250, 1310, 1370, 1430],
  mediumZ: [1520, 1640],
  largeZ: [1915, 2010],
  boxZ: 2830,
  smallZ: [2870, 3250],
} as const;

const SITE_STEP_M = 4;

/** Index of the first course point at or past z. */
function indexAtZ(t: Trail, z: number): number {
  const i = t.points.findIndex((p) => p.z >= z);
  return i < 0 ? t.points.length - 1 : i;
}

function frameAt(t: Trail, i: number): { x: number; z: number; dirX: number; dirZ: number } | null {
  const a = t.points[i];
  const b = t.points[i + 1];
  if (!a || !b) return null;
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: a.x, z: a.z, dirX: (b.x - a.x) / l, dirZ: (b.z - a.z) / l };
}

export function layBenchPark(ground: ParkGround, course: Trail): Park {
  const features: SnowFeature[] = [];
  const jumps: ParkJump[] = [];
  const boxes: SnowFeature[] = [];
  const missing: JumpSize[] = [];
  for (const z of BENCH_FEATURES.rollersZ) {
    const f = frameAt(course, indexAtZ(course, z));
    if (f) features.push({ kind: 'roller', x: f.x, z: f.z, dirX: f.dirX, dirZ: f.dirZ, len: 10, halfWidth: 9, height: 0.9, seed: 0.5 });
  }
  const table = (size: JumpSize, from: number, to: number, name: string): number | null => {
    for (let z = from; z <= to; z += SITE_STEP_M) {
      const i = indexAtZ(course, z);
      const f0 = frameAt(course, i);
      if (!f0) break;
      const check = designTable((u) => ground.heightAt(f0.x + f0.dirX * u, f0.z + f0.dirZ * u), size);
      if (!check) continue;
      const len = tableLength(check.design);
      const feature: SnowFeature = {
        kind: 'table',
        x: f0.x + (f0.dirX * len) / 2,
        z: f0.z + (f0.dirZ * len) / 2,
        dirX: f0.dirX,
        dirZ: f0.dirZ,
        len,
        halfWidth: JUMP_SIZES[size].halfWidth,
        height: check.design.heightM,
        seed: 0,
        table: check.design,
      };
      features.push(feature);
      jumps.push({ name, size, feature, check, run: course.name, atM: i * 4, lipM: i * 4 + check.design.rampM });
      return z + len;
    }
    missing.push(size);
    return null;
  };
  table('medium', BENCH_FEATURES.mediumZ[0], BENCH_FEATURES.mediumZ[1], 'medium table');
  table('large', BENCH_FEATURES.largeZ[0], BENCH_FEATURES.largeZ[1], 'large jump');
  const bf = frameAt(course, indexAtZ(course, BENCH_FEATURES.boxZ));
  if (bf) {
    const box: SnowFeature = { kind: 'box', x: bf.x, z: bf.z, dirX: bf.dirX, dirZ: bf.dirZ, len: 9, halfWidth: BOX.halfWidth, height: BOX.heightM, seed: 0 };
    boxes.push(box);
    features.push(box);
  }
  const end1 = table('small', BENCH_FEATURES.smallZ[0], BENCH_FEATURES.smallZ[1], 'small table 1');
  if (end1 !== null) table('small', end1 + 25, BENCH_FEATURES.smallZ[1], 'small table 2');
  return { features, jumps, boxes, missing };
}

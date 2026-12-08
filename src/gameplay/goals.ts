// Three goals per race course: two that most riders reach on their first
// tries and one stretch. The stretch time scales with the course, so every
// mountain (and every dropped pin) has one worth chasing.

import type { Course } from './course.ts';
import type { RunResult } from './run.ts';

export interface Goal {
  readonly id: 'finish' | 'spin' | 'clean-fast';
  readonly text: string;
  /** 1, 2 or 4: the goal's bit in a stored mask. */
  readonly bit: number;
  readonly met: (r: RunResult) => boolean;
}

/** Average speed the stretch goal asks for, m/s (about 70 km/h including the turns). */
export const PAR_SPEED = 19.5;
export const SPIN_GOAL_DEG = 360;

/** Stretch-goal time for a course, rounded up to 5 s. */
export function parTime(course: Course): number {
  return Math.ceil(course.length / PAR_SPEED / 5) * 5;
}

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function goalsFor(course: Course): readonly Goal[] {
  const par = parTime(course);
  return [
    { id: 'finish', bit: 1, text: 'Reach the finish', met: (r) => r.mode === 'race' },
    { id: 'spin', bit: 2, text: `Land a ${SPIN_GOAL_DEG} or bigger`, met: (r) => r.biggestSpin >= SPIN_GOAL_DEG },
    {
      id: 'clean-fast',
      bit: 4,
      text: `Every gate, under ${clock(par)}`,
      met: (r) => r.mode === 'race' && r.gatesMissed === 0 && r.time <= par,
    },
  ];
}

/** Bitmask of the goals a finished race met. */
export function goalMask(goals: readonly Goal[], r: RunResult): number {
  let mask = 0;
  for (const g of goals) if (g.met(r)) mask |= g.bit;
  return mask;
}

export function countGoals(mask: number): number {
  return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1);
}

// Ground tricks: presses (weight on the nose or the tail, the other end up) and butters (a press with the
// board pivoted on the snow past 30 degrees). Physics (agent 04) reports them through the names below;
// until that lands in src/physics/physics.ts these types mirror what 04 announced (all optional on the
// rider, one new event), so a rider or an event without them just scores nothing.

import type { RiderEvent, RiderState } from '../physics/physics.ts';

/** The `groundTrick` event 04 adds to RiderEvent: fired when a press ends, if it was held at least 0.25 s. */
export interface GroundTrickEvent {
  readonly type: 'groundTrick';
  readonly kind: 'press' | 'butter';
  /** Weight on the nose (the tail is up) or on the tail. */
  readonly nose: boolean;
  readonly durationS: number;
  /** Signed pivot, degrees, + = right. */
  readonly angleDeg: number;
  /** Ended in a controlled way (not a fall). */
  readonly clean: boolean;
  readonly endedBy: 'release' | 'takeoff' | 'crash';
}

/** The rider fields 04 adds for ground tricks. */
export interface GroundTrickFields {
  /** -1..1: + weight on the nose, - on the tail, 0 flat. */
  readonly press?: number;
  /** Radians the board has pivoted during this press. */
  readonly butter?: number;
  readonly groundTrick?: 'press' | 'butter' | null;
  readonly groundTrickTime?: number;
  /** m/s the legs have added by pumping since the last landing or take-off. */
  readonly pumped?: number;
  /** The end the next pop comes off, set while charging: +1 nose, -1 tail, 0 none. */
  readonly popEnd?: number;
}

export function isGroundTrickEvent(e: RiderEvent | GroundTrickEvent): e is GroundTrickEvent {
  return (e as { type: string }).type === 'groundTrick';
}

export function groundFields(r: RiderState): GroundTrickFields {
  return r as unknown as GroundTrickFields;
}

export const GROUND_SCORING = {
  /** Points for a press: a base for holding it past the minimum, then per second held. */
  pressBase: 60,
  pressPerSecond: 90,
  /** A butter pays its press plus this per 180 degrees of pivot. */
  butterPer180: 180,
  /** Longest hold that still pays (s): the rest is the same trick. */
  maxHoldS: 6,
  /** An unclean finish pays this share. */
  uncleanFactor: 0.5,
} as const;

/** The trick's name: "Nose Press", "Tail Butter", "Nose Butter 270" (the pivot, rounded to 90, past 90 degrees). */
export function groundTrickName(e: GroundTrickEvent): string {
  const end = e.nose ? 'Nose' : 'Tail';
  if (e.kind === 'press') return `${end} Press`;
  const pivot = Math.round(Math.abs(e.angleDeg) / 90) * 90;
  return pivot >= 180 ? `${end} Butter ${pivot}` : `${end} Butter`;
}

export function groundTrickPoints(e: GroundTrickEvent): number {
  if (e.endedBy === 'crash') return 0;
  const hold = Math.min(GROUND_SCORING.maxHoldS, Math.max(0, e.durationS));
  const press = GROUND_SCORING.pressBase + GROUND_SCORING.pressPerSecond * hold;
  const butter = e.kind === 'butter' ? (GROUND_SCORING.butterPer180 * Math.abs(e.angleDeg)) / 180 : 0;
  return Math.round((press + butter) * (e.clean ? 1 : GROUND_SCORING.uncleanFactor));
}

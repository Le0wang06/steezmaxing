// Land events and the trick each one names, on a board and on skis. Shared by tricks.test.ts
// and the proof table (one source, so the published table is what the test checks).

import type { Discipline } from '../../src/core/discipline.ts';
import type { LandEvent } from '../../src/gameplay/tricks.ts';

export interface TrickCase {
  readonly discipline: Discipline;
  /** +1 natural, -1 switch take-off. */
  readonly stance: number;
  readonly event: LandEvent;
  readonly name: string;
  readonly points: number;
}

type Shape = Partial<Omit<LandEvent, 'type'>>;

/** A clean, soft landing (12 degrees off the line: clean, not perfect) after 1.2 s of air, no grab, unless the shape says otherwise. */
export function land(shape: Shape = {}): LandEvent {
  return {
    type: 'land',
    clean: true,
    spinDeg: 0,
    airTime: 1.2,
    switched: false,
    offsetDeg: 12,
    grab: null,
    grabTime: 0,
    impact: 3,
    hard: false,
    ...shape,
  };
}

/** A spin of `signed` degrees (+ frontside), `flip` (+ front) and `roll` (+ toe), with the derived fields filled in as physics does. */
function air(signed: number, flip = 0, roll = 0, rest: Shape = {}): LandEvent {
  const inversions = Math.round(Math.max(Math.abs(flip), Math.abs(roll)) / 360);
  const spinDeg = Math.abs(signed);
  return land({
    spinDeg,
    spinSignedDeg: signed,
    flipDeg: flip,
    rollDeg: roll,
    inversions,
    offAxis: spinDeg >= 180 && inversions > 0,
    switched: (spinDeg / 180) % 2 === 1,
    ...rest,
  });
}

const indy = { grab: 'indy', grabTime: 0.6 } as const;
const melon = { grab: 'melon', grabTime: 0.6 } as const;
const method = { grab: 'method', grabTime: 1 } as const;
const safety = { grab: 'safety', grabTime: 0.6 } as const;
const mute = { grab: 'mute', grabTime: 0.6 } as const;
const tail = { grab: 'tail', grabTime: 1 } as const;

const board = (stance: number, event: LandEvent, name: string, points: number): TrickCase => ({ discipline: 'snowboard', stance, event, name, points });
const ski = (stance: number, event: LandEvent, name: string, points: number): TrickCase => ({ discipline: 'ski', stance, event, name, points });

// Points = (spin + inversions + air + grab) x difficulty x landing; air 1.2 s = 72, grab 0.6 s = 250, 1 s = 400.
// (The scorer adds SCORING.newTrickBonus on top for a trick's first landing in a run; these are the trick's own points.)
// Spins: 180 = 100, 360 = 250, 540 = 450, 720 = 700, 900 = 1000, 1080 = 1350, 1260 = 1750, 1440 = 2200.
// Inversions: 1 = 800, 2 = 2,400, 3 = 4,800. Off-axis x1.25, switch x1.2, clean x1.5 (hard 1.2), sketchy x1 (hard 0.8).
export const TRICK_CASES: readonly TrickCase[] = [
  // Straight airs and grabs.
  board(1, land(), 'Straight Air', 108), // 72 x 1.5
  board(1, land(indy), 'Indy', 483), // (72 + 250) x 1.5
  board(-1, land(method), 'Switch Method', 850), // (72 + 400) x 1.2 x 1.5 = 849.6
  // Flat spins: Frontside / Backside, Cab and Switch Backside from switch.
  board(1, air(180), 'Frontside 180', 258),
  board(1, air(-360), 'Backside 360', 483),
  board(1, air(540, 0, 0, melon), 'Frontside 540 Melon', 1158), // (450 + 72 + 250) x 1.5
  board(1, air(-720, 0, 0, indy), 'Backside 720 Indy', 1533),
  board(1, air(900), 'Frontside 900', 1608),
  board(1, air(-1080), 'Backside 1080', 2133),
  board(1, air(1260, 0, 0, method), 'Frontside 1260 Method', 3333),
  board(1, air(-1440), 'Backside 1440', 3408),
  board(-1, air(180), 'Half Cab', 310), // (100 + 72) x 1.2 x 1.5
  board(-1, air(540), 'Cab 540', 940),
  board(-1, air(-360, 0, 0, indy), 'Switch Backside 360 Indy', 1030),
  board(1, land({ spinDeg: 360 }), '360', 483), // an older event with no spin direction
  // Straight flips.
  board(1, air(0, -360), 'Backflip', 1308), // (800 + 72) x 1.5
  board(1, air(0, 360), 'Frontflip', 1308),
  board(1, air(0, -720), 'Double Backflip', 3708),
  board(1, air(0, -1080, 0, method), 'Triple Backflip Method', 7908), // (4800 + 72 + 400) x 1.5
  board(-1, air(0, -360), 'Switch Backflip', 1570),
  // Flips about the board's length.
  board(1, air(0, 0, -360), 'Wildcat', 1308),
  board(1, air(0, 0, 360, indy), 'Tamedog Indy', 1683),
  board(1, air(0, 0, -720), 'Double Wildcat', 3708),
  // Corks: a back flip with 540 or more of spin; the number is the spin.
  board(1, air(-540, -360), 'Backside Cork 540', 2479), // (450 + 800 + 72) x 1.25 x 1.5 = 2478.75
  board(1, air(-720, -360, 0, method), 'Backside Cork 720 Method', 3698),
  board(1, air(-720, 0, -360), 'Backside Cork 720', 2948), // tilted by the roll instead
  board(1, air(1080, -720), 'Frontside Double Cork 1080', 7166),
  board(-1, air(1080, -720, 0, melon), 'Cab Double Cork 1080 Melon', 9162),
  board(1, air(-1260, -720), 'Backside Double Cork 1260', 7916),
  board(1, air(-1440, -1080, 0, melon), 'Backside Triple Cork 1440 Melon', 13729),
  // Rodeos: a back flip with 360 or less of spin; the number counts the flip (180 + 360 = 540).
  board(1, air(180, -360), 'Frontside Rodeo 540', 1823),
  board(1, air(360, -360, 0, melon), 'Frontside Rodeo 720 Melon', 2573),
  board(1, air(-180, -360), 'Backside Rodeo 540', 1823),
  board(1, air(360, -720), 'Frontside Double Rodeo 1080', 5104),
  // Mistys: a front flip with a spin; the number counts the flip.
  board(1, air(-180, 360), 'Backside Misty 540', 1823),
  board(1, air(360, 360, 0, indy), 'Frontside Misty 720 Indy', 2573),
  board(-1, air(180, 360), 'Cab Misty 540', 2187),
  // Landings: sketchy, hard, both.
  board(1, air(-360, 0, 0, { clean: false }), 'Backside 360', 322),
  board(1, air(-720, -360, 0, { hard: true }), 'Backside Cork 720', 2358),
  board(1, air(0, -360, 0, { clean: false, hard: true }), 'Backflip', 698),
  // Skis: freeski naming, Switch only, ski grabs.
  ski(1, land(), 'Straight Air', 108),
  ski(1, land(safety), 'Safety', 483),
  ski(1, air(360), '360', 483),
  ski(-1, air(-540, 0, 0, mute), 'Switch 540 Mute', 1390),
  ski(1, air(1080, 0, 0, tail), '1080 Tail', 2733),
  ski(1, air(0, -360), 'Backflip', 1308),
  ski(1, air(0, 360), 'Frontflip', 1308),
  ski(1, air(0, -720), 'Double Backflip', 3708),
  ski(1, air(0, 0, 360), 'Lincoln Loop', 1308),
  ski(1, air(720, -360, 0, tail), 'Cork 720 Tail', 3698),
  ski(1, air(-1080, -720, 0, mute), 'Double Cork 1080 Mute', 7635),
  ski(-1, air(1440, -1080, 0, safety), 'Switch Triple Cork 1440 Safety', 16475),
  ski(1, air(180, -360), 'Rodeo 540', 1823),
  ski(1, air(-360, -360, 0, mute), 'Rodeo 720 Mute', 2573),
  ski(1, air(360, 360), 'Misty 720', 2104),
  ski(-1, air(-180, 360, 0, safety), 'Switch Misty 540 Safety', 2750),
];

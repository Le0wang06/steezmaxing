// Turns rider events into trick callouts and score.

import { PHYS, type RiderEvent } from './physics.ts';

export interface Callout {
  readonly text: string;
  readonly detail: string;
  readonly points: number;
  readonly tone: 'good' | 'bad' | 'info';
}

/** Points for a landed spin: 180 = 100, 360 = 250, 540 = 450, 720 = 700, ... */
export function spinPoints(spinDeg: number): number {
  const halves = Math.round(spinDeg / 180);
  return halves <= 0 ? 0 : 25 * halves * (halves + 3);
}

export function airPoints(airTime: number): number {
  return airTime < PHYS.minTrickAir ? 0 : Math.round(60 * airTime);
}

export class TrickScorer {
  score = 0;
  best = 0;

  reset(): void {
    this.score = 0;
  }

  /** Returns a callout for events worth showing, or null. */
  handle(event: RiderEvent): Callout | null {
    switch (event.type) {
      case 'land': {
        if (event.airTime < PHYS.minTrickAir && event.spinDeg < 180) return null;
        const spin = spinPoints(event.spinDeg);
        const air = airPoints(event.airTime);
        const multiplier = event.clean ? 1.5 : 1;
        const points = Math.round((spin + air) * multiplier);
        this.score += points;
        this.best = Math.max(this.best, this.score);
        const name = event.spinDeg >= 180 ? `${event.switched ? 'switch-out ' : ''}${event.spinDeg}` : 'air';
        const landing = event.clean ? 'clean' : 'sketchy';
        return {
          text: name,
          detail: `${landing} · ${event.airTime.toFixed(1)} s · +${points}`,
          points,
          tone: event.clean ? 'good' : 'info',
        };
      }
      case 'crash':
        return {
          text: 'wipeout',
          detail:
            event.reason === 'impact'
              ? 'landed too hard'
              : event.reason === 'tree'
                ? 'met a tree'
                : 'board not lined up',
          points: 0,
          tone: 'bad',
        };
      case 'boundary':
        return { text: 'edge of the map', detail: 'press R to ride again', points: 0, tone: 'info' };
      case 'takeoff':
      case 'recovered':
        return null;
    }
  }
}

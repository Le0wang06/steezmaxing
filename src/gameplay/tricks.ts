// Turns rider events into trick callouts and score.

import { PHYS, type RiderEvent } from '../physics/physics.ts';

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

/** Points for a held grab: 100 for the minimum hold, up to 280 for a second or more. */
export function grabPoints(grabTime: number): number {
  return grabTime < PHYS.minGrabTime ? 0 : Math.round(100 + 180 * Math.min(1, (grabTime - PHYS.minGrabTime) / 0.8));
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
        if (event.airTime < PHYS.minTrickAir && event.spinDeg < 180 && !event.grab) return null;
        const spin = spinPoints(event.spinDeg);
        const air = airPoints(event.airTime);
        const grab = event.grab ? grabPoints(event.grabTime) : 0;
        const multiplier = event.clean ? 1.5 : 1;
        const points = Math.round((spin + air + grab) * multiplier);
        this.score += points;
        this.best = Math.max(this.best, this.score);
        const spinName = event.spinDeg >= 180 ? `${event.switched ? 'switch-out ' : ''}${event.spinDeg}` : '';
        const name = [event.grab ?? '', spinName].filter(Boolean).join(' ') || 'air';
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
      case 'polePlant':
        return null;
    }
  }
}

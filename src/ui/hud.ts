// Heads-up display: speed, altitude, drop, score, and trick callouts.
// Callouts fade on game time (not CSS animations), so they behave the same in
// play and in frame-by-frame recordings.

import type { Callout } from '../game/tricks.ts';

const CALLOUT_SECONDS = 2.2;
const MAX_CALLOUTS = 3;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

interface LiveCallout {
  readonly node: HTMLElement;
  readonly born: number;
}

export class Hud {
  private readonly root = el<HTMLElement>('hud');
  private readonly speed = el<HTMLElement>('hud-speed');
  private readonly alt = el<HTMLElement>('hud-alt');
  private readonly drop = el<HTMLElement>('hud-drop');
  private readonly score = el<HTMLElement>('hud-score');
  private readonly calloutBox = el<HTMLElement>('hud-callouts');
  private readonly live: LiveCallout[] = [];
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private last = { speed: -1, alt: -1, drop: Number.NaN, score: -1 };

  show(on: boolean): void {
    this.root.hidden = !on;
  }

  update(speedMs: number, altitude: number, drop: number, score: number, time: number): void {
    const speed = Math.round(speedMs * 3.6);
    const alt = Math.round(altitude);
    const d = Math.round(drop);
    if (speed !== this.last.speed) this.speed.textContent = String(speed);
    if (alt !== this.last.alt) this.alt.textContent = alt.toLocaleString('en-US');
    if (d !== this.last.drop) this.drop.textContent = d.toLocaleString('en-US');
    if (score !== this.last.score) this.score.textContent = score.toLocaleString('en-US');
    this.last = { speed, alt, drop: d, score };

    for (let k = this.live.length - 1; k >= 0; k--) {
      const c = this.live[k];
      if (!c) continue;
      const age = time - c.born;
      if (age > CALLOUT_SECONDS || age < 0) {
        c.node.remove();
        this.live.splice(k, 1);
        continue;
      }
      const t = age / CALLOUT_SECONDS;
      const opacity = t < 0.08 ? t / 0.08 : t > 0.72 ? 1 - (t - 0.72) / 0.28 : 1;
      c.node.style.opacity = opacity.toFixed(3);
      if (!this.reducedMotion) {
        const rise = t < 0.08 ? 10 * (1 - t / 0.08) : -8 * Math.max(0, (t - 0.72) / 0.28);
        const scale = t < 0.08 ? 0.96 + 0.04 * (t / 0.08) : 1;
        c.node.style.transform = `translateY(${rise.toFixed(1)}px) scale(${scale.toFixed(3)})`;
      }
    }
  }

  callout(c: Callout, time: number): void {
    const node = document.createElement('div');
    node.className = `callout ${c.tone}`;
    const text = document.createElement('div');
    text.className = 'callout-text';
    text.textContent = c.text;
    const detail = document.createElement('div');
    detail.className = 'callout-detail';
    detail.textContent = c.detail;
    node.append(text, detail);
    node.style.opacity = '0';
    this.calloutBox.prepend(node);
    this.live.push({ node, born: time });
    while (this.live.length > MAX_CALLOUTS) this.live.shift()?.node.remove();
  }

  clearCallouts(): void {
    for (const c of this.live) c.node.remove();
    this.live.length = 0;
  }
}

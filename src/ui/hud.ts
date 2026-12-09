// Heads-up display: race clock and penalties, gates and course progress, the
// next-gate pointer, score with the combo multiplier, speed, trick callouts,
// short banners (gate missed, off course, finish), the FPS readout and the
// first-run hints. Free ride swaps the race block for altitude and drop.
//
// Callouts fade on game time (not CSS animations), so they behave the same in
// play and in frame-by-frame recordings. Text only changes when its value does.

import type { Callout } from '../gameplay/tricks.ts';
import type { GateState, RunMode } from '../gameplay/run.ts';
import { formatTime } from '../gameplay/records.ts';

const CALLOUT_SECONDS = 2.2;
const MAX_CALLOUTS = 3;

function el<T extends Element>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as unknown as T;
}

interface LiveCallout {
  readonly node: HTMLElement;
  readonly born: number;
}

export interface RaceHud {
  readonly time: number;
  readonly penalty: number;
  readonly progress: number;
  /** 1-based number of the next gate, or gateCount + 1 when only the finish is left. */
  readonly nextGate: number;
  readonly gateCount: number;
  /** Bearing of the next gate relative to the view, radians (0 = straight ahead, positive = right). */
  readonly bearing: number;
  readonly distance: number;
  readonly finishNext: boolean;
}

export class Hud {
  private readonly root = el<HTMLElement>('hud');
  private readonly speed = el<HTMLElement>('hud-speed');
  private readonly alt = el<HTMLElement>('hud-alt');
  private readonly drop = el<HTMLElement>('hud-drop');
  private readonly time = el<HTMLElement>('hud-time');
  private readonly penalty = el<HTMLElement>('hud-penalty');
  private readonly progress = el<HTMLElement>('hud-progress-fill');
  private readonly gate = el<HTMLElement>('hud-gate');
  private readonly gateCount = el<HTMLElement>('hud-gate-count');
  private readonly gateDots = el<HTMLElement>('hud-gate-dots');
  private readonly nextArrow = el<SVGElement>('hud-next-arrow');
  private readonly nextText = el<HTMLElement>('hud-next-text');
  private readonly score = el<HTMLElement>('hud-score');
  private readonly combo = el<HTMLElement>('hud-combo');
  private readonly comboFill = el<HTMLElement>('hud-combo-fill');
  private readonly fps = el<HTMLElement>('hud-fps');
  private readonly banner = el<HTMLElement>('hud-banner');
  private readonly calloutBox = el<HTMLElement>('hud-callouts');
  private readonly live: LiveCallout[] = [];
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private last = { speed: -1, alt: Number.NaN, drop: Number.NaN, score: -1, combo: '', time: '', penalty: -1, gate: '', next: '', bearing: Number.NaN, progress: -1 };
  private bannerUntil = 0;
  private bannerKey = '';

  show(on: boolean): void {
    this.root.hidden = !on;
  }

  setMode(mode: RunMode, gateCount: number): void {
    this.root.dataset['mode'] = mode;
    this.gateCount.textContent = String(gateCount);
    this.gateDots.replaceChildren();
    // One dot per gate when they fit; long courses just show the count.
    if (gateCount <= 24) {
      for (let k = 0; k < gateCount; k++) {
        const dot = document.createElement('i');
        dot.dataset['state'] = 'pending';
        this.gateDots.append(dot);
      }
    }
    this.last.gate = '';
    this.last.time = '';
    this.last.penalty = -1;
    this.setScore(0, 1, 0);
    this.hideBanner();
  }

  /** Rider readouts, once per frame (called by the game). */
  update(speedMs: number, altitude: number, drop: number, time: number): void {
    const speed = Math.round(speedMs * 3.6);
    const alt = Math.round(altitude);
    const d = Math.round(drop);
    if (speed !== this.last.speed) this.speed.textContent = String(speed);
    if (alt !== this.last.alt) this.alt.textContent = alt.toLocaleString('en-US');
    if (d !== this.last.drop) this.drop.textContent = d.toLocaleString('en-US');
    this.last.speed = speed;
    this.last.alt = alt;
    this.last.drop = d;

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
    if (this.bannerUntil > 0 && time > this.bannerUntil) this.hideBanner();
  }

  /** The race block: clock, penalties, gates, progress and the next-gate pointer. */
  race(r: RaceHud): void {
    const t = formatTime(r.time);
    if (t !== this.last.time) this.time.textContent = t;
    this.last.time = t;
    if (r.penalty !== this.last.penalty) {
      this.penalty.hidden = r.penalty <= 0;
      this.penalty.textContent = `+${r.penalty} s`;
      this.last.penalty = r.penalty;
    }
    const p = Math.round(r.progress * 1000) / 10;
    if (p !== this.last.progress) this.progress.style.width = `${p}%`;
    this.last.progress = p;
    const gate = r.finishNext ? 'finish' : String(Math.min(r.nextGate, r.gateCount));
    if (gate !== this.last.gate) this.gate.textContent = r.finishNext ? String(r.gateCount) : gate;
    this.last.gate = gate;
    const next = r.finishNext ? `Finish ${Math.round(r.distance)} m` : `Gate ${r.nextGate} · ${Math.round(r.distance)} m`;
    if (next !== this.last.next) this.nextText.textContent = next;
    this.last.next = next;
    const deg = Math.round((r.bearing * 180) / Math.PI);
    if (deg !== this.last.bearing) this.nextArrow.style.transform = `rotate(${deg}deg)`;
    this.last.bearing = deg;
  }

  /** Colours a gate's dot as passed or missed. */
  gateDot(index: number, state: GateState): void {
    const dot = this.gateDots.children[index] as HTMLElement | undefined;
    if (dot) dot.dataset['state'] = state;
  }

  /** Free-ride clock (no race block). */
  freeClock(time: number): void {
    const t = formatTime(time);
    if (t !== this.last.time) this.time.textContent = t;
    this.last.time = t;
  }

  setScore(score: number, multiplier: number, comboShare: number): void {
    if (score !== this.last.score) this.score.textContent = score.toLocaleString('en-US');
    this.last.score = score;
    const combo = multiplier > 1 ? `x${multiplier.toFixed(1).replace(/\.0$/, '')}` : '';
    if (combo !== this.last.combo) {
      this.combo.hidden = combo === '';
      this.combo.textContent = combo;
    }
    this.last.combo = combo;
    this.comboFill.style.transform = `scaleX(${Math.max(0, Math.min(1, comboShare)).toFixed(3)})`;
  }

  setFps(fps: number | null): void {
    this.fps.hidden = fps === null;
    if (fps !== null) this.fps.textContent = `${Math.round(fps)} fps`;
  }

  /**
   * A short line in the middle of the screen. `key` stops the same banner
   * restarting every frame; `until` is a game time, or 0 to keep it up.
   */
  showBanner(key: string, text: string, tone: 'good' | 'bad' | 'info', until: number): void {
    if (key === this.bannerKey && !this.banner.hidden) {
      this.bannerUntil = until;
      return;
    }
    this.bannerKey = key;
    this.banner.textContent = text;
    this.banner.dataset['tone'] = tone;
    this.banner.hidden = false;
    this.bannerUntil = until;
  }

  hideBanner(key?: string): void {
    if (key !== undefined && key !== this.bannerKey) return;
    this.banner.hidden = true;
    this.bannerKey = '';
    this.bannerUntil = 0;
  }

  callout(c: Callout, time: number): void {
    const node = document.createElement('div');
    node.className = `callout ${c.tone}`;
    if (c.grade) node.dataset['grade'] = c.grade;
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

  /** Adds a combo line to the newest callout (the trick it multiplied). */
  tagLatest(text: string): void {
    const newest = this.live[this.live.length - 1];
    if (!newest) return;
    const tag = document.createElement('div');
    tag.className = 'callout-combo';
    tag.textContent = text;
    newest.node.append(tag);
  }

  clearCallouts(): void {
    for (const c of this.live) c.node.remove();
    this.live.length = 0;
    this.hideBanner();
  }
}

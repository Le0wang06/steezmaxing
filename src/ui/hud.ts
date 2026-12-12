// Heads-up display: race clock and penalties, gates and course progress, the
// next-gate pointer, score with the combo multiplier, speed, trick callouts,
// short banners (gate missed, off course, finish), the FPS readout and the
// first-run hints. Free ride swaps the race block for altitude and drop.
//
// The landing moment and live earning (the fun/juice pass):
// - a landed trick's callout is laid out in parts (grade tag, name, points, style), so the long line
//   "PERFECT · BS 720 INDY +4,850 · STYLE ×2.4" stays one readable line; a perfect landing adds the
//   "PERFECT LANDING ×n" pill, and GRADE_DELAY_S later the grade word (GOOD .. LEGENDARY) punches in;
// - in the air, the earning stack on the left: the running trick total, a NEW tag for a trick not landed
//   yet this run, the combo timer, and compact pills that tick per half turn, per flip and per grab step;
// - a crash adds a line to its callout saying what was banked and what combo was lost.
//
// Callouts and pills fade on game time (not CSS animations), so they behave the same in play and in
// frame-by-frame recordings, and slow down with the slow-motion. Text only changes when its value does.
//
// The scorer's word comes first; each field is optional, and absent the HUD works the answer out itself:
//   Callout.perfectChain: number  perfect landings in a row, this one included. Absent, the HUD counts them.
//   Callout.perfectBonus: number  the bonus the landing paid (SCORING.perfectBonus x the chain), already in
//                                 Callout.points. Only a perfect landing has one, and only then the pill shows "+X".
//   Callout.isNew: boolean        first landing of this trick this run (else: a name not landed yet this run).
//   RiderState.spinDone: boolean  the spin has stopped: the half turns then count to the nearest one, as the
//                                 landing names it, else floor(spin / 180) (airTicker.halfTurns).

import type { Callout } from '../gameplay/tricks.ts';
import type { GateState, RunMode } from '../gameplay/run.ts';
import { formatTime } from '../gameplay/records.ts';
import { airReadout, createAirReadout } from '../gameplay/airReadout.ts';
import type { RiderState } from '../physics/physics.ts';
import { AudioEngine } from '../effects/audio.ts';
import { GRADE_DELAY_S, gradeWord } from '../effects/landingFeel.ts';
import { AirTicker, type AirTickKind } from './airTicker.ts';

const CALLOUT_SECONDS = 2.2;
/** A landing or a bail stays up longer: the grade word or the banked line needs reading time. */
const LANDING_SECONDS = 2.9;
const MAX_CALLOUTS = 3;
/** Pills in the air: how many at once, and how long each stays (game seconds). */
const MAX_PILLS = 5;
const PILL_SECONDS = 1.6;
/** The earning stack lingers this long after touchdown, fading (game seconds). */
const EARN_LINGER_S = 0.7;

function el<T extends Element>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as unknown as T;
}

function part(tag: 'div' | 'span' | 'i' | 'b', className: string, parent: HTMLElement, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  parent.append(node);
  return node;
}

const fmt = (v: number): string => Math.round(v).toLocaleString('en-US');

/** The parts of a compact popup line "PERFECT · BS 720 INDY +4,850 · STYLE ×2.4". */
export interface PopupParts {
  readonly grade: string;
  readonly name: string;
  readonly points: string;
  readonly style: string;
}

const POPUP = /^(PERFECT|CLEAN|SKETCHY) · (.+) (\+[\d,]+) · STYLE (×[\d.]+)$/;

/** Splits a popup line into its parts, or null for any other text (crashes, ground tricks, notices). */
export function parsePopup(text: string): PopupParts | null {
  // The board already renders the NEW badge separately.
  const m = POPUP.exec(text.replace(/ · NEW$/, ''));
  if (!m) return null;
  return { grade: m[1] ?? '', name: m[2] ?? '', points: m[3] ?? '', style: m[4] ?? '' };
}

/**
 * The perfect-landing pill's numbers: the chain from the scorer when the callout carries it (else `counted`, the
 * HUD's own count of perfect landings in a row, plus this one), and the bonus the scorer paid (null when it paid none,
 * so no "+X" is made up).
 */
export function perfectPillOf(c: Pick<Callout, 'perfectChain' | 'perfectBonus'>, counted: number): { chain: number; bonus: number | null } {
  const chain = c.perfectChain !== undefined && c.perfectChain > 0 ? Math.round(c.perfectChain) : counted + 1;
  return { chain, bonus: c.perfectBonus !== undefined && c.perfectBonus > 0 ? c.perfectBonus : null };
}

/** NEW on a landing callout: the scorer's word when it gives one, else a trick name not landed yet this run. */
export function isNewCallout(c: Pick<Callout, 'trick' | 'grade' | 'isNew'>, landed: ReadonlySet<string>): boolean {
  if (c.trick === undefined || c.grade === undefined) return false;
  return c.isNew ?? !landed.has(c.trick);
}

/** What a crash cost and kept, for the line under its callout. */
export interface BailInfo {
  /** The run's score after the crash: everything banked. */
  readonly banked: number;
  /** Tricks in the combo the crash ended (0 for none). */
  readonly chain: number;
  /** The combo's multiplier when it ended. */
  readonly multiplier: number;
  /** Points the crash took away, when the rules keep an unbanked pot; null when nothing is lost but the multiplier. */
  readonly lost: number | null;
}

/** "12,400 banked" and "combo ×2.5 lost": the two halves of the bail line. */
export function bailLine(info: BailInfo): { kept: string; lost: string } {
  const lost: string[] = [];
  if (info.lost !== null && info.lost > 0) lost.push(`-${fmt(info.lost)}`);
  if (info.chain >= 1) lost.push(info.multiplier > 1 ? `combo ×${info.multiplier.toFixed(1).replace(/\.0$/, '')} lost` : 'combo lost');
  return { kept: `${fmt(Math.max(0, info.banked))} banked`, lost: lost.join(' ') };
}

interface LiveCallout {
  readonly node: HTMLElement;
  readonly born: number;
  readonly life: number;
  /** The grade word, shown GRADE_DELAY_S after the callout (null: none). */
  readonly word: HTMLElement | null;
  shown: boolean;
}

interface Pill {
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
  /** Trick names landed this run (for NEW), and perfect landings in a row (when the scorer does not count them). */
  private readonly landed = new Set<string>();
  private perfectRun = 0;
  private comboShare = 0;
  // The earning stack (left of the rider, out of the centre of the frame).
  private readonly earn: HTMLElement;
  private readonly earnValue: HTMLElement;
  private readonly earnNew: HTMLElement;
  private readonly earnTimer: HTMLElement;
  private readonly earnTimerFill: HTMLElement;
  private readonly earnPills: HTMLElement;
  private readonly grabPill: HTMLElement;
  private readonly grabLabel: HTMLElement;
  private readonly grabPoints: HTMLElement;
  private readonly pills: Pill[] = [];
  private readonly ticker = new AirTicker();
  private readonly readout = createAirReadout();
  private earnShown = false;
  private earnAt = 0;
  private earnTarget = 0;
  private earnDrawn = 0;
  private lastLiveTime = Number.NaN;
  private lastEarnText = '';

  constructor() {
    this.earn = part('div', 'hud-earn', this.root);
    this.earn.hidden = true;
    this.earn.setAttribute('aria-hidden', 'true');
    const head = part('div', 'earn-head', this.earn);
    const row = part('div', 'earn-row', head);
    part('span', 'earn-label', row, 'Trick');
    this.earnValue = part('span', 'earn-value', row, '+0');
    this.earnNew = part('span', 'earn-new', row, 'NEW');
    this.earnNew.hidden = true;
    this.earnTimer = part('div', 'earn-timer', head);
    this.earnTimerFill = part('i', '', this.earnTimer);
    this.grabPill = part('div', 'earn-pill earn-grab', this.earn);
    this.grabPill.hidden = true;
    this.grabLabel = part('span', 'pill-label', this.grabPill);
    this.grabPoints = part('span', 'pill-points', this.grabPill);
    this.earnPills = part('div', 'earn-pills', this.earn);
  }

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
      if (age > c.life || age < 0) {
        c.node.remove();
        this.live.splice(k, 1);
        continue;
      }
      if (c.word && !c.shown && age >= GRADE_DELAY_S) {
        c.shown = true;
        c.word.dataset['shown'] = 'true';
      }
      if (c.word && c.shown) {
        // The word punches in: oversized, settling to its size over 0.18 s.
        const p = Math.min(1, (age - GRADE_DELAY_S) / 0.18);
        c.word.style.opacity = Math.min(1, p * 2).toFixed(3);
        if (!this.reducedMotion) c.word.style.transform = `scale(${(1 + 0.35 * (1 - p) * (1 - p)).toFixed(3)})`;
      }
      const t = age / c.life;
      const opacity = t < 0.06 ? t / 0.06 : t > 0.78 ? 1 - (t - 0.78) / 0.22 : 1;
      c.node.style.opacity = opacity.toFixed(3);
      if (!this.reducedMotion) {
        const rise = t < 0.06 ? 10 * (1 - t / 0.06) : -8 * Math.max(0, (t - 0.78) / 0.22);
        const scale = t < 0.06 ? 0.96 + 0.04 * (t / 0.06) : 1;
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
    // The combo ran out: a perfect chain the HUD counts itself ends with it.
    if (comboShare <= 0 && this.comboShare > 0) this.perfectRun = 0;
    this.comboShare = comboShare;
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
    if (c.grade === 'perfect') node.append(this.perfectPill(c));
    else if (c.grade || c.tone === 'bad') this.perfectRun = 0;
    const text = part('div', 'callout-text', node);
    const parts = parsePopup(c.text);
    if (parts) {
      text.dataset['parts'] = 'true';
      part('span', 'ct-grade', text, parts.grade);
      part('span', 'ct-name', text, parts.name);
      part('span', 'ct-points', text, parts.points);
      part('span', 'ct-style', text, `STYLE ${parts.style}`);
    } else text.textContent = c.text;
    // NEW: the scorer's word when it gives one, else a trick name not landed yet this run.
    if (isNewCallout(c, this.landed)) part('span', 'ct-new', text, 'NEW');
    if (c.trick !== undefined) this.landed.add(c.trick);
    part('div', 'callout-detail', node, c.detail);
    // The grade word, after a clean or perfect landing (a sketchy one has earned no fanfare).
    const g = c.grade !== undefined && c.grade !== 'sketchy' ? gradeWord(c.points) : null;
    let word: HTMLElement | null = null;
    if (g) {
      word = part('div', 'callout-word', node, g);
      word.dataset['word'] = g.toLowerCase();
      word.style.opacity = '0';
    }
    node.style.opacity = '0';
    this.calloutBox.prepend(node);
    const landing = c.grade !== undefined || c.tone === 'bad';
    const life = landing ? LANDING_SECONDS : CALLOUT_SECONDS;
    this.live.push({ node, born: time, life, word, shown: false });
    // The landing's callout now says what the trick paid (or that it was lost), so the live total, which
    // counted before the landing's grade, steps aside instead of lingering with a different number.
    if (landing && this.earnShown) this.hideEarn();
    while (this.live.length > MAX_CALLOUTS) this.live.shift()?.node.remove();
  }

  /** "PERFECT LANDING ×n +X": n and X from the scorer (n counted here when it gives none, X shown only when it paid one). */
  private perfectPill(c: Callout): HTMLElement {
    const { chain: n, bonus } = perfectPillOf(c, this.perfectRun);
    this.perfectRun = n;
    const pill = document.createElement('div');
    pill.className = 'callout-pill';
    pill.dataset['chain'] = String(Math.min(n, 5));
    part('span', '', pill, `PERFECT LANDING ×${n}`);
    if (bonus !== null) part('b', '', pill, `+${fmt(bonus)}`);
    return pill;
  }

  /** Adds a combo line to the newest callout (the trick it multiplied). */
  tagLatest(text: string): void {
    const newest = this.live[this.live.length - 1];
    if (!newest) return;
    const tag = document.createElement('div');
    tag.className = 'callout-combo';
    tag.textContent = text;
    // Above the grade word, which stays last.
    if (newest.word) newest.node.insertBefore(tag, newest.word);
    else newest.node.append(tag);
  }

  /**
   * After a crash: says under its callout what the run kept and what the combo lost, so a bail never reads as
   * losing everything. Call it right after the crash's callout.
   */
  bail(info: BailInfo): void {
    this.perfectRun = 0;
    const newest = this.live[this.live.length - 1];
    if (!newest || !newest.node.classList.contains('bad')) return;
    const { kept, lost } = bailLine(info);
    const line = part('div', 'callout-bank', newest.node);
    part('span', 'bank-kept', line, kept);
    if (lost !== '') part('span', 'bank-lost', line, lost);
  }

  /**
   * The live earning stack, once per frame with the rider as the physics last stepped it: the running total,
   * NEW, the combo timer and the pills. A landing callout takes its place at once; an air that scores nothing
   * (no callout) lets it fade out over EARN_LINGER_S.
   */
  air(r: RiderState): void {
    const time = r.time;
    const dt = Number.isFinite(this.lastLiveTime) && time >= this.lastLiveTime ? time - this.lastLiveTime : 0;
    this.lastLiveTime = time;
    const a = airReadout(r, r.discipline, this.readout);
    for (const t of this.ticker.observe(a, r.spinDone)) {
      if (t.kind === 'grab') this.grabPill.dataset['pulse'] = String(t.count % 2);
      else this.addPill(t.label, t.points, t.kind, time);
      AudioEngine.current?.tick(t.kind, t.count);
    }
    if (a.active) {
      this.earnAt = time;
      this.earnTarget = a.points;
      if (!this.earnShown) {
        this.earnShown = true;
        this.earn.hidden = false;
        this.earnDrawn = 0;
      }
      this.earn.style.opacity = '1';
      const fresh = a.title !== '' && !this.landed.has(a.title);
      if (this.earnNew.hidden === fresh) this.earnNew.hidden = !fresh;
      const grab = this.ticker.liveGrab(a);
      this.grabPill.hidden = grab === null;
      if (grab) {
        if (this.grabLabel.textContent !== grab.label) this.grabLabel.textContent = grab.label;
        const g = `+${fmt(grab.points)}`;
        if (this.grabPoints.textContent !== g) this.grabPoints.textContent = g;
      }
    } else if (this.earnShown) {
      const since = time - this.earnAt;
      if (since > EARN_LINGER_S || since < 0) {
        this.hideEarn();
        return;
      }
      this.earn.style.opacity = (1 - since / EARN_LINGER_S).toFixed(3);
    }
    if (!this.earnShown) return;
    // The total counts up to the readout's value, fast, so it reads as live rather than lagging.
    this.earnDrawn += (this.earnTarget - this.earnDrawn) * (1 - Math.exp(-dt * 30));
    if (Math.abs(this.earnTarget - this.earnDrawn) < 1) this.earnDrawn = this.earnTarget;
    const text = `+${fmt(this.earnDrawn)}`;
    if (text !== this.lastEarnText) this.earnValue.textContent = text;
    this.lastEarnText = text;
    this.earnTimer.hidden = this.comboShare <= 0;
    this.earnTimerFill.style.transform = `scaleX(${Math.max(0, Math.min(1, this.comboShare)).toFixed(3)})`;
    for (let k = this.pills.length - 1; k >= 0; k--) {
      const p = this.pills[k];
      if (!p) continue;
      const age = time - p.born;
      if (age > PILL_SECONDS || age < 0) {
        p.node.remove();
        this.pills.splice(k, 1);
        continue;
      }
      const u = age / PILL_SECONDS;
      p.node.style.opacity = (u < 0.75 ? 1 : 1 - (u - 0.75) / 0.25).toFixed(3);
      if (!this.reducedMotion) p.node.style.transform = `translateX(${(u < 0.08 ? -12 * (1 - u / 0.08) : 0).toFixed(1)}px)`;
    }
  }

  private addPill(label: string, points: number, kind: AirTickKind, time: number): void {
    const node = document.createElement('div');
    node.className = 'earn-pill';
    node.dataset['kind'] = kind;
    part('span', 'pill-label', node, label);
    part('span', 'pill-points', node, `+${fmt(points)}`);
    this.earnPills.prepend(node);
    this.pills.push({ node, born: time });
    while (this.pills.length > MAX_PILLS) this.pills.shift()?.node.remove();
  }

  private hideEarn(): void {
    this.earnShown = false;
    this.earn.hidden = true;
    this.grabPill.hidden = true;
    for (const p of this.pills) p.node.remove();
    this.pills.length = 0;
    this.ticker.reset();
  }

  /** A new run: no callouts, banners or earning stack, and every trick is new again. */
  clearCallouts(): void {
    for (const c of this.live) c.node.remove();
    this.live.length = 0;
    this.hideBanner();
    this.hideEarn();
    this.landed.clear();
    this.perfectRun = 0;
    this.comboShare = 0;
    this.lastLiveTime = Number.NaN;
  }
}

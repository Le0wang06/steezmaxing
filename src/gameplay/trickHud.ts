// The trick part of the HUD, built into the existing #hud: the trick card beside the rider (the name it would
// land as, the spin, flip and grab so far, and a one-line coaching hint), the combo line and the free-ride
// session line inside the score chip, and the first-ride trick hints above the control chips. The running
// total in the air is not here: the left earning stack (src/ui/hud.ts, src/ui/airTicker.ts) is the one score
// readout. All the numbers come from the gameplay modules; this only draws them, and only touches the DOM
// when a value changes. Styles: the "Tricks" block at the end of src/styles.css.

import type { Device } from '../camera/devices.ts';
import type { AirReadout } from './airReadout.ts';
import { TRICK_HINT_LABELS, type TrickHint } from './trickHints.ts';

function div(className: string, parent?: HTMLElement): HTMLElement {
  const node = document.createElement('div');
  node.className = className;
  parent?.append(node);
  return node;
}

function set(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

const n = (v: number): string => Math.round(v).toLocaleString('en-US');

export interface SessionLine {
  /** The medal reached so far, or null. */
  readonly tier: string | null;
  /** The next medal and its score, or null after the last. */
  readonly next: { readonly name: string; readonly score: number } | null;
  /** Best session score here before this one, or 0. */
  readonly best: number;
  /** This session has passed the stored best. */
  readonly beating: boolean;
}

export class TrickHud {
  private readonly air: HTMLElement;
  private readonly airTitle: HTMLElement;
  private readonly airSpin: HTMLElement;
  private readonly airFlip: HTMLElement;
  private readonly airGrab: HTMLElement;
  private readonly airGrabBar: HTMLElement;
  private readonly airCue: HTMLElement;
  private readonly chain: HTMLElement;
  private readonly chainText: HTMLElement;
  private readonly session: HTMLElement;
  private readonly hints: HTMLElement;
  private readonly hintNodes = new Map<TrickHint, HTMLElement>();
  private device: Device = 'keyboard';
  private pending: TrickHint[] = [];
  private airShown = false;

  private static instance: TrickHud | null = null;

  /** One set of elements for the page: a ride starts a new Session each time, the HUD stays. */
  static shared(): TrickHud {
    TrickHud.instance ??= new TrickHud();
    return TrickHud.instance;
  }

  constructor(hud: HTMLElement = document.getElementById('hud') as HTMLElement) {
    this.air = div('hud-air', hud);
    this.air.hidden = true;
    this.air.setAttribute('aria-hidden', 'true');
    this.airTitle = div('air-title', this.air);
    const meters = div('air-meters', this.air);
    this.airSpin = div('air-meter', meters);
    this.airFlip = div('air-meter', meters);
    this.airGrab = div('air-meter', meters);
    this.airGrabBar = div('air-grab-bar', this.airGrab);
    this.airGrabBar.append(document.createElement('i'));
    this.airCue = div('air-cue', this.air);

    const score = hud.querySelector<HTMLElement>('.hud-score');
    this.chain = div('hud-chain', score ?? hud);
    this.chain.hidden = true;
    this.chainText = div('hud-chain-text', this.chain);
    this.session = div('hud-session', score ?? hud);
    this.session.hidden = true;

    this.hints = div('hud-trick-hints', hud);
    this.hints.hidden = true;
    this.hints.setAttribute('aria-hidden', 'true');
  }

  /**
   * Draws the live trick (hidden on the snow and on a bump). While an ollie charges with a wind-up, the card shows
   * just the tier it will throw ("Wind-up 720 + backflip"), so the commitment is readable before the lip.
   */
  update(r: AirReadout): void {
    if (!r.active && r.wind !== '') {
      this.show(true);
      this.air.dataset['wind'] = 'true';
      set(this.airTitle, `Wind-up ${r.wind}`);
      this.airSpin.hidden = true;
      this.airFlip.hidden = true;
      this.airGrab.hidden = true;
      set(this.airCue, '');
      this.air.dataset['ready'] = 'false';
      return;
    }
    if (!r.active) {
      this.show(false);
      return;
    }
    this.show(true);
    this.air.dataset['wind'] = 'false';
    set(this.airTitle, r.title);
    const spin = Math.round(r.spinDeg / 5) * 5;
    set(this.airSpin, spin >= 5 ? `Spin ${spin}°` : '');
    this.airSpin.hidden = spin < 5;
    const flip = Math.round(Math.max(r.flipDeg, r.rollDeg) / 5) * 5;
    set(this.airFlip, flip >= 5 ? `Flip ${flip}°` : '');
    this.airFlip.hidden = flip < 5;
    this.airGrab.hidden = r.grab === null;
    if (r.grab !== null) {
      const label = `${r.grab.charAt(0).toUpperCase()}${r.grab.slice(1)} ${r.grabTime.toFixed(1)} s`;
      const text = this.airGrab.firstChild;
      if (text && text.nodeType === Node.TEXT_NODE) {
        if (text.textContent !== label) text.textContent = label;
      } else this.airGrab.prepend(document.createTextNode(label));
      (this.airGrabBar.firstElementChild as HTMLElement).style.transform = `scaleX(${r.grabShare.toFixed(2)})`;
    }
    const ready = r.landable && !r.turning;
    this.air.dataset['ready'] = ready ? 'true' : 'false';
    set(this.airCue, ready ? 'Land it' : r.plan !== '' ? `for ${r.plan}` : r.landable ? '' : 'Finish the turn');
  }

  private show(on: boolean): void {
    if (on === this.airShown) return;
    this.air.hidden = !on;
    this.airShown = on;
    this.hints.dataset['air'] = on ? 'true' : 'false';
  }

  /** The combo line: tricks in the chain, its multiplier and what it has made. */
  setChain(chain: number, multiplier: number, points: number): void {
    this.chain.hidden = chain <= 0;
    if (chain <= 0) return;
    const fmt = (v: number): string => v.toFixed(1).replace(/\.0$/, '');
    // One trick is not a combo yet: say what the next landing is worth. The score chip's bar shows the time left.
    set(this.chainText, chain === 1 ? `Land another for x${fmt(multiplier + 0.5)}` : `Combo ${chain} · x${fmt(multiplier)} · ${n(points)}`);
  }

  /** The free-ride session line under the score; null hides it (a race has gates to chase instead). */
  setSession(s: SessionLine | null): void {
    this.session.hidden = s === null;
    if (!s) return;
    const parts: string[] = [];
    if (s.tier) parts.push(s.tier);
    if (s.next) parts.push(`next ${s.next.name} ${n(s.next.score)}`);
    else parts.push('top medal');
    if (s.best > 0) parts.push(s.beating ? 'new best' : `best ${n(s.best)}`);
    set(this.session, parts.join(' · '));
    this.session.dataset['beating'] = s.beating ? 'true' : 'false';
  }

  /** Builds the hint chips for the hints still to learn. */
  showHints(pending: readonly TrickHint[], device: Device): void {
    this.pending = [...pending];
    this.device = device;
    this.hints.replaceChildren();
    this.hintNodes.clear();
    for (const h of this.pending) {
      const chip = div('hint trick-hint', this.hints);
      chip.dataset['hint'] = h;
      this.hintNodes.set(h, chip);
    }
    this.labelHints();
    this.hints.hidden = this.hintNodes.size === 0;
  }

  setDevice(device: Device): void {
    if (device === this.device) return;
    this.device = device;
    this.labelHints();
  }

  /** Fades the hint for something the rider has just done. */
  learned(h: TrickHint): void {
    const chip = this.hintNodes.get(h);
    if (!chip) return;
    chip.classList.add('learned');
    this.hintNodes.delete(h);
    window.setTimeout(() => {
      chip.remove();
      if (this.hintNodes.size === 0) this.hints.hidden = true;
    }, 700);
  }

  hideHints(): void {
    this.hints.replaceChildren();
    this.hintNodes.clear();
    this.hints.hidden = true;
  }

  /** A new run: nothing live, no chain. */
  clear(): void {
    this.air.hidden = true;
    this.airShown = false;
    this.chain.hidden = true;
  }

  private labelHints(): void {
    for (const [h, chip] of this.hintNodes) {
      const [key, action] = TRICK_HINT_LABELS[this.device][h];
      const k = document.createElement('kbd');
      k.textContent = key;
      const what = document.createElement('b');
      what.textContent = ` ${action}`;
      chip.replaceChildren(k, what);
    }
  }
}

// The results screen, the settings panel and the menu's mountain cards.
// main.ts decides when each opens; these fill them and wire their controls.

import { countGoals } from '../gameplay/goals.ts';
import { formatTime, type MountainBest } from '../gameplay/records.ts';
import { RULES } from '../gameplay/run.ts';
import type { Finished } from '../gameplay/session.ts';
import { parseLandingMode, QUALITY_LEVELS, type QualityLevel, type SettingsStore } from '../gameplay/settings.ts';
import { SCORING } from '../gameplay/tricks.ts';
import { LANDING_MODES, type LandingMode } from '../physics/physics.ts';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function stat(dl: HTMLElement, label: string, value: string): void {
  const div = document.createElement('div');
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  div.append(dt, dd);
  dl.append(div);
}

function signed(seconds: number): string {
  return `${seconds < 0 ? '-' : '+'}${Math.abs(seconds).toFixed(2)} s`;
}

export class ResultsScreen {
  private readonly where = el<HTMLElement>('results-where');
  private readonly title = el<HTMLElement>('results-title');
  private readonly time = el<HTMLElement>('results-time');
  private readonly timeDetail = el<HTMLElement>('results-time-detail');
  private readonly timeBest = el<HTMLElement>('results-time-best');
  private readonly score = el<HTMLElement>('results-score');
  private readonly scoreDetail = el<HTMLElement>('results-score-detail');
  private readonly scoreBest = el<HTMLElement>('results-score-best');
  private readonly stats = el<HTMLElement>('results-stats');
  private readonly goals = el<HTMLUListElement>('results-goals');

  fill(f: Finished): void {
    const r = f.result;
    const u = f.update;
    this.where.textContent = `${f.mountain.name} · ${f.mountain.discipline === 'ski' ? 'Ski' : 'Snowboard'}`;
    this.title.textContent = u?.newBestTime && u.previous?.time != null ? 'New best time' : u?.newBestTime ? 'First finish' : 'Finished';

    this.time.textContent = formatTime(r.time);
    const detail =
      r.gatesMissed > 0
        ? `${formatTime(r.rawTime)} on the clock + ${r.gatesMissed} missed ${r.gatesMissed === 1 ? 'gate' : 'gates'} x ${RULES.missPenaltyS} s`
        : 'Every gate, no penalties';
    const bonuses = Math.round(r.bonusTime / RULES.kickerBonusS);
    this.timeDetail.textContent =
      bonuses > 0 ? `${detail}, ${bonuses} clean ${bonuses === 1 ? 'landing' : 'landings'} off kickers - ${r.bonusTime.toFixed(1)} s` : detail;
    this.score.textContent = r.score.toLocaleString('en-US');
    this.scoreDetail.textContent = r.tricks === 0 ? 'No tricks landed' : `${r.tricks} ${r.tricks === 1 ? 'trick' : 'tricks'}, best combo ${r.bestChain}`;

    this.timeBest.replaceChildren();
    this.scoreBest.replaceChildren();
    if (!u) {
      this.timeBest.textContent = 'Autopilot run, not saved';
    } else {
      const prevTime = u.previous?.time ?? null;
      if (u.newBestTime && prevTime !== null) this.badge(this.timeBest, `Best by ${Math.abs(r.time - prevTime).toFixed(2)} s`);
      else if (u.newBestTime) this.badge(this.timeBest, 'Personal best');
      else this.timeBest.textContent = `Best ${formatTime(u.current.time)} (${signed(r.time - (u.current.time ?? r.time))})`;
      const prevScore = u.previous?.score ?? 0;
      if (u.newBestScore && prevScore > 0) this.badge(this.scoreBest, `Best by ${(r.score - prevScore).toLocaleString('en-US')}`);
      else if (u.newBestScore) this.badge(this.scoreBest, 'Personal best');
      else this.scoreBest.textContent = `Best ${u.current.score.toLocaleString('en-US')}`;
    }

    this.stats.replaceChildren();
    stat(this.stats, 'Gates', `${r.gatesPassed} of ${r.gateCount}`);
    stat(this.stats, 'Top speed', `${Math.round(r.topSpeed * 3.6)} km/h`);
    stat(this.stats, 'Air time', `${r.airTime.toFixed(1)} s`);
    stat(this.stats, 'Best trick', r.bestTrick ? `${r.bestTrick.name}, ${r.bestTrick.points.toLocaleString('en-US')}` : 'None yet');

    this.goals.replaceChildren();
    const everMet = u?.current.goals ?? f.goalsMet;
    for (const g of f.goals) {
      const li = document.createElement('li');
      const now = (f.goalsMet & g.bit) !== 0;
      const before = (everMet & g.bit) !== 0 && !now;
      li.dataset['state'] = now ? (u && (u.newGoals & g.bit) !== 0 ? 'new' : 'met') : before ? 'before' : 'open';
      const mark = document.createElement('span');
      mark.className = 'goal-mark';
      mark.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'goal-text';
      text.textContent = g.text;
      const state = document.createElement('span');
      state.className = 'goal-state';
      state.textContent = li.dataset['state'] === 'new' ? 'New' : now ? 'Done' : before ? 'Done before' : 'Not yet';
      li.append(mark, text, state);
      this.goals.append(li);
    }
  }

  private badge(host: HTMLElement, text: string): void {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = text;
    host.append(b);
  }
}

/** The landing modes as the settings screen names and describes them, one line each (docs/GAMEPLAY.md, "Landing modes"). */
export const LANDING_MODE_TEXT: Readonly<Record<LandingMode, { readonly label: string; readonly line: string }>> = {
  auto: { label: 'Auto', line: 'The game plans each spin and flip and lines up your landing. Easiest.' },
  assisted: { label: 'Assisted', line: 'You call the trick; small errors are trimmed just before touchdown.' },
  manual: { label: 'Manual', line: `No help at all: you fly every degree, and landings pay ×${SCORING.manualFactor}.` },
};

/** Builds the Landing fieldset (radios named "landingMode" and a line describing the chosen mode). */
function landingFieldset(): { fieldset: HTMLFieldSetElement; help: HTMLElement } {
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'setting setting-landing';
  const legend = document.createElement('legend');
  legend.textContent = 'Landing';
  const group = document.createElement('div');
  group.className = 'segmented segmented-3';
  for (const mode of LANDING_MODES) {
    const label = document.createElement('label');
    label.title = LANDING_MODE_TEXT[mode].line;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'landingMode';
    input.value = mode;
    const span = document.createElement('span');
    span.textContent = LANDING_MODE_TEXT[mode].label;
    label.append(input, span);
    group.append(label);
  }
  const help = document.createElement('p');
  help.className = 'setting-help';
  help.id = 'settings-landing-help';
  help.setAttribute('aria-live', 'polite');
  group.setAttribute('aria-describedby', help.id);
  fieldset.append(legend, group, help);
  return { fieldset, help };
}

export class SettingsPanel {
  readonly root = el<HTMLElement>('settings');
  private readonly form = el<HTMLFormElement>('settings-form');
  private readonly volume = el<HTMLInputElement>('settings-volume');
  private readonly volumeOut = el<HTMLOutputElement>('settings-volume-out');
  private readonly mute = el<HTMLInputElement>('settings-mute');
  private readonly invert = el<HTMLInputElement>('settings-invert');
  private readonly fps = el<HTMLInputElement>('settings-fps');
  private readonly store: SettingsStore;
  private readonly landingHelp: HTMLElement;
  private onClose: (() => void) | null = null;

  constructor(store: SettingsStore, onClick: () => void) {
    this.store = store;
    // The landing mode (the trick assist) goes after "Ride on", built here so the markup stays the TD's.
    const landing = landingFieldset();
    this.landingHelp = landing.help;
    const ride = this.form.querySelector('input[name="discipline"]')?.closest('fieldset');
    if (ride) ride.after(landing.fieldset);
    else this.form.querySelector('.actions')?.before(landing.fieldset);
    this.form.addEventListener('change', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.name === 'discipline') store.update({ discipline: t.value === 'ski' ? 'ski' : 'snowboard' });
      if (t.name === 'landingMode') {
        const m = parseLandingMode(t.value);
        if (m) {
          store.update({ landingMode: m });
          this.describeLanding(m);
        }
      }
      if (t.name === 'quality') {
        const q = QUALITY_LEVELS.find((l): l is QualityLevel => l === t.value);
        if (q) store.update({ quality: q });
      }
      if (t === this.mute) store.update({ muted: t.checked });
      if (t === this.invert) store.update({ invertSteer: t.checked });
      if (t === this.fps) store.update({ showFps: t.checked });
      onClick();
    });
    this.volume.addEventListener('input', () => {
      const v = Number(this.volume.value) / 100;
      this.volumeOut.textContent = `${Math.round(v * 100)}%`;
      store.update({ volume: v });
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.close();
    });
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  show(onClose: () => void): void {
    this.onClose = onClose;
    const s = this.store.current;
    for (const input of this.form.querySelectorAll<HTMLInputElement>('input[name="quality"]')) input.checked = input.value === s.quality;
    for (const input of this.form.querySelectorAll<HTMLInputElement>('input[name="discipline"]')) input.checked = input.value === s.discipline;
    for (const input of this.form.querySelectorAll<HTMLInputElement>('input[name="landingMode"]')) input.checked = input.value === s.landingMode;
    this.describeLanding(s.landingMode);
    this.volume.value = String(Math.round(s.volume * 100));
    this.volumeOut.textContent = `${Math.round(s.volume * 100)}%`;
    this.mute.checked = s.muted;
    this.invert.checked = s.invertSteer;
    this.fps.checked = s.showFps;
    this.root.hidden = false;
    this.form.querySelector<HTMLInputElement>('input[name="discipline"]:checked')?.focus({ preventScroll: true });
  }

  private describeLanding(mode: LandingMode): void {
    this.landingHelp.textContent = LANDING_MODE_TEXT[mode].line;
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    const done = this.onClose;
    this.onClose = null;
    done?.();
  }
}

/** The best time and goals line on a mountain card. */
export function fillCardBest(node: HTMLElement, best: MountainBest | null, mode: 'race' | 'free'): void {
  if (mode === 'free') {
    node.textContent = 'Free ride';
    node.dataset['empty'] = '';
    return;
  }
  if (!best || best.time === null) {
    node.textContent = 'No time yet';
    node.dataset['empty'] = 'true';
    return;
  }
  node.dataset['empty'] = '';
  node.textContent = `Best ${formatTime(best.time)} · ${countGoals(best.goals)}/3 goals`;
}

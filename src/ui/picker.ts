// The mountain picker on the menu: the curated mountains grouped by region, a
// search box (name, ski town, country words), each card's best time on the board
// and on skis, and the number keys for the first five.

import { MOUNTAINS, filterMountains, groupedMountains, type Mountain } from '../geospatial/mountains.ts';
import type { Discipline } from '../core/discipline.ts';
import { formatTime, type MountainBest } from '../gameplay/records.ts';
import type { RunMode } from '../gameplay/run.ts';

/** The presets the number keys have always started, in key order (a mountain dropped from the list leaves a gap-free shortcut list). */
const SHORTCUT_IDS = ['whistler', 'breithorn', 'mont-blanc', 'mount-hood', 'mount-fuji'] as const;

/** The mountains keys 1..n start. */
export function shortcutMountains(list: readonly Mountain[] = MOUNTAINS): Mountain[] {
  return SHORTCUT_IDS.flatMap((id) => {
    const m = list.find((x) => x.id === id);
    return m ? [m] : [];
  });
}

export type BestLookup = (mountainId: string, discipline: Discipline) => MountainBest | null;

export interface PickerHandlers {
  /** The player chose a mountain. */
  onPick(m: Mountain): void;
  /** The pointer rests on a mountain, or keyboard focus reaches it: a chance to start loading its tiles. */
  onPreview(m: Mountain): void;
}

const PREVIEW_DELAY_MS = 140;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function metres(m: number): string {
  return `${Math.round(m).toLocaleString('en-US')} m`;
}

/** The text under a card: free ride shows the run, a race the best time on each discipline. */
export function bestLine(mountain: Mountain, mode: RunMode, board: MountainBest | null, ski: MountainBest | null): { text: string; empty: boolean } {
  // Non-breaking spaces keep "2,000 m run" in one piece on a narrow card.
  const run = `${metres(mountain.start.verticalM)} run`.replaceAll(' ', '\u00a0');
  if (mode === 'free') return { text: `Free ride · ${run}`, empty: false };
  const t = (b: MountainBest | null): string | null => (b && b.time !== null ? formatTime(b.time) : null);
  const boardTime = t(board);
  const skiTime = t(ski);
  if (boardTime === null && skiTime === null) return { text: `No time yet · ${run}`, empty: true };
  return { text: `Board ${boardTime ?? '–'} · Ski ${skiTime ?? '–'}`, empty: false };
}

export class MountainPicker {
  private readonly root: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly emptyNote: HTMLElement;
  private readonly count: HTMLElement;
  private readonly handlers: PickerHandlers;
  private readonly cards = new Map<string, { button: HTMLButtonElement; best: HTMLElement }>();
  private previewTimer = 0;
  private lookup: BestLookup = () => null;
  private mode: RunMode = 'race';

  constructor(root: HTMLElement, input: HTMLInputElement, emptyNote: HTMLElement, count: HTMLElement, handlers: PickerHandlers) {
    this.root = root;
    this.input = input;
    this.emptyNote = emptyNote;
    this.count = count;
    this.handlers = handlers;
    this.build();
    input.addEventListener('input', () => this.filter());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        // Enter on a search that narrows to one mountain rides it.
        const shown = filterMountains(input.value);
        const only = shown.length === 1 ? shown[0] : undefined;
        if (only) {
          e.preventDefault();
          handlers.onPick(only);
        }
      } else if (e.key === 'ArrowDown') {
        const first = this.root.querySelector<HTMLButtonElement>('.peak:not([hidden])');
        if (first) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Escape' && input.value !== '') {
        e.stopPropagation();
        input.value = '';
        this.filter();
      }
    });
    root.addEventListener('keydown', (e) => {
      if (!(e.target instanceof HTMLButtonElement) || !e.target.classList.contains('peak')) return;
      const cards = [...this.root.querySelectorAll<HTMLButtonElement>('.peak:not([hidden])')];
      const at = cards.indexOf(e.target);
      const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0 || at < 0) return;
      e.preventDefault();
      // Up from the first visible card goes back to the search box.
      if (at + step < 0) input.focus();
      else cards[Math.min(cards.length - 1, at + step)]?.focus();
    });
    this.filter();
  }

  private firstVisible(): HTMLButtonElement | null {
    return this.root.querySelector<HTMLButtonElement>('.peak:not([hidden])');
  }

  private build(): void {
    const keys = new Map(shortcutMountains().map((m, i) => [m.id, i + 1]));
    this.root.replaceChildren();
    for (const { group, mountains } of groupedMountains()) {
      const section = el('section', 'picker-group');
      section.dataset['group'] = group;
      const heading = el('h3', 'picker-heading');
      heading.append(group, el('span', 'picker-count', String(mountains.length)));
      const list = el('ul', 'peaks');
      for (const m of mountains) {
        const li = el('li');
        const button = el('button', 'peak');
        button.type = 'button';
        button.dataset['peak'] = m.id;
        const name = el('span', 'peak-name', m.name);
        const height = el('span', 'peak-height', metres(m.summit.elevM));
        const region = el('span', 'peak-region', m.region);
        const best = el('span', 'peak-best');
        button.append(name, height, region, best);
        const key = keys.get(m.id);
        if (key !== undefined) {
          const kbd = el('kbd', 'peak-key', String(key));
          kbd.setAttribute('aria-hidden', 'true');
          button.append(kbd);
        }
        button.addEventListener('click', () => this.handlers.onPick(m));
        const preview = (): void => {
          window.clearTimeout(this.previewTimer);
          this.previewTimer = window.setTimeout(() => this.handlers.onPreview(m), PREVIEW_DELAY_MS);
        };
        button.addEventListener('pointerenter', (e) => {
          if (e.pointerType === 'mouse') preview();
        });
        button.addEventListener('pointerleave', () => window.clearTimeout(this.previewTimer));
        // A touch or a tap on the card starts loading at once; the click follows.
        button.addEventListener('pointerdown', () => this.handlers.onPreview(m));
        button.addEventListener('focus', preview);
        li.append(button);
        list.append(li);
        this.cards.set(m.id, { button, best });
      }
      section.append(heading, list);
      this.root.append(section);
    }
  }

  /** Re-reads every card's best times (after a ride, a mode or discipline change). */
  refresh(lookup: BestLookup, mode: RunMode): void {
    this.lookup = lookup;
    this.mode = mode;
    for (const m of MOUNTAINS) {
      const card = this.cards.get(m.id);
      if (!card) continue;
      const line = bestLine(m, mode, lookup(m.id, 'snowboard'), lookup(m.id, 'ski'));
      card.best.textContent = line.text;
      card.best.dataset['empty'] = String(line.empty);
    }
  }

  /** Shows only the mountains matching the search box. */
  filter(): void {
    const q = this.input.value;
    const shown = new Set(filterMountains(q).map((m) => m.id));
    for (const [id, card] of this.cards) {
      const li = card.button.parentElement;
      if (li) li.hidden = !shown.has(id);
      card.button.hidden = !shown.has(id);
    }
    for (const section of this.root.querySelectorAll<HTMLElement>('.picker-group')) {
      section.hidden = section.querySelectorAll('.peak:not([hidden])').length === 0;
    }
    this.emptyNote.hidden = shown.size > 0;
    this.emptyNote.textContent = shown.size > 0 ? '' : `No mountain matches "${q.trim()}". Try a ski town, a range or a country, or explore the globe.`;
    this.count.textContent = q.trim() === '' ? `${MOUNTAINS.length} mountains` : `${shown.size} of ${MOUNTAINS.length}`;
    this.refresh(this.lookup, this.mode);
  }

  /** Focus for the menu opening: the first card, or the search box when it holds text. */
  focusFirst(): void {
    (this.firstVisible() ?? this.input).focus({ preventScroll: true });
  }

  /** The mountain whose card holds a digit key, or undefined. */
  forKey(n: number): Mountain | undefined {
    return shortcutMountains()[n - 1];
  }
}

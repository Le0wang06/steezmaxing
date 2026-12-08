// First-run hints: one chip per control, labelled for the device in use. Each
// chip fades once the player has used that control, and stays gone on later
// visits. A one-line race tip shows until the first gate is ridden.

import type { Control, Device } from '../camera/devices.ts';
import type { StorageLike } from '../gameplay/records.ts';

export const ONBOARDING_KEY = 'steez:onboarding:v1';
const CONTROLS: readonly Control[] = ['steer', 'tuck', 'brake', 'jump'];

const LABELS: Record<Device, Record<Control, readonly [key: string, action: string]>> = {
  keyboard: {
    steer: ['A  D', 'carve'],
    tuck: ['W', 'tuck for speed'],
    brake: ['S', 'brake'],
    jump: ['hold Space', 'ollie'],
  },
  gamepad: {
    steer: ['Left stick', 'carve'],
    tuck: ['Stick up', 'tuck for speed'],
    brake: ['Stick down', 'brake'],
    jump: ['hold A', 'ollie'],
  },
  touch: {
    steer: ['Slide the pad', 'carve'],
    tuck: ['Tuck', 'for speed'],
    brake: ['Brake', 'slow down'],
    jump: ['hold Ollie', 'release to pop'],
  },
};

interface Saved {
  learned: Control[];
  raceTip: boolean;
}

function readSaved(storage: StorageLike | null): Saved {
  const empty: Saved = { learned: [], raceTip: false };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(ONBOARDING_KEY);
    if (!raw) return empty;
    const v = JSON.parse(raw) as Partial<Saved>;
    const learned = Array.isArray(v.learned) ? v.learned.filter((c): c is Control => CONTROLS.includes(c as Control)) : [];
    return { learned, raceTip: v.raceTip === true };
  } catch {
    return empty;
  }
}

export class Onboarding {
  private readonly storage: StorageLike | null;
  private readonly root: HTMLElement;
  private readonly learned: Set<Control>;
  private raceTipDone: boolean;
  private device: Device = 'keyboard';
  private readonly chips = new Map<Control, HTMLElement>();

  constructor(storage: StorageLike | null, root: HTMLElement) {
    this.storage = storage;
    this.root = root;
    const saved = readSaved(storage);
    this.learned = new Set(saved.learned);
    this.raceTipDone = saved.raceTip;
  }

  /** True while some control hint is still to be learned. */
  get active(): boolean {
    return this.learned.size < CONTROLS.length;
  }

  get raceTipPending(): boolean {
    return !this.raceTipDone;
  }

  /** Builds the chips for the controls not yet learned. */
  show(device: Device): void {
    this.device = device;
    this.root.replaceChildren();
    this.chips.clear();
    for (const c of CONTROLS) {
      if (this.learned.has(c)) continue;
      const chip = document.createElement('div');
      chip.className = 'hint';
      chip.dataset['control'] = c;
      this.root.append(chip);
      this.chips.set(c, chip);
    }
    this.label();
    this.root.hidden = this.chips.size === 0;
  }

  setDevice(device: Device): void {
    if (device === this.device) return;
    this.device = device;
    this.label();
  }

  /** Fades the chips for controls the player has now used. */
  update(used: ReadonlySet<Control>): void {
    let changed = false;
    for (const c of used) {
      if (this.learned.has(c)) continue;
      this.learned.add(c);
      changed = true;
      const chip = this.chips.get(c);
      if (chip) {
        chip.classList.add('learned');
        // Remove after the fade; the CSS transition is 0.6 s.
        window.setTimeout(() => chip.remove(), 700);
        this.chips.delete(c);
      }
    }
    if (changed) this.save();
  }

  completeRaceTip(): void {
    if (this.raceTipDone) return;
    this.raceTipDone = true;
    this.save();
  }

  hide(): void {
    this.root.replaceChildren();
    this.chips.clear();
  }

  private label(): void {
    for (const [c, chip] of this.chips) {
      const [key, action] = LABELS[this.device][c];
      const k = document.createElement('kbd');
      k.textContent = key;
      chip.replaceChildren(k, document.createTextNode(` ${action}`));
    }
  }

  private save(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(ONBOARDING_KEY, JSON.stringify({ learned: [...this.learned], raceTip: this.raceTipDone } satisfies Saved));
    } catch {
      // Blocked storage: hints come back next visit, nothing worse.
    }
  }
}

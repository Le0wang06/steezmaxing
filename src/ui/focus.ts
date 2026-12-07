// Focus helpers for the overlays: keep Tab inside the open dialog, and move
// focus by direction for gamepad navigation (nearest control that way).

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
}

/** Keeps Tab and Shift+Tab cycling inside `root`. Call from a keydown handler. */
export function trapTab(root: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== 'Tab') return;
  const list = focusables(root);
  const first = list[0];
  const last = list[list.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !root.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

/** Moves focus to the nearest control in a direction (gamepad d-pad / stick). */
export function moveFocus(root: HTMLElement, dir: 'up' | 'down' | 'left' | 'right'): void {
  const list = focusables(root);
  if (list.length === 0) return;
  const current = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
  if (!current) {
    list[0]?.focus();
    return;
  }
  // Range inputs take left and right as value changes.
  if (current instanceof HTMLInputElement && current.type === 'range' && (dir === 'left' || dir === 'right')) {
    if (dir === 'left') current.stepDown();
    else current.stepUp();
    current.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const a = current.getBoundingClientRect();
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const n of list) {
    if (n === current) continue;
    const b = n.getBoundingClientRect();
    const dx = b.left + b.width / 2 - ax;
    const dy = b.top + b.height / 2 - ay;
    const along = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
    const across = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
    if (along <= 2) continue;
    const score = along + across * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = n;
    }
  }
  best?.focus();
  best?.scrollIntoView({ block: 'nearest' });
}

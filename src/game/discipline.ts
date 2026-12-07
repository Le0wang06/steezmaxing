// Snowboard or ski. The menu (game side) fires a `steez:discipline` window
// event with the choice as its detail and saves it; a `?discipline=ski` URL
// parameter picks it on load. Everything discipline-specific (character, pose
// library, physics constants, effects, track stamps) keys off this type.

export type Discipline = 'snowboard' | 'ski';

export const DISCIPLINES: readonly Discipline[] = ['snowboard', 'ski'];

export const DISCIPLINE_EVENT = 'steez:discipline';

export function parseDiscipline(value: unknown): Discipline | null {
  return value === 'snowboard' || value === 'ski' ? value : null;
}

/** The discipline asked for by the URL (`?discipline=ski`), else snowboard. */
export function initialDiscipline(search: string = typeof location === 'undefined' ? '' : location.search): Discipline {
  return parseDiscipline(new URLSearchParams(search).get('discipline')) ?? 'snowboard';
}

/** Calls back whenever the menu picks a discipline; returns the unsubscribe function. */
export function onDisciplineChange(callback: (d: Discipline) => void, target: EventTarget = window): () => void {
  const listener = (e: Event): void => {
    const d = parseDiscipline((e as CustomEvent<unknown>).detail);
    if (d) callback(d);
  };
  target.addEventListener(DISCIPLINE_EVENT, listener);
  return () => target.removeEventListener(DISCIPLINE_EVENT, listener);
}

/**
 * Disciplines the game can draw and simulate today. Ski is planned (docs/MOVEMENT.md,
 * "Ski plan"); until it lands, a ski request rides a snowboard so nothing breaks.
 */
export const BUILT: Readonly<Record<Discipline, boolean>> = { snowboard: true, ski: false };

/** The discipline actually used for a request: itself when built, else snowboard. */
export function playable(d: Discipline): Discipline {
  return BUILT[d] ? d : 'snowboard';
}

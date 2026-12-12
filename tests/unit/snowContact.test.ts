import { expect, test } from 'vitest';
import { ungroomedSurface } from '../../src/terrain/surface.ts';
import { onCorduroy, setGroomedCourse } from '../../src/environment/groomed.ts';

test('a clearing updates contact without retaining the previous run', () => {
  setGroomedCourse([{ x: 0, z: -150 }, { x: 0, z: 150 }]);
  try {
    expect(onCorduroy(0, 0)).toBe(true);
    expect(onCorduroy(-16, 10)).toBe(true);
    expect(onCorduroy(19, 10)).toBe(false);
    expect(onCorduroy(1000, 10)).toBe(false);
  } finally {
    setGroomedCourse(null);
  }
  expect(onCorduroy(0, 0)).toBe(false);
});

test('wind deposits and scours snow but never hides cliffs', () => {
  const face = new Set<string>();
  for (let x = -250; x <= 250; x += 2) {
    face.add(ungroomedSurface(x, 0, 0.85));
    expect(ungroomedSurface(x, 0, 0.98)).not.toBe('ice');
    expect(ungroomedSurface(x, 0, 0.6)).toBe('rock');
  }
  expect(face).toEqual(new Set(['powder', 'packed', 'ice']));
});

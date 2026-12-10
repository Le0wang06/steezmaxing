// Prints the per-frame joint rotation table for the scripted motions (MOTION_REPORT=1 npx vitest run motionReport).
// Skipped otherwise: the asserting checks are in smoothMotion.test.ts.

import { it } from 'vitest';
import { MOTION_NAMES } from '../../src/character/motionScripts.ts';
import { measureMotion, row } from './motionHarness.ts';

it.skipIf(!process.env['MOTION_REPORT'])('prints the per-frame joint rotation table', async () => {
  const lines = [
    '| motion | max turn at transitions (deg/frame) | max jump at transitions | max turn overall | max jump overall | sole error | head: max move per frame, max pop | marks |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const name of MOTION_NAMES) lines.push(row(await measureMotion(name)));
  for (const name of MOTION_NAMES) lines.push(row(await measureMotion(name, 60, 'ski')).replace(`| ${name} |`, `| ski ${name} |`));
  console.log(lines.join('\n'));
}, 120_000);

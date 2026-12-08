// The fitting reference the modelled outfit and gear are built round, from the
// base body, without WebGL: each discipline's boot shell and where its soles
// sit, and the body triangles left uncovered (the face). Build tools
// (tools/character/export-gear-reference.ts) and tests use it; the game reads
// the same soles from public/models/gear.glb.

import { Vector3 } from 'three';
import type { Discipline } from '../core/discipline.ts';
import type { BodyData } from './bodyData.ts';
import { buildGarment, exposedBodyIndex, weld, type GarmentGeometry } from './outfit.ts';
import { BOOTS, SKI_BOOTS, skinVisible } from './wardrobe.ts';
import type { BindingSpec } from './animator.ts';

export interface RiderBuild {
  readonly discipline: Discipline;
  /** The discipline's boot shell (never drawn: the boots are modelled gear). */
  readonly boots: GarmentGeometry;
  /** Body triangles left visible: the face. */
  readonly skinIndex: Uint32Array;
  /** Boot soles: lead is the left foot (towards the nose in a regular board stance), rear the right. */
  readonly soles: { readonly lead: BindingSpec; readonly rear: BindingSpec };
}

/** Sole centre of one boot: middle of its footprint, at the bottom of the sole. */
function soleOf(boots: GarmentGeometry, side: 1 | -1): Vector3 {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  for (let i = 0; i < boots.positions.length; i += 3) {
    const x = boots.positions[i] ?? 0;
    if (x * side <= 0) continue;
    const y = boots.positions[i + 1] ?? 0;
    const z = boots.positions[i + 2] ?? 0;
    minY = Math.min(minY, y);
    if (y > 0.02) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) throw new Error('Boot has no sole');
  return new Vector3((minX + maxX) / 2, minY, (minZ + maxZ) / 2);
}

/** The fitting reference for a discipline over the (already slimmed, see physique.ts) body. */
export function buildRider(body: BodyData, discipline: Discipline = 'snowboard'): RiderBuild {
  const boots = buildGarment(body, weld(body), discipline === 'ski' ? SKI_BOOTS : BOOTS);
  return {
    discipline,
    boots,
    skinIndex: exposedBodyIndex(body, skinVisible),
    // The character's left foot (+x in the T-pose) is the lead foot in a regular stance.
    soles: { lead: { soleBind: soleOf(boots, 1) }, rear: { soleBind: soleOf(boots, -1) } },
  };
}

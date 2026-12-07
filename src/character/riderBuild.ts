// Builds everything the rider needs from the base body, without WebGL: the
// garments, the body triangles left visible, and where each boot sole sits.

import { Vector3 } from 'three';
import type { Discipline } from '../game/discipline.ts';
import type { BodyData } from './bodyData.ts';
import { buildGarment, exposedBodyIndex, weld, type GarmentGeometry } from './outfit.ts';
import { OUTFIT, SKI_OUTFIT, skinVisible } from './wardrobe.ts';
import type { BindingSpec } from './animator.ts';

export interface RiderBuild {
  readonly discipline: Discipline;
  readonly garments: readonly GarmentGeometry[];
  readonly skinIndex: Uint32Array;
  /** Boot soles: lead is the left foot (towards the nose in a regular board stance), rear the right. */
  readonly soles: { readonly lead: BindingSpec; readonly rear: BindingSpec };
}

/** Name of the boot garment each discipline wears. */
export const BOOT_GARMENT: Readonly<Record<Discipline, string>> = { snowboard: 'boots', ski: 'skiBoots' };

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

/**
 * Dresses the (already slimmed, see physique.ts) body for a discipline: the
 * same clothes either way, snowboard boots or ski boots under them.
 */
export function buildRider(body: BodyData, discipline: Discipline = 'snowboard'): RiderBuild {
  const welded = weld(body);
  const garments = (discipline === 'ski' ? SKI_OUTFIT : OUTFIT).map((spec) => buildGarment(body, welded, spec));
  const boots = garments.find((g) => g.name === BOOT_GARMENT[discipline]);
  if (!boots) throw new Error(`Outfit has no ${BOOT_GARMENT[discipline]}`);
  return {
    discipline,
    garments,
    skinIndex: exposedBodyIndex(body, skinVisible),
    // The character's left foot (+x in the T-pose) is the lead foot in a regular stance.
    soles: { lead: { soleBind: soleOf(boots, 1) }, rear: { soleBind: soleOf(boots, -1) } },
  };
}

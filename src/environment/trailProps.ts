// What the trails and the park put up, so the run ahead reads at speed:
//   - trail markers: a pole with a disc in the run's colour (the resort's convention: green, blue, black in
//     North America; blue, red, black elsewhere; orange for freeride lines) every MARKER_STEP_M, alternating
//     edges, just outside the groomed width;
//   - kicker banners: either side of every table's lip a tall pole with a feather flag and, at its foot, a
//     long low banner, in the size's colour and facing up the run, so a jump is seen from 150 m and more;
//   - the boxes' decks: a steel box on each box feature's flat top (the snow under it is the ride surface);
//   - landmarks: a tall mast with a wide flag at the top and the foot of every run, seen from kilometres off.
// Every kind is one instanced mesh (resortProps.ts materials: lit like the other props, baked sun per instance).

import { BoxGeometry, Color, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, type BufferGeometry, type Material } from 'three';
import { POLE_PAINT, instanced, propMaterial } from './resortProps.ts';
import { poleColour, type Placed } from './resortPlacement.ts';
import { BOX, tableProfile, type SnowFeature } from './snowFeatures.ts';
import type { JumpSize } from './jumpDesign.ts';
import type { Trail, TrailClass } from './trails.ts';

export const MARKER_STEP_M = 36;
/** Markers stand this far outside a run's half width (m). */
const MARKER_OUT_M = 2.5;
const BANNER_PAINT: Readonly<Record<JumpSize, number>> = { small: 0x2f9e44, medium: 0x1c5fd1, large: 0xf06a10 };
/**
 * The take-off banners, in metres from the lip's height beside the table: the pole runs from POLE_FOOT_M
 * (under the snow on any table) to POLE_TOP_M, the feather flag hangs off its outer side below the top, and the
 * low banner stands on the snow at the pole's foot, out from the table. Both face up the run.
 */
const BANNER = {
  outM: 1.4,
  poleFootM: -6,
  poleTopM: 7,
  flagW: 1.6,
  flagH: 4.6,
  flagTopM: 6.8,
  lowW: 3.6,
  lowH: 1.1,
} as const;

/**
 * The yaw `instanced` (which turns by -yaw about up) needs to point a prop's local +z along (dirX, dirZ) on
 * the ground, so its local +x lies across that direction.
 */
export function yawAlong(dirX: number, dirZ: number): number {
  return -Math.atan2(dirX, dirZ);
}
const CLASS_DIFFICULTY: Readonly<Record<TrailClass, 'easy' | 'intermediate' | 'advanced' | 'freeride'>> = {
  green: 'easy',
  blue: 'intermediate',
  black: 'advanced',
  expert: 'freeride',
};

export interface TrailPropGround {
  heightAt(x: number, z: number): number;
  contains(x: number, z: number, margin: number): boolean;
}

interface Coloured extends Placed {
  readonly paint: number;
}

export interface TrailPropStats {
  readonly markers: number;
  readonly banners: number;
  readonly boxes: number;
  readonly landmarks: number;
}

/** Marker spots along a trail: every MARKER_STEP_M, alternating sides, on the ground. */
export function markerSpots(t: Trail, ground: TrailPropGround, country: string): Coloured[] {
  const out: Coloured[] = [];
  const paint = POLE_PAINT[t.cls === 'expert' ? 'orange' : poleColour(CLASS_DIFFICULTY[t.cls], country)];
  const every = Math.max(1, Math.round(MARKER_STEP_M / 4));
  const off = t.shape.halfWidth + MARKER_OUT_M;
  for (let i = every; i + 1 < t.points.length; i += every) {
    const a = t.points[i];
    const b = t.points[i + 1];
    if (!a || !b) continue;
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const side = (i / every) % 2 === 0 ? 1 : -1;
    const x = a.x + (-(b.z - a.z) / l) * off * side;
    const z = a.z + ((b.x - a.x) / l) * off * side;
    if (!ground.contains(x, z, 2)) continue;
    out.push({ x, y: ground.heightAt(x, z), z, yaw: 0, paint });
  }
  return out;
}

export class TrailProps {
  readonly group = new Group();
  readonly stats: TrailPropStats;
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials: Material[] = [];
  private readonly sunLists: Array<{ mesh: InstancedMesh; list: readonly Placed[] }> = [];

  constructor(
    trails: readonly Trail[],
    tables: ReadonlyArray<{ feature: SnowFeature; size: JumpSize }>,
    boxes: readonly SnowFeature[],
    ground: TrailPropGround & { deltaAt(x: number, z: number): number },
    country: string,
  ) {
    this.group.name = 'trail-props';
    const add = (mesh: InstancedMesh, list: readonly Coloured[], shadows: boolean): void => {
      const colours = new Float32Array(list.length * 3);
      const c = new Color();
      list.forEach((p, k) => {
        c.setHex(p.paint);
        colours.set([c.r, c.g, c.b], k * 3);
      });
      mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      this.group.add(mesh);
      this.sunLists.push({ mesh, list });
    };
    const mat = (key: string, fadeEndM: number): Material => {
      const m = propMaterial(0xffffff, { snow: false, fadeEndM, key }, { instanceColours: true });
      this.materials.push(m);
      return m;
    };
    const geo = (g: BufferGeometry): BufferGeometry => {
      this.geometries.push(g);
      return g;
    };

    // Markers: a white-banded pole and a disc on top.
    const markers = trails.flatMap((t) => markerSpots(t, ground, country));
    if (markers.length > 0) {
      add(instanced('trail-marker-poles', geo(new CylinderGeometry(0.05, 0.05, 2.2, 6, 1).translate(0, 1.1, 0)), mat('marker', 900), markers.map((m) => ({ ...m, paint: 0xf2f2f2 })), () => [1, 1, 1]), markers, false);
      add(instanced('trail-marker-discs', geo(new CylinderGeometry(0.32, 0.32, 0.05, 16, 1).rotateX(Math.PI / 2).translate(0, 2.05, 0)), mat('marker', 1400), markers, () => [1, 1, 1]), markers, false);
    }

    // Banners: beside each side of every table's lip, a pole with a feather flag and a low banner, facing up the
    // run. Each side's is turned so its local +x points away from the table (flags fly outwards).
    const banners: Coloured[] = [];
    const lows: Coloured[] = [];
    for (const { feature: f, size } of tables) {
      const d = f.table;
      if (!d) continue;
      const lipU = d.rampM - f.len / 2;
      const along = yawAlong(f.dirX, f.dirZ);
      for (const side of [-1, 1]) {
        // (-dirZ, dirX) is the table's right; local +x is its left at `along`, its right half a turn round.
        const x = f.x + f.dirX * lipU + -f.dirZ * (f.halfWidth + BANNER.outM) * side;
        const z = f.z + f.dirZ * lipU + f.dirX * (f.halfWidth + BANNER.outM) * side;
        const ground0 = ground.heightAt(x, z);
        const yaw = side > 0 ? along + Math.PI : along;
        banners.push({ x, y: ground0 + tableProfile(d, d.rampM), z, yaw, paint: BANNER_PAINT[size] });
        lows.push({ x, y: ground0, z, yaw, paint: BANNER_PAINT[size] });
      }
    }
    if (banners.length > 0) {
      const poleLen = BANNER.poleTopM - BANNER.poleFootM;
      add(instanced('kicker-banner-poles', geo(new CylinderGeometry(0.07, 0.07, poleLen, 6, 1).translate(0, BANNER.poleFootM + poleLen / 2, 0)), mat('banner', 1600), banners.map((b) => ({ ...b, paint: 0x2a2a2e })), () => [1, 1, 1]), banners, true);
      add(instanced('kicker-banners', geo(new BoxGeometry(BANNER.flagW, BANNER.flagH, 0.06).translate(0.08 + BANNER.flagW / 2, BANNER.flagTopM - BANNER.flagH / 2, 0)), mat('banner', 1600), banners, () => [1, 1, 1]), banners, true);
      add(instanced('kicker-banners-low', geo(new BoxGeometry(BANNER.lowW, BANNER.lowH, 0.06).translate(0.3 + BANNER.lowW / 2, 0.15 + BANNER.lowH / 2, 0)), mat('banner', 1200), lows, () => [1, 1, 1]), lows, true);
    }

    // Boxes: the steel deck over each box feature's flat top.
    const decks: Coloured[] = [];
    const deckLen = (f: SnowFeature): number => f.len - BOX.rampM - BOX.endM;
    for (const f of boxes) {
      const mid = BOX.rampM + deckLen(f) / 2 - f.len / 2;
      const x = f.x + f.dirX * mid;
      const z = f.z + f.dirZ * mid;
      // Its top a few centimetres under the snow deck the rider rides, its sides showing.
      decks.push({ x, y: ground.heightAt(x, z) + ground.deltaAt(x, z) - 0.04, z, yaw: Math.atan2(f.dirX, f.dirZ), paint: 0xd8dde3 });
    }
    if (decks.length > 0) {
      const f0 = boxes[0];
      const len = f0 ? deckLen(f0) : 6;
      add(instanced('park-boxes', geo(new BoxGeometry(BOX.halfWidth * 2 + 0.06, BOX.heightM, len).translate(0, -BOX.heightM / 2, 0)), mat('box', 900), decks, () => [1, 1, 1]), decks, true);
    }

    // Landmarks: a mast and a wide flag at the top and the foot of every groomed run.
    const masts: Coloured[] = [];
    for (const t of trails) {
      if (!t.groomed) continue;
      const paint = POLE_PAINT[poleColour(CLASS_DIFFICULTY[t.cls], country)];
      for (const i of [Math.min(t.points.length - 1, 20), t.points.length - 1]) {
        const p = t.points[i];
        if (!p) continue;
        const x = p.x + t.shape.halfWidth + 6;
        if (!ground.contains(x, p.z, 2)) continue;
        masts.push({ x, y: ground.heightAt(x, p.z), z: p.z, yaw: 0, paint });
      }
    }
    if (masts.length > 0) {
      add(instanced('landmark-masts', geo(new CylinderGeometry(0.18, 0.28, 18, 8, 1).translate(0, 9, 0)), mat('mast', 0), masts.map((m) => ({ ...m, paint: 0xe8e8e8 })), () => [1, 1, 1]), masts, true);
      add(instanced('landmark-flags', geo(new BoxGeometry(4.5, 2.6, 0.08).translate(2.4, 16.4, 0)), mat('mast', 0), masts, () => [1, 1, 1]), masts, true);
    }
    this.stats = { markers: markers.length, banners: banners.length, boxes: decks.length, landmarks: masts.length };
  }

  /** Reads every prop's baked sun visibility at its foot. */
  refreshSun(sunAt: (x: number, z: number) => number): void {
    for (const { mesh, list } of this.sunLists) {
      const attr = mesh.geometry.getAttribute('stzSun');
      if (!(attr instanceof InstancedBufferAttribute)) continue;
      const a = attr.array as Float32Array;
      for (let k = 0; k < list.length; k++) {
        const p = list[k];
        if (p) a[k] = sunAt(p.x, p.z);
      }
      attr.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const { mesh } of this.sunLists) mesh.geometry.dispose();
    this.group.clear();
  }
}

// What the trails and the park put up, so the run ahead reads at speed:
//   - trail markers: a pole with a disc in the run's colour (the resort's convention: green, blue, black in
//     North America; blue, red, black elsewhere; orange for freeride lines) every MARKER_STEP_M, alternating
//     edges, just outside the groomed width;
//   - kicker banners: either side of every table's lip a tall pole with a feather flag and, at its foot, a
//     long low banner, in the size's colour and facing up the run, so a jump is seen from 150 m and more;
//   - the boxes' decks: a steel box on each box feature's flat top (the snow under it is the ride surface);
//   - landmarks: a tall mast with a wide flag at the top and the foot of every run, seen from kilometres off;
//   - trailhead signs: where a named run begins, a board on two posts beside it with the run's difficulty symbol
//     and its name (the mapped name, for a mountain riding its OpenStreetMap runs), facing riders coming down.
// Every kind is one instanced mesh (resortProps.ts materials: lit like the other props, baked sun per instance).

import { descentMarkers, pennantGeometry } from './descent.ts';
import type { CoursePoint } from '../gameplay/course.ts';
import { DoubleSide, BoxGeometry, CanvasTexture, Color, CylinderGeometry, Group, InstancedBufferAttribute, InstancedMesh, SRGBColorSpace, type BufferGeometry, type Material, type MeshStandardMaterial, type Texture } from 'three';
import { POLE_PAINT, instanced, propMaterial } from './resortProps.ts';
import { poleColour, type Placed } from './resortPlacement.ts';
import { BOX, tableProfile, type SnowFeature } from './snowFeatures.ts';
import type { JumpSize } from './jumpDesign.ts';
import { TRAIL_POINT_M, type Trail, type TrailClass } from './trails.ts';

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

/**
 * Trailhead signs: the board (m; its height keeps the atlas row's aspect, so the symbol stays square), its bottom
 * edge over the snow, the posts, how far past the run's edge, and the most signs. The atlas is one 512 px wide row
 * per sign: 32 rows is 512 x 3072, about 8 MB with mipmaps.
 */
const SIGN_W_M = 3.6;
const SIGN = { w: SIGN_W_M, h: (SIGN_W_M * 96) / 512, d: 0.08, bottomM: 1.5, postInsetM: 0.3, outM: 3.5, intoRunM: 14, max: 32, rowPx: 96, widthPx: 512 } as const;

/** Where a named run's sign stands: beside its start, facing up the run. */
export interface RunSign extends Placed {
  readonly name: string;
  readonly cls: TrailClass;
  /** Its difficulty colour (the resort's convention, as the markers). */
  readonly paint: number;
}

export interface TrailPropGround {
  heightAt(x: number, z: number): number;
  contains(x: number, z: number, margin: number): boolean;
}

interface Coloured extends Placed {
  readonly paint: number;
}

export interface TrailPropStats {
  readonly markers: number;
  /** Trailhead signs (named runs; one per name). */
  readonly signs: number;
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

/**
 * One sign per named run, where the run itself begins (past any lead-in from the rider's start), on its left
 * just outside the groomed width, turned to face riders coming down. A run cut into several stretches is
 * signed once, at its first.
 */
export function runSigns(trails: readonly Trail[], ground: TrailPropGround, country: string): RunSign[] {
  const out: RunSign[] = [];
  const seen = new Set<string>();
  for (const t of trails) {
    if (!t.name || seen.has(t.name) || out.length >= SIGN.max) continue;
    const i = Math.min(t.points.length - 2, Math.round((t.leadInM + SIGN.intoRunM) / TRAIL_POINT_M));
    const a = t.points[i];
    const b = t.points[i + 1];
    if (i < 0 || !a || !b) continue;
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const dx = (b.x - a.x) / l;
    const dz = (b.z - a.z) / l;
    // Left of travel is (dz, -dx).
    const off = t.shape.halfWidth + SIGN.outM;
    const x = a.x + dz * off;
    const z = a.z - dx * off;
    if (!ground.contains(x, z, 2)) continue;
    seen.add(t.name);
    const paint = POLE_PAINT[t.cls === 'expert' ? 'orange' : poleColour(CLASS_DIFFICULTY[t.cls], country)];
    // Its face (local +z) turned up the run, toward riders coming down.
    out.push({ name: t.name, cls: t.cls, paint, x, y: ground.heightAt(x, z), z, yaw: yawAlong(-dx, -dz) });
  }
  return out;
}

/** The difficulty symbol, drawn in a white tile: circle, square, diamond, two diamonds (the North American set; read anywhere). */
function drawSymbol(g: CanvasRenderingContext2D, cls: TrailClass, paint: number, x: number, y: number, size: number): void {
  g.fillStyle = '#f4f6f9';
  g.fillRect(x, y, size, size);
  g.fillStyle = `#${paint.toString(16).padStart(6, '0')}`;
  const cx = x + size / 2;
  const cy = y + size / 2;
  const r = size * 0.34;
  const diamond = (ox: number, rr: number): void => {
    g.beginPath();
    g.moveTo(ox, cy - rr);
    g.lineTo(ox + rr, cy);
    g.lineTo(ox, cy + rr);
    g.lineTo(ox - rr, cy);
    g.closePath();
    g.fill();
  };
  if (cls === 'green') {
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
  } else if (cls === 'blue') g.fillRect(cx - r * 0.85, cy - r * 0.85, r * 1.7, r * 1.7);
  else if (cls === 'black') diamond(cx, r * 1.1);
  else {
    diamond(cx - r * 0.55, r * 0.75);
    diamond(cx + r * 0.55, r * 0.75);
  }
}

/** All signs' faces in one texture, a row each: the symbol, then the name in white on the dark board. */
function signAtlas(signs: readonly RunSign[]): Texture | null {
  if (typeof document === 'undefined' || signs.length === 0) return null;
  const c = document.createElement('canvas');
  c.width = SIGN.widthPx;
  c.height = SIGN.rowPx * signs.length;
  const g = c.getContext('2d');
  if (!g) return null;
  signs.forEach((sign, r) => {
    const y = r * SIGN.rowPx;
    g.fillStyle = '#142030';
    g.fillRect(0, y, c.width, SIGN.rowPx);
    g.fillStyle = `#${sign.paint.toString(16).padStart(6, '0')}`;
    g.fillRect(0, y, c.width, 5);
    g.fillRect(0, y + SIGN.rowPx - 5, c.width, 5);
    const tile = SIGN.rowPx - 26;
    drawSymbol(g, sign.cls, sign.paint, 13, y + 13, tile);
    const left = 13 + tile + 16;
    const room = c.width - left - 14;
    let px = 46;
    const font = (size: number): string => `800 ${size}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    g.font = font(px);
    while (px > 22 && g.measureText(sign.name).width > room) {
      px -= 2;
      g.font = font(px);
    }
    g.fillStyle = '#f4f6f9';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(sign.name, left, y + SIGN.rowPx / 2 + 2, room);
  });
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A sign board whose two big faces show row `row` of `rows` of the atlas (the thin edges show a sliver of it). */
function signBoard(row: number, rows: number): BufferGeometry {
  const geo = new BoxGeometry(SIGN.w, SIGN.h, SIGN.d).translate(0, SIGN.bottomM + SIGN.h / 2, 0);
  const uv = geo.getAttribute('uv');
  for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - (row + 1) / rows + uv.getY(k) / rows);
  uv.needsUpdate = true;
  return geo;
}

export class TrailProps {
  readonly group = new Group();
  readonly stats: TrailPropStats;
  /** The trailhead signs put up (none without a document to paint them on). */
  readonly signs: readonly RunSign[];
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials: Material[] = [];
  private readonly sunLists: Array<{ mesh: InstancedMesh; list: readonly Placed[] }> = [];
  private readonly textures: Texture[] = [];

  constructor(
    trails: readonly Trail[],
    tables: ReadonlyArray<{ feature: SnowFeature; size: JumpSize }>,
    boxes: readonly SnowFeature[],
    ground: TrailPropGround & { deltaAt(x: number, z: number): number },
    country: string,
    line: readonly CoursePoint[] = [],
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

    const pennants = descentMarkers(line, ground);
    if (pennants.length) {
      const fabric = propMaterial(0xffffff, { snow: false, fadeEndM: 720, key: 'pennants' }, { vertexColors: true, instanceColours: true });
      fabric.side = DoubleSide;
      // Backlit nylon transmits daylight. Keep the stripe inks legible on both faces.
      const lightFabric = fabric.onBeforeCompile.bind(fabric);
      fabric.onBeforeCompile = (shader, renderer) => {
        lightFabric(shader, renderer);
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += 0.38 * diffuseColor.rgb * uSunScale;',
        );
      };
      this.materials.push(fabric);
      add(instanced('descent-flags', geo(pennantGeometry()), fabric, pennants, (i) => {
        const scale = pennants[i]?.scale ?? 1;
        return [scale, scale, scale];
      }), pennants, true);
    }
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
    // Trailhead signs: the posts like the banners' (instanced), each board its own mesh on the one name atlas.
    const spots = runSigns(trails, ground, country);
    const atlas = signAtlas(spots);
    const signs = atlas ? spots : [];
    this.signs = signs;
    if (atlas) {
      this.textures.push(atlas);
      const posts: Coloured[] = signs.flatMap((sg) => {
        const ax = Math.cos(sg.yaw);
        const az = Math.sin(sg.yaw);
        const half = SIGN.w / 2 - SIGN.postInsetM;
        return [-1, 1].map((side) => {
          // Local +x of a prop turned by `yaw` (instanced turns by -yaw about up) is (cos yaw, sin yaw) on the ground.
          const x = sg.x + ax * half * side;
          const z = sg.z + az * half * side;
          return { x, y: ground.heightAt(x, z), z, yaw: 0, paint: 0x2a2a2e };
        });
      });
      const postLen = SIGN.bottomM + SIGN.h + 0.6;
      add(instanced('run-sign-posts', geo(new CylinderGeometry(0.06, 0.06, postLen, 6, 1).translate(0, postLen / 2 - 0.5, 0)), mat('sign', 900), posts, () => [1, 1, 1]), posts, true);
      const boardMat = propMaterial(0xffffff, { snow: false, fadeEndM: 900, key: 'sign-board' }) as MeshStandardMaterial;
      boardMat.map = atlas;
      this.materials.push(boardMat);
      signs.forEach((sg, r) => {
        const mesh = instanced(`run-sign-${r}`, geo(signBoard(r, signs.length)), boardMat, [sg], () => [1, 1, 1]);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.sunLists.push({ mesh, list: [sg] });
      });
    }
    this.stats = { markers: markers.length, signs: signs.length, banners: banners.length, boxes: decks.length, landmarks: masts.length };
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
    for (const t of this.textures) t.dispose();
    for (const { mesh } of this.sunLists) mesh.geometry.dispose();
    this.group.clear();
  }
}

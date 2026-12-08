// 3D markers for a race course, built like real speed-event gates: each gate
// is a pair of panel flags, one either side of the opening, each a fabric
// panel stretched between an inner and an outer pole. Panels are lit by the
// scene, and the light coming through the fabric from behind is added the way
// thin nylon passes it, so a gate seen against a low sun still reads orange or
// blue. The finish is an inflatable arch with a banner over a dye line on the
// snow. Nothing is see-through
// and nothing stands taller than the gear it copies. Added to the existing
// scene; owns and disposes everything it creates.

import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  CatmullRomCurve3,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SphereGeometry,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
  type Material,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Course, CourseLine } from '../gameplay/course.ts';
import type { GateState } from '../gameplay/run.ts';
import { setGroomedCourse } from './groomed.ts';
import { sceneUniforms } from '../rendering/sceneUniforms.ts';

export interface CourseGround {
  heightAt(x: number, z: number): number;
  /** Baked sun visibility at (x, z), 0 in a mountain's shadow to 1 in sun. Without it markers light as plain materials. */
  sunAt?(x: number, z: number): number;
}

/** A sun visibility, 0 (in a mountain's shadow) to 1 (in sun), as a shader uniform. */
interface SunVisibility {
  value: number;
}

/** Gate hardware, metres (after speed-event gates: 0.75 x 0.5 m panels on two poles; ours are a little larger to read at speed). */
export const GATE_GEAR = {
  poleHeight: 1.95,
  poleRadius: 0.027,
  /** Inner to outer pole, along the gate line. */
  poleGap: 1.05,
  panelWidth: 0.98,
  panelHeight: 0.66,
  /** Top of the panel above the snow. */
  panelTop: 1.82,
} as const;

/** Finish arch: span between the legs, height to the top of the tube, tube radius (m). */
export const FINISH_ARCH = { span: 12.5, height: 6.6, tube: 0.78 } as const;

/**
 * Gate colours alternate down the course. Chosen so that after AgX tone
 * mapping and the grade they still read as a clear orange and a clear blue
 * in sun (the old #ff6b2c / #2c5ee8 came out brick red and navy).
 */
export const GATE_COLORS = [new Color('#ff6a10'), new Color('#1a8cff')] as const;
const PASSED_COLOR = new Color('#e8eef5');
const MISSED_COLOR = new Color('#4a5160');
const ARCH_COLOR = new Color('#ff7d12');
/** The arch's own glow as a fraction of its colour (scene units; sunlit snow is about 1.3). */
const ARCH_GLOW = 0.45;
/**
 * Gates farther than this from the rider are hidden: a panel is under two pixels wide there, and
 * each gate is two draw calls. The low level, at half resolution, stops sooner (setGateDrawDistance).
 */
export const GATE_DRAW_M = 650;
export const GATE_DRAW_LOW_M = 420;
let gateDrawM = GATE_DRAW_M;

/** Sets how far from the rider gates are drawn (World.applyQuality). */
export function setGateDrawDistance(metres: number): void {
  if (!(metres > 0)) throw new Error(`Gate draw distance must be positive, got ${metres}`);
  gateDrawM = metres;
}

interface GateMeshes {
  readonly group: Group;
  /** Sun visibility at the gate, refreshed each frame (tiles bake in as the rider streams towards them). */
  readonly sun: SunVisibility;
  readonly x: number;
  readonly z: number;
  readonly panel: MeshStandardMaterial;
  readonly pole: MeshStandardMaterial;
  readonly base: Color;
}

/** Whether a gate this far (dx, dz metres) from the rider is drawn. */
export function gateDrawn(dx: number, dz: number): boolean {
  return dx * dx + dz * dz <= gateDrawM * gateDrawM;
}

/** Shared by every panel: the time for the flutter in the wind. */
const flutter = { value: 0 };

/**
 * Lit by the baked sun where it stands (as the snow around it is), instead of
 * the dimming applied at the rider; with `translucent`, light from behind
 * comes through the fabric (thin nylon passes about half of it, tinted by
 * the dye), and the panel flutters a little in the wind.
 */
function markerMaterial(color: Color, sun: SunVisibility, opts: { roughness: number; translucent: boolean }): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color, roughness: opts.roughness, metalness: 0 });
  if (opts.translucent) mat.side = DoubleSide;
  const translucent = opts.translucent;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uSunScale'] = sceneUniforms.uSunScale;
    shader.uniforms['uStzSunVis'] = sun;
    shader.uniforms['uFlutter'] = flutter;
    if (translucent) {
      // Panels carry their position across (u) and down (v) the cloth in the uv; the pole edge stays put.
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uFlutter;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
{
  float u = uv.x;
  float v = 1.0 - uv.y;
  float w = sin(6.2831 * (u * 0.9 - uFlutter * 1.3) + position.x * 0.7) * 0.018 + sin(6.2831 * (u * 2.1 + v * 0.6 - uFlutter * 2.3)) * 0.006;
  transformed += objectNormal * w * sin(3.14159 * u) * (0.35 + 0.65 * v);
}`,
        );
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSunScale;\nuniform float uStzSunVis;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
${
  translucent
    ? `#if NUM_DIR_LIGHTS > 0
{
  // Sunlight through the fabric from the far side (the normal faces the viewer on both sides).
  float through = max(0.0, -dot(normal, directionalLights[0].direction));
  reflectedLight.directDiffuse += directionalLights[0].color * through * 0.55 * BRDF_Lambert(diffuseColor.rgb * diffuseColor.rgb * 1.6 + diffuseColor.rgb * 0.2);
}
#endif`
    : ''
}
reflectedLight.directDiffuse *= uStzSunVis * uSunScale;
reflectedLight.directSpecular *= uStzSunVis * uSunScale;`,
      );
  };
  mat.customProgramCacheKey = () => `steez-marker-v2-${translucent ? 'cloth' : 'solid'}`;
  return mat;
}

/**
 * A fabric panel between two poles: `u` runs from the inner pole (0) to the
 * outer one (1), `v` from the top (0) down. It hangs in a shallow belly and
 * follows the ground across the slope. `ax, az` and `bx, bz` are the poles.
 */
function panelGeometry(ground: CourseGround, ax: number, az: number, bx: number, bz: number, faceX: number, faceZ: number): BufferGeometry {
  const nu = 10;
  const nv = 6;
  const { panelWidth: w, panelHeight: h, panelTop: top, poleGap, poleRadius } = GATE_GEAR;
  const ga = ground.heightAt(ax, az);
  const gb = ground.heightAt(bx, bz);
  const inset = (poleGap - w) / 2 + poleRadius * 0.2;
  const pos = new Float32Array((nu + 1) * (nv + 1) * 3);
  const uv = new Float32Array((nu + 1) * (nv + 1) * 2);
  const idx: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const u = i / nu;
      const v = j / nv;
      const t = (inset + u * w) / poleGap;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const g = ga + (gb - ga) * t;
      // A belly towards downhill, deeper at the bottom; the top edge is held taut by the sleeve.
      const belly = 0.035 * Math.sin(Math.PI * u) * (0.3 + 0.7 * v);
      const k = (j * (nu + 1) + i) * 3;
      pos[k] = x - faceX * belly;
      pos[k + 1] = g + top - v * h - 0.02 * Math.sin(Math.PI * u) * v;
      pos[k + 2] = z - faceZ * belly;
      const q = (j * (nu + 1) + i) * 2;
      uv[q] = u;
      uv[q + 1] = 1 - v;
      if (i < nu && j < nv) {
        const a = j * (nu + 1) + i;
        const b = a + nu + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Normals should face up the course (towards riders); flip them if the winding came out the other way.
  const n = geo.getAttribute('normal');
  if (n.count > 0 && (n.getX(0) * -faceX + n.getZ(0) * -faceZ) < 0) {
    for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
    const ix = geo.getIndex();
    if (ix) for (let i = 0; i < ix.count; i += 3) {
      const t = ix.getX(i + 1);
      ix.setX(i + 1, ix.getX(i + 2));
      ix.setX(i + 2, t);
    }
  }
  return geo;
}

/** One gate pole: shaft, a darker hinge collar near the snow and a rounded cap, standing at the origin. */
function poleGeometry(): BufferGeometry {
  const { poleHeight: h, poleRadius: r } = GATE_GEAR;
  const shaft = new CylinderGeometry(r, r * 1.08, h, 10, 1, false);
  shaft.translate(0, h / 2, 0);
  const collar = new CylinderGeometry(r * 1.6, r * 1.6, 0.12, 10);
  collar.translate(0, 0.28, 0);
  const cap = new SphereGeometry(r * 1.35, 10, 6);
  cap.translate(0, h, 0);
  const parts = [shaft, collar, cap].map((g) => {
    const ng = g.index ? g.toNonIndexed() : g;
    ng.deleteAttribute('uv');
    return ng;
  });
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error('Could not merge the gate pole');
  // Sink the foot into the snow.
  merged.translate(0, -0.18, 0);
  return merged;
}

/** Banner for the finish arch: the word on a dark band, readable from both sides (each side is its own face). */
function finishBannerTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 160;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  g.fillStyle = '#142030';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ff6a10';
  g.fillRect(0, 0, c.width, 12);
  g.fillRect(0, c.height - 12, c.width, 12);
  g.fillStyle = '#f4f6f9';
  g.font = '800 96px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('FINISH', c.width / 2, c.height / 2 + 4);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * A flat strip lying on the snow from a to b (horizontal positions), sampled
 * every ~1 m so it follows the ground. `lift` keeps it just above the surface.
 */
function groundStrip(ground: CourseGround, ax: number, az: number, bx: number, bz: number, width: number, lift: number): BufferGeometry {
  const len = Math.hypot(bx - ax, bz - az);
  const n = Math.max(2, Math.ceil(len / 1.0) + 1);
  const ux = (bx - ax) / len;
  const uz = (bz - az) / len;
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const index: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1);
    // A dye line is sprayed by hand: its width wanders a little.
    const half = (width / 2) * (1 + 0.18 * Math.sin(k * 1.7) * Math.sin(k * 0.43));
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? -1 : 1;
      const sx = x - uz * half * s;
      const sz = z + ux * half * s;
      const o = (k * 2 + side) * 3;
      pos[o] = sx;
      pos[o + 1] = ground.heightAt(sx, sz) + lift;
      pos[o + 2] = sz;
      const u = (k * 2 + side) * 2;
      uv[u] = t;
      uv[u + 1] = side;
    }
    if (k < n - 1) {
      const a = k * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

export class CourseView {
  readonly root = new Group();
  private readonly gates: GateMeshes[] = [];
  private readonly ground: CourseGround;
  private readonly disposables: Array<BufferGeometry | Material | Texture> = [];
  private next: number | null = null;
  private readonly finishSun: SunVisibility = { value: 1 };
  private readonly course: Course;

  constructor(course: Course, ground: CourseGround) {
    this.course = course;
    this.ground = ground;
    this.root.name = 'course';
    const poleGeo = poleGeometry();
    this.disposables.push(poleGeo);

    for (const gate of course.gates) {
      const base = (GATE_COLORS[gate.index % 2] ?? GATE_COLORS[0]).clone();
      const sun: SunVisibility = { value: ground.sunAt?.(gate.x, gate.z) ?? 1 };
      const pole = markerMaterial(base.clone(), sun, { roughness: 0.38, translucent: false });
      const panel = markerMaterial(base.clone(), sun, { roughness: 0.82, translucent: true });
      this.disposables.push(pole, panel);
      const group = new Group();
      group.name = `gate-${gate.index}`;
      // Across the course (right of travel) and the travel direction.
      const px = -gate.dirZ;
      const pz = gate.dirX;
      const poles: BufferGeometry[] = [];
      const panels: BufferGeometry[] = [];
      for (const side of [-1, 1]) {
        const ix = gate.x + px * gate.halfWidth * side;
        const iz = gate.z + pz * gate.halfWidth * side;
        const ox = ix + px * GATE_GEAR.poleGap * side;
        const oz = iz + pz * GATE_GEAR.poleGap * side;
        for (const [x, z] of [
          [ix, iz],
          [ox, oz],
        ] as const) {
          const g = poleGeo.clone();
          g.translate(x, ground.heightAt(x, z), z);
          poles.push(g);
        }
        panels.push(panelGeometry(ground, ix, iz, ox, oz, gate.dirX, gate.dirZ));
      }
      const poleMesh = new Mesh(mergeGeometries(poles) ?? poleGeo, pole);
      const panelMesh = new Mesh(mergeGeometries(panels) ?? new BufferGeometry(), panel);
      for (const g of [...poles, ...panels]) g.dispose();
      poleMesh.castShadow = true;
      panelMesh.castShadow = true;
      poleMesh.receiveShadow = true;
      panelMesh.receiveShadow = true;
      this.disposables.push(poleMesh.geometry, panelMesh.geometry);
      group.add(poleMesh, panelMesh);
      this.root.add(group);
      this.gates.push({ group, sun, x: gate.x, z: gate.z, panel, pole, base });
    }

    this.buildFinish(course.finish);
    this.setNext(course.gates.length > 0 ? 0 : null);
    // The course is groomed: corduroy down the corridor, as far as the finish.
    setGroomedCourse(course.line.filter((p) => p.s <= course.finish.s + 40));
  }

  /** Shows gate `index` as passed or missed (or pending again after a restart). */
  setGateState(index: number, state: GateState): void {
    const g = this.gates[index];
    if (!g) return;
    const color = state === 'passed' ? PASSED_COLOR : state === 'missed' ? MISSED_COLOR : g.base;
    g.panel.color.copy(color);
    g.pole.color.copy(color);
  }

  /** Records the gate the rider should take next (null: the finish is next). */
  setNext(index: number | null): void {
    this.next = index;
  }

  /** Back to a fresh run: every gate pending. */
  reset(): void {
    for (let k = 0; k < this.gates.length; k++) this.setGateState(k, 'pending');
    this.setNext(this.gates.length > 0 ? 0 : null);
  }

  /** Per frame: the sun where each marker stands (tiles bake in as the rider streams on), and the flutter of the panels. */
  update(time: number, reducedMotion: boolean, riderX: number, riderZ: number): void {
    const ground = this.ground;
    for (const g of this.gates) g.group.visible = gateDrawn(g.x - riderX, g.z - riderZ);
    if (ground.sunAt) {
      for (const g of this.gates) if (g.group.visible) g.sun.value = ground.sunAt(g.x, g.z);
      this.finishSun.value = ground.sunAt(this.course.finish.x, this.course.finish.z);
    }
    flutter.value = reducedMotion ? 0 : time;
  }

  /** Kept for the session's finish: there is no beacon left to hide. */
  hideCurtain(): void {
    // Nothing stands over the gates any more; the arch is the finish marker.
  }

  get nextIndex(): number | null {
    return this.next;
  }

  dispose(): void {
    setGroomedCourse(null);
    this.root.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }

  private buildFinish(f: CourseLine): void {
    const px = -f.dirZ;
    const pz = f.dirX;
    const ground = this.ground;
    if (ground.sunAt) this.finishSun.value = ground.sunAt(f.x, f.z);
    const group = new Group();
    group.name = 'finish';

    // The inflatable arch: a tube swept along a half ellipse across the line, legs on the snow either side.
    const { span, height, tube } = FINISH_ARCH;
    const hw = span / 2;
    const gl = ground.heightAt(f.x - px * hw, f.z - pz * hw);
    const gr = ground.heightAt(f.x + px * hw, f.z + pz * hw);
    const pts: Vector3[] = [];
    for (let k = 0; k <= 24; k++) {
      const t = Math.PI * (k / 24);
      const across = -Math.cos(t) * hw;
      const g = gl + (gr - gl) * ((across + hw) / span);
      // Legs start a little under the snow so they sit in it on any slope.
      const y = g - 0.4 + (height - tube + 0.4) * Math.pow(Math.sin(t), 0.55);
      pts.push(new Vector3(f.x + px * across, y, f.z + pz * across));
    }
    const archGeo = new TubeGeometry(new CatmullRomCurve3(pts), 72, tube, 14, false);
    const archMat = markerMaterial(ARCH_COLOR.clone(), this.finishSun, { roughness: 0.45, translucent: false });
    // Lit by the blue sky alone (a finish in shade, or seen from far up the course) the orange came
    // out brown; an inflatable is thin nylon with daylight inside it, so it glows a little of its own.
    archMat.emissive.copy(ARCH_COLOR).multiplyScalar(ARCH_GLOW);
    const arch = new Mesh(archGeo, archMat);
    arch.castShadow = true;
    arch.receiveShadow = true;
    group.add(arch);

    // The banner hangs under the top of the arch, one face for each side so the word reads the right way round.
    const tex = finishBannerTexture();
    const bannerMat = markerMaterial(new Color('#ffffff'), this.finishSun, { roughness: 0.85, translucent: false });
    bannerMat.map = tex;
    const bannerGeo = new PlaneGeometry(span * 0.56, span * 0.56 * (160 / 1024));
    const top = Math.max(gl, gr) - 0.4 + height - tube * 2.1;
    for (const face of [1, -1]) {
      const banner = new Mesh(bannerGeo, bannerMat);
      const bh = span * 0.56 * (160 / 1024);
      banner.position.set(f.x - f.dirX * 0.03 * face, top - bh / 2, f.z - f.dirZ * 0.03 * face);
      // Plane faces +z; turn it to face up the course (face 1) or down it (face -1).
      banner.rotation.y = Math.atan2(-f.dirX * face, -f.dirZ * face);
      banner.castShadow = face === 1;
      group.add(banner);
    }

    // The finish line: a dye line sprayed across the snow, out to the ends of the line.
    const reach = f.halfWidth;
    const lineGeo = groundStrip(ground, f.x - px * reach, f.z - pz * reach, f.x + px * reach, f.z + pz * reach, 0.32, 0.03);
    const lineMat = markerMaterial(new Color('#c4221c'), this.finishSun, { roughness: 0.95, translucent: false });
    lineMat.polygonOffset = true;
    lineMat.polygonOffsetFactor = -2;
    lineMat.polygonOffsetUnits = -2;
    group.add(new Mesh(lineGeo, lineMat));

    this.disposables.push(archGeo, archMat, tex, bannerMat, bannerGeo, lineGeo, lineMat);
    this.root.add(group);
  }
}

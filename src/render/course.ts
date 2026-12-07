// 3D markers for a race course: a pair of flags for every gate, a light
// curtain over the next gate so it reads from far up the mountain, a timing
// line on the snow, and the finish arch. Added to the existing scene; owns
// and disposes everything it creates.

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  type Material,
  type Texture,
} from 'three';
import type { Course, CourseLine } from '../game/course.ts';
import { useBakedSun, type SunVisibility } from './bakedSun.ts';
import type { GateState } from '../game/run.ts';

export interface CourseGround {
  heightAt(x: number, z: number): number;
  /** Baked sun visibility at (x, z), 0 in a mountain's shadow to 1 in sun. Without it markers light as plain materials. */
  sunAt?(x: number, z: number): number;
}

const POLE_HEIGHT = 2.5;
const POLE_RADIUS = 0.04;
const PANEL_W = 1.15;
const PANEL_H = 0.85;
const CURTAIN_H = 60;
/** The next-gate curtain fades out between these distances (m) as the rider closes in. */
const CURTAIN_FADE_NEAR = 25;
const CURTAIN_FADE_FAR = 110;
const FINISH_POST_H = 7.5;

/** Two flag colours that alternate down the course, then how a gate looks once ridden. */
const GATE_COLORS = [new Color('#ff6b2c'), new Color('#2c5ee8')];
const PASSED_COLOR = new Color('#e8eef5');
const MISSED_COLOR = new Color('#4a5160');

interface GateMeshes {
  readonly group: Group;
  /** Sun visibility at the gate, refreshed each frame (tiles bake in as the rider streams towards them). */
  readonly sun: SunVisibility;
  readonly x: number;
  readonly z: number;
  readonly panel: MeshStandardMaterial;
  readonly line: MeshBasicMaterial;
  readonly base: Color;
}

/** A vertical alpha gradient, strong at the bottom, used for the next-gate curtain. */
function curtainTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 128;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  const grad = g.createLinearGradient(0, 128, 0, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0.7)');
  grad.addColorStop(0.12, 'rgba(255,255,255,0.28)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.08)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 128);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

function finishBannerTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = 96;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  g.fillStyle = '#0f1724';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#ff6b2c';
  g.fillRect(0, c.height - 10, c.width, 10);
  g.fillStyle = '#f4f6f9';
  g.font = '800 54px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const x of [c.width * 0.2, c.width * 0.5, c.width * 0.8]) g.fillText('FINISH', x, c.height / 2 - 4);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function checkerTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 16;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 2; j++) {
      g.fillStyle = (i + j) % 2 === 0 ? '#0f1724' : '#f4f6f9';
      g.fillRect(i * 8, j * 8, 8, 8);
    }
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * A flat strip lying on the snow from a to b (horizontal positions), sampled
 * every ~1.5 m so it follows the ground. `lift` keeps it just above the surface.
 */
function groundStrip(ground: CourseGround, ax: number, az: number, bx: number, bz: number, width: number, lift: number, repeat: number): BufferGeometry {
  const len = Math.hypot(bx - ax, bz - az);
  const n = Math.max(2, Math.ceil(len / 1.5) + 1);
  const ux = (bx - ax) / len;
  const uz = (bz - az) / len;
  const px = -uz * (width / 2);
  const pz = ux * (width / 2);
  const pos = new Float32Array(n * 2 * 3);
  const uv = new Float32Array(n * 2 * 2);
  const index: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1);
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    for (let side = 0; side < 2; side++) {
      const sx = x + (side === 0 ? -px : px);
      const sz = z + (side === 0 ? -pz : pz);
      const o = (k * 2 + side) * 3;
      pos[o] = sx;
      pos[o + 1] = ground.heightAt(sx, sz) + lift;
      pos[o + 2] = sz;
      const u = (k * 2 + side) * 2;
      uv[u] = t * repeat;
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
  private readonly curtain: Mesh;
  private readonly curtainMat: MeshBasicMaterial;
  private readonly course: Course;
  private readonly ground: CourseGround;
  private readonly disposables: Array<BufferGeometry | Material | Texture> = [];
  private next: number | null = null;
  private readonly finishSun: SunVisibility = { value: 1 };

  constructor(course: Course, ground: CourseGround) {
    this.course = course;
    this.ground = ground;
    this.root.name = 'course';

    const poleGeo = new CylinderGeometry(POLE_RADIUS, POLE_RADIUS * 1.2, POLE_HEIGHT, 8);
    poleGeo.translate(0, POLE_HEIGHT / 2, 0);
    const panelGeo = new PlaneGeometry(PANEL_W, PANEL_H);
    this.disposables.push(poleGeo, panelGeo);

    for (const gate of course.gates) {
      const base = (GATE_COLORS[gate.index % 2] ?? GATE_COLORS[0] ?? new Color('#ff6b2c')).clone();
      const sun: SunVisibility = { value: ground.sunAt?.(gate.x, gate.z) ?? 1 };
      const poleMat = new MeshStandardMaterial({ color: '#f2f4f7', roughness: 0.5, metalness: 0.1 });
      const panel = new MeshStandardMaterial({ color: base, roughness: 0.85, side: DoubleSide });
      if (ground.sunAt) {
        useBakedSun(poleMat, sun);
        useBakedSun(panel, sun);
      }
      const line = new MeshBasicMaterial({ color: base, transparent: true, opacity: 0.55, depthWrite: false });
      this.disposables.push(poleMat, panel, line);
      const group = new Group();
      group.name = `gate-${gate.index}`;
      const px = -gate.dirZ;
      const pz = gate.dirX;
      for (const side of [-1, 1]) {
        const fx = gate.x + px * gate.halfWidth * side;
        const fz = gate.z + pz * gate.halfWidth * side;
        const fy = ground.heightAt(fx, fz);
        const pole = new Mesh(poleGeo, poleMat);
        pole.position.set(fx, fy - 0.15, fz);
        pole.castShadow = true;
        const flag = new Mesh(panelGeo, panel);
        // The panel hangs outside the opening, facing riders coming down the line.
        flag.position.set(fx + px * side * (PANEL_W / 2 + POLE_RADIUS), fy + POLE_HEIGHT - PANEL_H / 2 - 0.12, fz + pz * side * (PANEL_W / 2 + POLE_RADIUS));
        flag.rotation.y = Math.atan2(gate.dirX, gate.dirZ);
        flag.castShadow = true;
        group.add(pole, flag);
      }
      // A coloured timing line on the snow between the flags.
      const lineGeo = groundStrip(ground, gate.x - px * gate.halfWidth, gate.z - pz * gate.halfWidth, gate.x + px * gate.halfWidth, gate.z + pz * gate.halfWidth, 0.35, 0.06, 1);
      this.disposables.push(lineGeo);
      group.add(new Mesh(lineGeo, line));
      this.root.add(group);
      this.gates.push({ group, sun, x: gate.x, z: gate.z, panel, line, base });
    }

    // The curtain marks the next gate: a tall, fading sheet of the gate's colour.
    const curtainTex = curtainTexture();
    this.curtainMat = new MeshBasicMaterial({ map: curtainTex, transparent: true, depthWrite: false, side: DoubleSide, opacity: 0.9 });
    const curtainGeo = new PlaneGeometry(1, CURTAIN_H);
    curtainGeo.translate(0, CURTAIN_H / 2, 0);
    this.disposables.push(curtainTex, this.curtainMat, curtainGeo);
    this.curtain = new Mesh(curtainGeo, this.curtainMat);
    this.curtain.name = 'next-gate';
    this.curtain.renderOrder = 2;
    this.root.add(this.curtain);

    this.buildFinish(course.finish);
    this.setNext(course.gates.length > 0 ? 0 : null);
  }

  /** Shows gate `index` as passed or missed (or pending again after a restart). */
  setGateState(index: number, state: GateState): void {
    const g = this.gates[index];
    if (!g) return;
    const color = state === 'passed' ? PASSED_COLOR : state === 'missed' ? MISSED_COLOR : g.base;
    g.panel.color.copy(color);
    g.line.color.copy(color);
    g.line.opacity = state === 'pending' ? 0.55 : 0.25;
  }

  /** Moves the curtain to the gate the rider should take next (null: the finish is next). */
  setNext(index: number | null): void {
    this.next = index;
    const target: CourseLine = index === null ? this.course.finish : (this.course.gates[index] ?? this.course.finish);
    const color = index === null ? new Color('#ffffff') : (this.gates[index]?.base ?? new Color('#ffffff'));
    this.curtainMat.color.copy(color);
    const y = Math.min(
      this.ground.heightAt(target.x - target.dirZ * target.halfWidth, target.z + target.dirX * target.halfWidth),
      this.ground.heightAt(target.x + target.dirZ * target.halfWidth, target.z - target.dirX * target.halfWidth),
      this.ground.heightAt(target.x, target.z),
    );
    this.curtain.position.set(target.x, y - 0.5, target.z);
    this.curtain.rotation.y = Math.atan2(target.dirX, target.dirZ);
    this.curtain.scale.set(target.halfWidth * 2, 1, 1);
    this.curtain.visible = true;
  }

  /** Back to a fresh run: every gate pending, the curtain on the first. */
  reset(): void {
    for (let k = 0; k < this.gates.length; k++) this.setGateState(k, 'pending');
    this.setNext(this.gates.length > 0 ? 0 : null);
  }

  /**
   * Curtain strength from the rider's distance: a beacon from far up the
   * mountain, fading away as the rider closes in so the flags and the snow
   * stay clear through the gate. A gentle pulse unless reduced motion is on.
   */
  update(time: number, reducedMotion: boolean, riderX: number, riderZ: number): void {
    const ground = this.ground;
    if (ground.sunAt) {
      for (const g of this.gates) g.sun.value = ground.sunAt(g.x, g.z);
      this.finishSun.value = ground.sunAt(this.course.finish.x, this.course.finish.z);
    }
    if (!this.curtain.visible) return;
    const d = Math.hypot(this.curtain.position.x - riderX, this.curtain.position.z - riderZ);
    const t = Math.min(1, Math.max(0, (d - CURTAIN_FADE_NEAR) / (CURTAIN_FADE_FAR - CURTAIN_FADE_NEAR)));
    const reach = t * t * (3 - 2 * t);
    const pulse = reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(time * 3.2);
    this.curtainMat.opacity = 0.62 * reach * pulse;
  }

  hideCurtain(): void {
    this.curtain.visible = false;
  }

  get nextIndex(): number | null {
    return this.next;
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }

  private buildFinish(f: CourseLine): void {
    const px = -f.dirZ;
    const pz = f.dirX;
    const postMat = new MeshStandardMaterial({ color: '#0f1724', roughness: 0.6 });
    const postGeo = new BoxGeometry(0.45, FINISH_POST_H, 0.45);
    postGeo.translate(0, FINISH_POST_H / 2, 0);
    const bannerTex = finishBannerTexture();
    const bannerMat = new MeshStandardMaterial({ map: bannerTex, roughness: 0.8, side: DoubleSide });
    if (this.ground.sunAt) {
      this.finishSun.value = this.ground.sunAt(f.x, f.z);
      useBakedSun(postMat, this.finishSun);
      useBakedSun(bannerMat, this.finishSun);
    }
    const bannerGeo = new PlaneGeometry(f.halfWidth * 2, 2.1);
    const checker = checkerTexture();
    checker.wrapS = RepeatWrapping;
    const lineMat = new MeshBasicMaterial({ map: checker, transparent: true, opacity: 0.9, depthWrite: false });
    this.disposables.push(postMat, postGeo, bannerTex, bannerMat, bannerGeo, checker, lineMat);

    const group = new Group();
    group.name = 'finish';
    let top = -Infinity;
    for (const side of [-1, 1]) {
      const x = f.x + px * f.halfWidth * side;
      const z = f.z + pz * f.halfWidth * side;
      const y = this.ground.heightAt(x, z);
      const post = new Mesh(postGeo, postMat);
      post.position.set(x, y - 0.3, z);
      post.castShadow = true;
      group.add(post);
      top = Math.max(top, y - 0.3 + FINISH_POST_H);
    }
    const banner = new Mesh(bannerGeo, bannerMat);
    banner.position.set(f.x, top - 1.2, f.z);
    banner.rotation.y = Math.atan2(f.dirX, f.dirZ);
    banner.castShadow = true;
    group.add(banner);
    // The finish line itself, a checkered strip across the snow, wider than the arch.
    const reach = f.halfWidth + 14;
    const lineGeo = groundStrip(this.ground, f.x - px * reach, f.z - pz * reach, f.x + px * reach, f.z + pz * reach, 1.2, 0.07, (reach * 2) / 1.2 / 4);
    this.disposables.push(lineGeo);
    group.add(new Mesh(lineGeo, lineMat));
    this.root.add(group);
  }
}

// Mountain markers: small symbols on a 2D overlay for everything in view, and
// a pool of DOM labels placed greedily by priority so they never overlap.
// Also the dropped pin. Visibility uses the horizon of the sphere.

import * as THREE from 'three';
import { countryName, formatMetres, kindLabel, type Mountain } from './data.ts';
import { EARTH_RADIUS_KM, latLonToVec, type Vec3 } from './geo.ts';

interface Projected {
  readonly m: Mountain;
  readonly x: number;
  readonly y: number;
}

export interface MarkerFrame {
  readonly camera: THREE.PerspectiveCamera;
  readonly width: number;
  readonly height: number;
  readonly exag: number;
  readonly altitudeKm: number;
  /** 0..1 overall opacity (fades out during the drop-in). */
  readonly opacity: number;
  readonly compact: boolean;
}

export function describeMountain(m: Mountain): string {
  const bits = [kindLabel(m.kind), countryName(m.country)].filter(Boolean);
  return bits.join(' · ');
}

export function mountainStats(m: Mountain): string {
  const parts: string[] = [];
  if (m.elevation !== null) parts.push(m.kind === 'ski' ? `top ${formatMetres(m.elevation)}` : formatMetres(m.elevation));
  if (m.vertical !== null) parts.push(`${formatMetres(m.vertical)} vertical`);
  return parts.join(' · ');
}

export class Markers {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly labelLayer: HTMLElement;
  private readonly pool: HTMLButtonElement[] = [];
  private list: readonly Mountain[] = [];
  private points: Vec3[] = [];
  private visible: Projected[] = [];
  private readonly v = new THREE.Vector3();
  private readonly onSelect: (m: Mountain) => void;
  private readonly onHover: (m: Mountain | null, x: number, y: number) => void;
  private dpr = 1;
  highlight: Mountain | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    labelLayer: HTMLElement,
    onSelect: (m: Mountain) => void,
    onHover: (m: Mountain | null, x: number, y: number) => void,
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;
    this.labelLayer = labelLayer;
    this.onSelect = onSelect;
    this.onHover = onHover;
  }

  setData(list: readonly Mountain[]): void {
    this.list = list;
    this.points = list.map((m) => latLonToVec(m.lat, m.lon, 1));
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
  }

  private label(i: number): HTMLButtonElement {
    let el = this.pool[i];
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'gl-label';
      el.tabIndex = -1;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const m = (el as HTMLButtonElement & { mountain?: Mountain }).mountain;
        if (m) this.onSelect(m);
      });
      el.addEventListener('pointerenter', (e) => {
        const m = (el as HTMLButtonElement & { mountain?: Mountain }).mountain;
        if (m && e.pointerType === 'mouse') this.onHover(m, e.clientX, e.clientY);
      });
      el.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') this.onHover(null, e.clientX, e.clientY);
      });
      this.labelLayer.append(el);
      this.pool[i] = el;
    }
    return el;
  }

  /** Screen position of a lat/lon (with elevation in metres), or null when over the horizon or off screen. */
  project(lat: number, lon: number, elevationM: number, f: MarkerFrame): { x: number; y: number } | null {
    const r = EARTH_RADIUS_KM + (Math.max(0, elevationM) / 1000) * f.exag;
    const p = latLonToVec(lat, lon, r);
    const c = f.camera.position;
    if ((c.x * p.x + c.y * p.y + c.z * p.z) / r < r) return null;
    this.v.set(p.x, p.y, p.z).project(f.camera);
    if (this.v.z > 1 || Math.abs(this.v.x) > 1.1 || Math.abs(this.v.y) > 1.1) return null;
    return { x: (this.v.x * 0.5 + 0.5) * f.width, y: (-this.v.y * 0.5 + 0.5) * f.height };
  }

  update(f: MarkerFrame): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.style.opacity = String(f.opacity);
    this.labelLayer.style.opacity = String(f.opacity);
    this.visible = [];
    if (f.opacity <= 0.01) {
      for (const el of this.pool) el.hidden = true;
      return;
    }
    const c = f.camera.position;
    const cl = c.length();
    // Horizon: a unit point p is visible when dot(c, p) > R (plus its height).
    for (let i = 0; i < this.list.length; i++) {
      const m = this.list[i]!;
      const u = this.points[i]!;
      const r = EARTH_RADIUS_KM + (Math.max(0, m.elevation ?? 0) / 1000) * f.exag;
      if (cl > r && c.x * u.x + c.y * u.y + c.z * u.z < r) continue;
      this.v.set(u.x * r, u.y * r, u.z * r).project(f.camera);
      if (this.v.z > 1 || this.v.x < -1.02 || this.v.x > 1.02 || this.v.y < -1.02 || this.v.y > 1.02) continue;
      this.visible.push({ m, x: (this.v.x * 0.5 + 0.5) * f.width, y: (-this.v.y * 0.5 + 0.5) * f.height });
    }

    // Dots, thinned on a grid so dense ranges stay readable, and only the most
    // prominent few hundred from orbit so the globe does not look speckled.
    const cell = f.altitudeKm > 3000 ? 16 : 11;
    const maxDots = f.altitudeKm > 6000 ? 70 : f.altitudeKm > 2500 ? 220 : 1500;
    const taken = new Set<number>();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    let drawn = 0;
    for (const p of this.visible) {
      const key = Math.floor(p.x / cell) * 100_000 + Math.floor(p.y / cell);
      if (p.m.kind !== 'preset' && taken.has(key)) continue;
      taken.add(key);
      this.drawSymbol(p);
      if (++drawn >= maxDots) break;
    }

    // Labels: greedy by priority, rejecting overlaps.
    const budget = f.compact ? (f.altitudeKm > 4000 ? 7 : 12) : f.altitudeKm > 4000 ? 12 : f.altitudeKm > 600 ? 20 : 28;
    const boxes: [number, number, number, number][] = [];
    let used = 0;
    const margin = 6;
    for (const p of this.visible) {
      if (used >= budget) break;
      const preset = p.m.kind === 'preset';
      const w = Math.min(220, p.m.name.length * (preset ? 7.6 : 6.6) + 18);
      const h = preset ? 24 : 20;
      const x = p.x + 7;
      const y = p.y - h / 2;
      if (x + w > f.width - 4 || y < 64 || y + h > f.height - 40 || x < 4) continue;
      const box: [number, number, number, number] = [x - margin, y - margin, x + w + margin, y + h + margin];
      if (boxes.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
      boxes.push(box);
      const el = this.label(used++) as HTMLButtonElement & { mountain?: Mountain };
      if (el.mountain !== p.m) {
        el.mountain = p.m;
        el.textContent = p.m.name;
        el.classList.toggle('is-featured', preset);
        el.setAttribute('aria-label', `${p.m.name}, ${describeMountain(p.m)}${mountainStats(p.m) ? `, ${mountainStats(p.m)}` : ''}`);
      }
      el.classList.toggle('is-active', this.highlight === p.m);
      el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      el.hidden = false;
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i]!.hidden = true;
  }

  private drawSymbol(p: Projected): void {
    const ctx = this.ctx;
    const { x, y } = p;
    const active = this.highlight === p.m;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(8, 12, 20, 0.6)';
    switch (p.m.kind) {
      case 'preset': {
        ctx.beginPath();
        ctx.arc(x, y, active ? 7 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 138, 87, 0.28)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ff8a57';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fillStyle = '#fff4ee';
        ctx.fill();
        break;
      }
      case 'ski': {
        const s = active ? 4.5 : 2.8;
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.lineTo(x + s, y);
        ctx.lineTo(x, y + s);
        ctx.lineTo(x - s, y);
        ctx.closePath();
        ctx.fillStyle = active ? '#ffffff' : '#ffc3a6';
        ctx.fill();
        ctx.stroke();
        break;
      }
      default: {
        const s = active ? 5 : 3;
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.lineTo(x + s * 0.95, y + s * 0.7);
        ctx.lineTo(x - s * 0.95, y + s * 0.7);
        ctx.closePath();
        ctx.fillStyle = active ? '#ffffff' : 'rgba(236, 242, 250, 0.82)';
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  /** The marker nearest a client point within `radius` pixels (presets win ties). */
  hitTest(x: number, y: number, radius = 14): Mountain | null {
    let best: Mountain | null = null;
    let bestD = radius * radius;
    for (const p of this.visible) {
      const d = (p.x - x) ** 2 + (p.y - y) ** 2 - (p.m.kind === 'preset' ? 30 : 0);
      if (d < bestD) {
        bestD = d;
        best = p.m;
      }
    }
    return best;
  }

  clear(): void {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const el of this.pool) el.hidden = true;
    this.visible = [];
  }
}

// Input for the globe: drag to spin (with inertia), wheel or pinch to zoom
// toward the cursor, right-drag or two-finger twist to turn and tilt, and the
// keyboard (arrows spin, + and - zoom, Shift+arrows turn and tilt).
// Controls mutate an orbit pose; the view decides what the pose means.

import { clampLat, interpolateGreatCircle, wrapLon, type LatLon } from './geo.ts';

export interface OrbitPose {
  lat: number;
  lon: number;
  targetHeight: number;
  distance: number;
  heading: number;
  /** Added to the automatic tilt for this distance. */
  pitchOffset: number;
}

export interface ControlsHost {
  readonly element: HTMLElement;
  readonly pose: OrbitPose;
  /** Field of view and drawing size, for pixels-to-ground conversion. */
  fovY(): number;
  viewportHeight(): number;
  minDistance(): number;
  maxDistance(): number;
  pitch(): number;
  /** Ground point under a client pixel, or null over space. */
  pick(clientX: number, clientY: number): LatLon | null;
  /** The user did something (cancels flights and idle spin). */
  interacted(): void;
  tap(clientX: number, clientY: number, pointerType: string): void;
  hover(clientX: number, clientY: number): void;
  /** Enter or Space on the focused globe. */
  activate(): void;
  enabled(): boolean;
}

interface PointerInfo {
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
  button: number;
  type: string;
}

const KM_PER_DEG = 111.195;

export class GlobeControls {
  private readonly host: ControlsHost;
  private readonly pointers = new Map<number, PointerInfo>();
  private velocity = { x: 0, y: 0 };
  private lastMove = 0;
  private moved = false;
  private pinch: { dist: number; angle: number; midX: number; midY: number } | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(host: ControlsHost) {
    this.host = host;
    const el = host.element;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions): void => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.down(e));
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e));
    on('pointercancel', (e) => this.up(e, true));
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('keydown', (e) => this.key(e));
    on('contextmenu', (e) => e.preventDefault());
  }

  dispose(): void {
    for (const fn of this.cleanup) fn();
  }

  /** Inertia after a fling; call every frame. Returns true while still moving. */
  tick(dt: number): boolean {
    if (this.pointers.size > 0) return false;
    const speed = Math.hypot(this.velocity.x, this.velocity.y);
    if (speed < 4) {
      this.velocity.x = 0;
      this.velocity.y = 0;
      return false;
    }
    this.pan(this.velocity.x * dt, this.velocity.y * dt);
    const decay = Math.exp(-dt * 3.2);
    this.velocity.x *= decay;
    this.velocity.y *= decay;
    return true;
  }

  stop(): void {
    this.velocity.x = 0;
    this.velocity.y = 0;
  }

  /** Moves the target as if the ground were dragged by (dx, dy) screen pixels. */
  pan(dx: number, dy: number): void {
    const p = this.host.pose;
    const kmPerPx = (2 * p.distance * Math.tan(this.host.fovY() / 2)) / this.host.viewportHeight();
    const tilt = 1 / Math.max(0.35, Math.cos(this.host.pitch()));
    const right = -dx * kmPerPx;
    const forward = dy * kmPerPx * tilt;
    const h = p.heading;
    const north = forward * Math.cos(h) - right * Math.sin(h);
    const east = forward * Math.sin(h) + right * Math.cos(h);
    // Cap one step at a quarter turn so a fast fling at orbit cannot jump the globe.
    const cap = 10_000;
    const scale = Math.min(1, cap / Math.max(1e-9, Math.hypot(north, east)));
    p.lat = clampLat(p.lat + (north * scale) / KM_PER_DEG, 85);
    p.lon = wrapLon(p.lon + (east * scale) / (KM_PER_DEG * Math.max(0.05, Math.cos((p.lat * Math.PI) / 180))));
  }

  /** Multiplies the distance, keeping the ground under the anchor pixel roughly in place. */
  zoom(factor: number, anchorX?: number, anchorY?: number): void {
    const p = this.host.pose;
    const before = p.distance;
    const next = Math.min(this.host.maxDistance(), Math.max(this.host.minDistance(), before * factor));
    if (next === before) return;
    if (anchorX !== undefined && anchorY !== undefined && next < before) {
      const at = this.host.pick(anchorX, anchorY);
      if (at) {
        const moved = interpolateGreatCircle({ lat: p.lat, lon: p.lon }, at, 1 - next / before);
        p.lat = clampLat(moved.lat, 85);
        p.lon = wrapLon(moved.lon);
      }
    }
    p.distance = next;
  }

  turn(dHeading: number, dPitch: number): void {
    const p = this.host.pose;
    p.heading = (p.heading + dHeading) % (2 * Math.PI);
    p.pitchOffset = Math.max(-0.9, Math.min(0.9, p.pitchOffset + dPitch));
  }

  private down(e: PointerEvent): void {
    if (!this.host.enabled()) return;
    this.host.element.focus({ preventScroll: true });
    this.host.element.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, startTime: performance.now(), button: e.button, type: e.pointerType });
    this.stop();
    this.moved = false;
    this.lastMove = performance.now();
    if (this.pointers.size === 2) this.pinch = this.pinchState();
    this.host.interacted();
  }

  private pinchState(): { dist: number; angle: number; midX: number; midY: number } | null {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return null;
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
  }

  private move(e: PointerEvent): void {
    const info = this.pointers.get(e.pointerId);
    if (!info) {
      if (e.pointerType === 'mouse' && this.host.enabled()) this.host.hover(e.clientX, e.clientY);
      return;
    }
    const dx = e.clientX - info.x;
    const dy = e.clientY - info.y;
    info.x = e.clientX;
    info.y = e.clientY;
    if (Math.hypot(e.clientX - info.startX, e.clientY - info.startY) > 6) this.moved = true;
    if (!this.host.enabled()) return;
    const now = performance.now();
    const dt = Math.max(1, now - this.lastMove) / 1000;
    this.lastMove = now;
    this.host.interacted();
    if (this.pointers.size >= 2) {
      const next = this.pinchState();
      if (next && this.pinch) {
        if (next.dist > 10) this.zoom(this.pinch.dist / next.dist, next.midX, next.midY);
        this.pan(next.midX - this.pinch.midX, next.midY - this.pinch.midY);
        let dA = next.angle - this.pinch.angle;
        if (dA > Math.PI) dA -= 2 * Math.PI;
        if (dA < -Math.PI) dA += 2 * Math.PI;
        this.turn(-dA, 0);
      }
      this.pinch = next;
      this.moved = true;
      return;
    }
    if (info.button === 2 || e.shiftKey || e.ctrlKey || e.altKey) {
      this.turn(dx * 0.005, -dy * 0.004);
      return;
    }
    this.pan(dx, dy);
    // Smoothed velocity for the fling.
    const k = 0.35;
    this.velocity.x = this.velocity.x * (1 - k) + (dx / dt) * k;
    this.velocity.y = this.velocity.y * (1 - k) + (dy / dt) * k;
  }

  private up(e: PointerEvent, cancelled = false): void {
    const info = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.host.element.hasPointerCapture(e.pointerId)) this.host.element.releasePointerCapture(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (!info || cancelled) {
      this.stop();
      return;
    }
    // A fling only counts if the pointer was still moving when it lifted.
    if (performance.now() - this.lastMove > 80 || info.button === 2) this.stop();
    const quick = performance.now() - info.startTime < 600;
    if (!this.moved && quick && this.pointers.size === 0 && info.button === 0 && this.host.enabled()) {
      this.stop();
      this.host.tap(e.clientX, e.clientY, info.type);
    }
  }

  private wheel(e: WheelEvent): void {
    if (!this.host.enabled()) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1;
    // Trackpad pinches arrive as ctrl+wheel with small deltas; scale them up a little.
    const k = e.ctrlKey ? 0.006 : 0.0016;
    const delta = Math.max(-400, Math.min(400, e.deltaY * unit));
    this.stop();
    this.host.interacted();
    this.zoom(Math.exp(delta * k), e.clientX, e.clientY);
  }

  private key(e: KeyboardEvent): void {
    if (!this.host.enabled() || e.metaKey || e.ctrlKey || e.altKey) return;
    const step = 70;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        if (e.shiftKey) this.turn(-0.08, 0);
        else this.pan(step, 0);
        break;
      case 'ArrowRight':
        if (e.shiftKey) this.turn(0.08, 0);
        else this.pan(-step, 0);
        break;
      case 'ArrowUp':
        if (e.shiftKey) this.turn(0, 0.06);
        else this.pan(0, step);
        break;
      case 'ArrowDown':
        if (e.shiftKey) this.turn(0, -0.06);
        else this.pan(0, -step);
        break;
      case '+':
      case '=':
      case 'PageUp':
        this.zoom(0.7);
        break;
      case '-':
      case '_':
      case 'PageDown':
        this.zoom(1 / 0.7);
        break;
      case 'Enter':
      case ' ':
        this.host.activate();
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      this.stop();
      this.host.interacted();
    }
  }
}

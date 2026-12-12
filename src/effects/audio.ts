// Game audio with the Web Audio API. Every sound is synthesised here (noise
// and oscillators), so there are no files to load or licence.
//
// Two continuous layers follow the rider each frame through one entry point,
// `update(state, dt)`: wind that rises with speed, and an edge hiss scaled by
// speed and how hard the board is turning. One-shot cues (`play`) cover
// landings, wipeouts, gates, the finish and UI clicks; the landing moment has its
// own: `sting(points)` (a rising arpeggio scaled by the trick, src/effects/landingFeel.ts
// stingFor), `scrape()` for a sketchy landing, and `tick()` for the live pills in the air.
// `AudioEngine.current` is the page's engine (the last one made), so the game loop and
// the HUD can play feel cues without the engine being threaded through every system.
//
// Browsers only allow sound after a user gesture, so nothing is created until
// `unlock()` runs inside one; the engine listens for gestures itself and also
// resumes after iOS interrupts the context.

import { stingFor } from './landingFeel.ts';
import type { AirTickKind } from '../ui/airTicker.ts';

import type { SurfaceType } from '../core/interfaces.ts';

// Relative amplitude and spectral centre of the running edge.
const SNOW_SOUND: Record<SurfaceType, readonly [number, number]> = {
  packed: [1, 1900], groomed: [0.82, 2300], powder: [1.38, 740],
  ice: [1.18, 3650], rock: [1.55, 1280],
};

export interface AudioRiderState {
  readonly surface?: SurfaceType;
  /** Rider speed, m/s. */
  readonly speed: number;
  readonly mode: 'ground' | 'air' | 'crashed';
  /** 0..1, how hard the board is turning (edge load). */
  readonly turn: number;
  readonly braking: boolean;
}

export type Cue = 'pop' | 'land' | 'wipeout' | 'gate' | 'gate-miss' | 'finish' | 'combo' | 'click' | 'countdown';

/** Speed at which the layers reach full level, m/s (about 100 km/h). */
const FULL_SPEED = 27.8;
const NOISE_SECONDS = 2;

type AudioContextCtor = new () => AudioContext;

function contextCtor(): AudioContextCtor | null {
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

interface Layers {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly noise: AudioBuffer;
  readonly windGain: GainNode;
  readonly windFilter: BiquadFilterNode;
  readonly hissGain: GainNode;
  readonly hissFilter: BiquadFilterNode;
}

export class AudioEngine {
  /** The page's engine (the last one constructed), or null before one exists. */
  static current: AudioEngine | null = null;
  private layers: Layers | null = null;
  private volume = 0.8;
  private muted = false;
  private active = false;
  private readonly gestureEvents = ['pointerdown', 'keydown', 'touchend'] as const;
  private readonly onGesture = (): void => this.unlock();

  constructor() {
    AudioEngine.current = this;
    for (const type of this.gestureEvents) window.addEventListener(type, this.onGesture, { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => {
      const ctx = this.layers?.ctx;
      if (!ctx) return;
      if (document.hidden) void ctx.suspend();
      else if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    });
  }

  /** True once a gesture has started the audio context. */
  get running(): boolean {
    return this.layers?.ctx.state === 'running';
  }

  /** Creates or resumes the context. Must run inside a user gesture the first time. */
  unlock(): void {
    if (this.layers) {
      const ctx = this.layers.ctx;
      if (ctx.state !== 'running' && !document.hidden) void ctx.resume().catch(() => undefined);
      return;
    }
    const Ctor = contextCtor();
    if (!Ctor) return; // No Web Audio: the game runs silent.
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = this.masterLevel();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    master.connect(limiter).connect(ctx.destination);

    const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * NOISE_SECONDS), ctx.sampleRate);
    const data = noise.getChannelData(0);
    // Slightly pink-ish noise (one-pole lowpass over white) so the loops are not harsh.
    let last = 0;
    for (let k = 0; k < data.length; k++) {
      last = last * 0.6 + (Math.random() * 2 - 1) * 0.4;
      data[k] = last * 1.6;
    }

    const loop = (filter: BiquadFilterNode, gain: GainNode): void => {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      // Start the two loops at different points so they never phase together.
      src.connect(filter).connect(gain).connect(master);
      src.start(0, Math.random() * NOISE_SECONDS);
    };
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 300;
    windFilter.Q.value = 0.7;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    loop(windFilter, windGain);

    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = 2600;
    hissFilter.Q.value = 0.9;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0;
    loop(hissFilter, hissGain);

    this.layers = { ctx, master, noise, windGain, windFilter, hissGain, hissFilter };
    for (const type of this.gestureEvents) window.removeEventListener(type, this.onGesture, { capture: true });
    // Later gestures still resume a context iOS interrupted.
    window.addEventListener('pointerdown', () => this.unlock(), { passive: true });
    window.addEventListener('keydown', () => this.unlock(), { passive: true });
    window.addEventListener('touchend', () => this.unlock(), { passive: true });
  }

  setVolume(volume: number, muted: boolean): void {
    if (!(volume >= 0 && volume <= 1)) throw new Error(`Volume must be 0..1, got ${volume}`);
    this.volume = volume;
    this.muted = muted;
    const l = this.layers;
    if (l) l.master.gain.setTargetAtTime(this.masterLevel(), l.ctx.currentTime, 0.05);
  }

  /** Continuous layers on (riding) or faded out (paused, menus, results). */
  setActive(on: boolean): void {
    this.active = on;
    const l = this.layers;
    if (!l || on) return;
    const t = l.ctx.currentTime;
    l.windGain.gain.setTargetAtTime(0, t, 0.12);
    l.hissGain.gain.setTargetAtTime(0, t, 0.08);
  }

  /** Feeds the continuous layers from the rider, once per rendered frame. */
  update(state: AudioRiderState, dt: number): void {
    const l = this.layers;
    if (!l || !this.active || dt <= 0) return;
    const t = l.ctx.currentTime;
    const v = Math.min(1, Math.max(0, state.speed / FULL_SPEED));
    const air = state.mode === 'air';
    // Wind: quiet at a standstill, a roar at full speed, brighter in the air.
    const wind = 0.04 + 0.5 * v * v + (air ? 0.08 : 0);
    l.windGain.gain.setTargetAtTime(wind, t, 0.15);
    l.windFilter.frequency.setTargetAtTime(260 + 1500 * v + (air ? 500 : 0), t, 0.2);
    // Edge hiss: only with the board on the snow; turning and braking load the edge.
    const edge = state.mode === 'ground' ? Math.min(1, 0.2 + 0.8 * Math.min(1, state.turn) + (state.braking ? 0.6 : 0)) : 0;
    const [gain, tone] = SNOW_SOUND[state.surface ?? 'packed'];
    const hiss = 0.42 * Math.sqrt(v) * edge * gain;
    l.hissGain.gain.setTargetAtTime(hiss, t, state.mode === 'ground' ? 0.05 : 0.03);
    l.hissFilter.frequency.setTargetAtTime(tone * (1 + 1.25 * v + 0.32 * edge) * (state.braking ? 0.75 : 1), t, 0.08);
  }

  /** Plays a one-shot cue. `intensity` (0..1) scales landings and wipeouts. */
  play(cue: Cue, intensity = 1): void {
    const l = this.layers;
    if (!l || l.ctx.state !== 'running') return;
    const k = Math.min(1, Math.max(0, intensity));
    const t = l.ctx.currentTime + 0.005;
    switch (cue) {
      case 'pop':
        this.noiseBurst(t, 0.065, 560, 0.28 + 0.22 * k);
        this.noiseBurst(t + 0.025, 0.14, 2350, 0.08 + 0.13 * k);
        break;
      case 'land':
        this.noiseBurst(t, 0.16, 380, 0.35 + 0.5 * k);
        this.drop(t, 95, 42, 0.2, 0.45 + 0.4 * k);
        break;
      case 'wipeout':
        this.noiseBurst(t, 0.7, 900, 0.7, 180);
        this.drop(t, 80, 34, 0.35, 0.8);
        this.noiseBurst(t + 0.18, 0.45, 600, 0.35, 150);
        break;
      case 'gate':
        this.bell(t, 1046.5, 0.5, 0.22);
        this.bell(t + 0.07, 1568, 0.45, 0.16);
        break;
      case 'gate-miss':
        this.blip(t, 196, 0.12, 0.2, 'square');
        this.blip(t + 0.14, 147, 0.18, 0.2, 'square');
        break;
      case 'finish': {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => this.bell(t + i * 0.1, f, i === notes.length - 1 ? 1.4 : 0.35, 0.2));
        this.bell(t + 0.3, 1318.5, 1.2, 0.1);
        break;
      }
      case 'combo':
        this.chirp(t, 660, 1320, 0.12, 0.12);
        break;
      case 'countdown':
        this.blip(t, 880, 0.08, 0.12, 'sine');
        break;
      case 'click':
        // Slightly different pitch each time so repeated clicks do not sound machine-gunned.
        this.blip(t, 1400 * (0.94 + Math.random() * 0.12), 0.03, 0.07, 'sine');
        break;
    }
  }

  /**
   * The landing sting: a rising pentatonic arpeggio of bells whose root, note count and ring-out grow with the
   * trick's points, over a soft swell of filtered noise (the crowd-less "whoosh" under it).
   */
  sting(points: number): void {
    const l = this.layers;
    if (!l || l.ctx.state !== 'running' || !(points > 0)) return;
    const s = stingFor(points);
    const t = l.ctx.currentTime + 0.01;
    s.notes.forEach((f, i) => {
      const last = i === s.notes.length - 1;
      this.bell(t + i * s.step, f, last ? s.tail : Math.max(0.12, s.step * 2.5), s.peak * (last ? 1 : 0.8));
    });
    // A rising airy swell under the notes: noise through a bandpass sweeping up.
    this.swell(t, s.length, 900, 5200, s.peak * 0.9);
  }

  /** A sketchy landing: a short gritty scrape of the edge across hard snow. `intensity` 0..1. */
  scrape(intensity = 0.6): void {
    const l = this.layers;
    if (!l || l.ctx.state !== 'running') return;
    const k = Math.min(1, Math.max(0, intensity));
    const t = l.ctx.currentTime + 0.005;
    const src = l.ctx.createBufferSource();
    src.buffer = l.noise;
    const band = l.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 2.2;
    band.frequency.setValueAtTime(2400, t);
    band.frequency.exponentialRampToValueAtTime(650, t + 0.3);
    // Chatter: the edge skipping, a square tremolo on the level.
    const chatter = l.ctx.createOscillator();
    chatter.type = 'square';
    chatter.frequency.value = 34;
    const depth = l.ctx.createGain();
    depth.gain.value = 0.35;
    const level = l.ctx.createGain();
    level.gain.value = 0.65;
    chatter.connect(depth).connect(level.gain);
    const gain = l.ctx.createGain();
    this.envelope(gain, t, 0.3 + 0.35 * k, 0.012, 0.32);
    src.connect(band).connect(level).connect(gain).connect(l.master);
    src.start(t, Math.random() * (NOISE_SECONDS - 0.5));
    src.stop(t + 0.4);
    chatter.start(t);
    chatter.stop(t + 0.4);
  }

  /** A live pill in the air: a short soft tick that climbs with the count (half turns, flips, grab steps). */
  tick(kind: AirTickKind, count: number): void {
    const l = this.layers;
    if (!l || l.ctx.state !== 'running') return;
    const t = l.ctx.currentTime + 0.003;
    const n = Math.max(0, Math.min(12, Math.round(count)));
    const base = kind === 'grab' ? 660 : kind === 'flip' ? 523.25 : 880;
    const f = base * 2 ** (((kind === 'grab' ? 1 : 2) * n) / 12);
    if (kind === 'flip') this.bell(t, f, 0.22, 0.09);
    else this.blip(t, f, kind === 'grab' ? 0.035 : 0.05, kind === 'grab' ? 0.05 : 0.07, 'triangle');
  }

  private masterLevel(): number {
    // Perceived loudness is roughly logarithmic; square the slider.
    return this.muted ? 0 : this.volume * this.volume;
  }

  private envelope(gain: GainNode, t: number, peak: number, attack: number, decay: number): void {
    const g = gain.gain;
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private noiseBurst(t: number, length: number, cutoff: number, peak: number, endCutoff = cutoff): void {
    const l = this.layers;
    if (!l) return;
    const src = l.ctx.createBufferSource();
    src.buffer = l.noise;
    const filter = l.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endCutoff), t + length);
    const gain = l.ctx.createGain();
    this.envelope(gain, t, peak, 0.005, length);
    src.connect(filter).connect(gain).connect(l.master);
    src.start(t, Math.random() * (NOISE_SECONDS - length - 0.1));
    src.stop(t + length + 0.05);
  }

  private drop(t: number, from: number, to: number, length: number, peak: number): void {
    const l = this.layers;
    if (!l) return;
    const osc = l.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + length);
    const gain = l.ctx.createGain();
    this.envelope(gain, t, peak, 0.004, length);
    osc.connect(gain).connect(l.master);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  private bell(t: number, freq: number, length: number, peak: number): void {
    const l = this.layers;
    if (!l) return;
    // A sine with a quiet inharmonic partial reads as a small bell rather than a beep.
    for (const [mult, share] of [
      [1, 1],
      [2.76, 0.25],
    ] as const) {
      const osc = l.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq * mult;
      const gain = l.ctx.createGain();
      this.envelope(gain, t, peak * share, 0.006, length / mult);
      osc.connect(gain).connect(l.master);
      osc.start(t);
      osc.stop(t + length + 0.05);
    }
  }

  private blip(t: number, freq: number, length: number, peak: number, type: OscillatorType): void {
    const l = this.layers;
    if (!l) return;
    const osc = l.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const filter = l.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;
    const gain = l.ctx.createGain();
    this.envelope(gain, t, peak, 0.004, length);
    osc.connect(filter).connect(gain).connect(l.master);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  private swell(t: number, length: number, from: number, to: number, peak: number): void {
    const l = this.layers;
    if (!l) return;
    const src = l.ctx.createBufferSource();
    src.buffer = l.noise;
    const filter = l.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(to, t + length);
    const gain = l.ctx.createGain();
    // Slow in, quick out: it swells up to the last note and lets it ring alone.
    this.envelope(gain, t, peak, Math.max(0.02, length * 0.55), length * 0.45);
    src.connect(filter).connect(gain).connect(l.master);
    const dur = Math.min(length + 0.05, NOISE_SECONDS - 0.1);
    src.start(t, Math.random() * Math.max(0, NOISE_SECONDS - dur - 0.05));
    src.stop(t + dur);
  }

  private chirp(t: number, from: number, to: number, length: number, peak: number): void {
    const l = this.layers;
    if (!l) return;
    const osc = l.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + length);
    const gain = l.ctx.createGain();
    this.envelope(gain, t, peak, 0.005, length);
    osc.connect(gain).connect(l.master);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }
}

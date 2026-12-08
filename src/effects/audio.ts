// Game audio with the Web Audio API. Every sound is synthesised here (noise
// and oscillators), so there are no files to load or licence.
//
// Two continuous layers follow the rider each frame through one entry point,
// `update(state, dt)`: wind that rises with speed, and an edge hiss scaled by
// speed and how hard the board is turning. One-shot cues (`play`) cover
// landings, wipeouts, gates, the finish and UI clicks.
//
// Browsers only allow sound after a user gesture, so nothing is created until
// `unlock()` runs inside one; the engine listens for gestures itself and also
// resumes after iOS interrupts the context.

export interface AudioRiderState {
  /** Rider speed, m/s. */
  readonly speed: number;
  readonly mode: 'ground' | 'air' | 'crashed';
  /** 0..1, how hard the board is turning (edge load). */
  readonly turn: number;
  readonly braking: boolean;
}

export type Cue = 'land' | 'wipeout' | 'gate' | 'gate-miss' | 'finish' | 'combo' | 'click' | 'countdown';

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
  private layers: Layers | null = null;
  private volume = 0.8;
  private muted = false;
  private active = false;
  private readonly gestureEvents = ['pointerdown', 'keydown', 'touchend'] as const;
  private readonly onGesture = (): void => this.unlock();

  constructor() {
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
    const hiss = 0.42 * Math.sqrt(v) * edge;
    l.hissGain.gain.setTargetAtTime(hiss, t, state.mode === 'ground' ? 0.05 : 0.03);
    l.hissFilter.frequency.setTargetAtTime(1900 + 2600 * v + (state.braking ? -700 : 0), t, 0.08);
  }

  /** Plays a one-shot cue. `intensity` (0..1) scales landings and wipeouts. */
  play(cue: Cue, intensity = 1): void {
    const l = this.layers;
    if (!l || l.ctx.state !== 'running') return;
    const k = Math.min(1, Math.max(0, intensity));
    const t = l.ctx.currentTime + 0.005;
    switch (cue) {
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

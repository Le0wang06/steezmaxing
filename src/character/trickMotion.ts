// What the body does with a trick in the air, for both disciplines: the
// signals the animators add on top of the blended pose. All are eased with
// exact exponentials, so a rate the physics sets at the pop never makes the
// body jump, and the motion is the same at 60, 120 or 144 frames a second.
//
// - Somersault and cartwheel rates: the flip and roll as the body feels them.
//   A snowboarder stands across the board, so the board's roll (about its
//   length) turns the rider head over heels towards the toes or heels, and the
//   board's flip (about its width) turns them sideways, head towards the nose
//   or the tail. A skier faces the tips, so it is the other way round. The
//   chest, head and arms lead each rotation.
// - Spin lead: the head turns into a spin ahead of the chest.
// - Cork: a spin and a flip together; the leading shoulder drops.
// - Spot: in the last part of the air the head turns to find the landing.
// - Flip landing: how far the last air turned (half turns, capped at 1); a
//   landing after a flip folds deeper (the stomp pose and a harder knee kick).
//
// docs/MOVEMENT.md lists the numbers.

import { Quaternion, Vector3 } from 'three';
import type { Discipline } from '../core/discipline.ts';
import { PHYS, type RiderState } from '../physics/physics.ts';
import type { DrawnTilt } from './airTilt.ts';
import { MOTION } from './animatorCore.ts';

export const TRICK = {
  /** Easing of the rotation rates, the cork share and the spin lead (1/s). */
  rateEase: 8,
  corkEase: 6,
  /** Easing of the spot's weight and of its direction (1/s). */
  spotEase: 7,
  spotAimEase: 10,
  /** A rate at which the body's lead is full (rad/s). */
  fullRate: 6,
  /** The spot comes in as the time to land falls from spotFar to spotNear (s), once airTime passes spotAfter (s). */
  spotFar: 0.8,
  spotNear: 0.32,
  spotAfter: 0.12,
  /** Head pitch range while spotting: thrown back to spotUp, chin down to spotDown (rad). */
  spotUp: -1.05,
  spotDown: 0.95,
  /** Head yaw into a spin, per rad/s of spin, and its cap (rad). */
  headLead: 0.11,
  headLeadMax: 1.2,
  /** A spin of at least this (rad/s) counts fully for the head lead's weight; below leadMin none. */
  leadMin: 2,
  leadFull: 6,
  /** A cork is full from this spin (rad/s) with a flip or roll of at least corkFlip (rad/s). */
  corkSpin: 5,
  corkFlipMin: 1,
  corkFlipFull: 3,
  /** Stomp after a flip: how long its weight lasts on the snow (s), and the extra knee kick at a full flip (m/s). */
  stompDecay: 0.45,
  stompKick: 0.7,
} as const;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function clamp1(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

const scratch = { land: new Vector3(), head: new Vector3(), dir: new Vector3(), local: new Vector3(), inv: new Quaternion() };

export class TrickMotion {
  /** Somersault rate (+ head forward, over the chest's facing) and cartwheel rate (board: + head towards the nose; skis: + to the right), rad/s. */
  som = 0;
  cart = 0;
  /** Spin rate eased (rad/s), the cork share (0..1) and the head's spin-lead share (0..1). */
  spin = 0;
  cork = 0;
  lead = 0;
  /** 0..1 how much the head spots the landing, and where it looks (chest frame yaw, head pitch). */
  spot = 0;
  spotYaw = 0;
  spotPitch = 0;
  /** 0..1 half turns of flip or roll in the last air: 1 after a half flip or more. */
  flipLand = 0;
  private maxTurn = 0;
  private wasAir = false;
  private readonly discipline: Discipline;

  constructor(discipline: Discipline) {
    this.discipline = discipline;
  }

  reset(): void {
    this.som = this.cart = this.spin = this.cork = this.lead = this.spot = 0;
    this.spotYaw = this.spotPitch = 0;
    this.flipLand = this.maxTurn = 0;
    this.wasAir = false;
  }

  update(s: RiderState, timeToLand: number, dt: number, primed: boolean): void {
    if (!primed) this.reset();
    const air = s.mode === 'air';
    if (air && !this.wasAir) this.maxTurn = 0;
    if (air) this.maxTurn = Math.max(this.maxTurn, Math.abs(s.flip), Math.abs(s.roll));
    this.wasAir = air;
    this.flipLand = Math.min(1, this.maxTurn / Math.PI);

    // Flip and roll are on the body axes (docs/INTERFACES.md), so the somersault is the flip and the
    // cartwheel the roll for both disciplines. A skier riding switch faces backwards: the body turns
    // the other way about the same axes.
    const facing = this.discipline === 'ski' && s.stance < 0 ? -1 : 1;
    const somT = air ? s.flipRate * facing : 0;
    const cartT = air ? s.rollRate * facing : 0;
    const spinT = air ? s.spinRate : 0;
    const flipRate = Math.max(Math.abs(s.flipRate), Math.abs(s.rollRate));
    const corkT = air ? Math.min(1, Math.abs(s.spinRate) / TRICK.corkSpin) * smoothstep(TRICK.corkFlipMin, TRICK.corkFlipFull, flipRate) : 0;
    const leadT = air ? smoothstep(TRICK.leadMin, TRICK.leadFull, Math.abs(s.spinRate)) : 0;
    const spotT = air ? (1 - smoothstep(TRICK.spotNear, TRICK.spotFar, timeToLand)) * smoothstep(TRICK.spotAfter, TRICK.spotAfter + 0.2, s.airTime) : 0;
    if (!primed) {
      this.som = somT;
      this.cart = cartT;
      this.spin = spinT;
      this.cork = corkT;
      this.lead = leadT;
      this.spot = spotT;
      return;
    }
    const kr = 1 - Math.exp(-TRICK.rateEase * dt);
    this.som += (somT - this.som) * kr;
    this.cart += (cartT - this.cart) * kr;
    this.spin += (spinT - this.spin) * kr;
    this.lead += (leadT - this.lead) * kr;
    this.cork += (corkT - this.cork) * (1 - Math.exp(-TRICK.corkEase * dt));
    this.spot += (spotT - this.spot) * (1 - Math.exp(-TRICK.spotEase * dt));
  }

  /** Somersault and cartwheel leads, -1..1. */
  get somLead(): number {
    return clamp1(this.som / TRICK.fullRate);
  }

  get cartLead(): number {
    return clamp1(this.cart / TRICK.fullRate);
  }

  /** Spin lead, -1..1 (+ for a positive spin rate). */
  get spinLead(): number {
    return clamp1(this.spin / PHYS.spinRate);
  }

  /** How far the stomp after a flip landing goes in now (0..1). */
  stomp(s: RiderState): number {
    return s.mode === 'ground' ? this.flipLand * Math.exp(-s.sinceLand / TRICK.stompDecay) : 0;
  }

  /**
   * Turns the head's spot towards where the rider will touch down: the
   * ballistic landing point, from the head as drawn, in the chest's frame
   * (`headModel` is the head joint in model space, `chestQ` the chest's
   * rotation from the bind pose). Held while on the snow, so the head eases
   * back from where it last looked.
   */
  aimSpot(s: RiderState, tilt: DrawnTilt, headModel: Vector3, chestQ: Quaternion, timeToLand: number, dt: number, primed: boolean): void {
    if (s.mode !== 'air') return;
    const t = Math.max(0, Math.min(1.5, timeToLand));
    const lead = 0.15;
    const land = scratch.land.set(s.vel.x * (t + lead), s.vel.y * t - 0.5 * PHYS.gravity * t * t, s.vel.z * (t + lead));
    const head = tilt.toWorld(headModel, scratch.head);
    const dir = tilt.dirToModel(scratch.dir.subVectors(land, head), scratch.dir);
    const local = scratch.local.copy(dir).applyQuaternion(scratch.inv.copy(chestQ).invert());
    // Behind and above (the middle of a back flip) reads as a head thrown back, not a turn round to the back.
    const ahead = Math.max(0.05, local.z + 0.6 * Math.abs(local.y));
    const yaw = Math.max(-MOTION.lookMax, Math.min(MOTION.lookMax, Math.atan2(local.x, ahead)));
    const pitch = Math.max(TRICK.spotUp, Math.min(TRICK.spotDown, Math.atan2(-local.y, Math.max(0.05, Math.hypot(local.x, local.z)))));
    if (!primed || this.spot < 1e-3) {
      this.spotYaw = yaw;
      this.spotPitch = pitch;
      return;
    }
    const k = 1 - Math.exp(-TRICK.spotAimEase * dt);
    this.spotYaw += (yaw - this.spotYaw) * k;
    this.spotPitch += (pitch - this.spotPitch) * k;
  }

  /**
   * Where the head looks in the chest's frame, blended over the travel-line
   * look: into a spin (yaw ahead of the chest) and then at the landing.
   * `pitch` is the pose's own head pitch. Writes into `out`.
   */
  look(pitch: number, out: { yaw: number; pitch: number; weight: number }): { yaw: number; pitch: number; weight: number } {
    const a = this.lead * (1 - this.spot);
    const b = this.spot;
    const sum = a + b;
    if (sum < 1e-6) {
      out.weight = 0;
      out.yaw = 0;
      out.pitch = pitch;
      return out;
    }
    const leadYaw = -Math.max(-TRICK.headLeadMax, Math.min(TRICK.headLeadMax, TRICK.headLead * this.spin));
    out.yaw = (leadYaw * a + this.spotYaw * b) / sum;
    out.pitch = (pitch * a + this.spotPitch * b) / sum;
    out.weight = Math.min(1, sum);
    return out;
  }
}

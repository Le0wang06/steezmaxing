/** Contract between the rider (who stamps) and the terrain (which draws the grooves). */
export interface TrailStamp {
  /** World position of the contact centre, metres. */
  x: number;
  z: number;
  /** Unit direction the contact is sliding along, in the ground plane. */
  dirX: number;
  dirZ: number;
  /** Width of the contact across its direction, metres. */
  width: number;
  /** How far the snow is pressed down, metres (0 to 0.15). */
  depth: number;
}

export interface SnowTrails {
  /** Press one contact into the snow. Called every physics step while the rider is on the ground. */
  stamp(s: TrailStamp): void;
  /** Keep the trail area centred near the rider. Called once per rendered frame. */
  follow(x: number, z: number): void;
  /** Forget every track, for example on restart. */
  clear(): void;
}

export const noTrails: SnowTrails = { stamp() {}, follow() {}, clear() {} };

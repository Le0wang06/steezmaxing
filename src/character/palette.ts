// The rider's colourway, in one place: the fabric shader (riderLook.ts), the
// board and ski graphics (board.ts, gearLook.ts) and the gear finishes baked
// into gear.glb (tools/character/build-gear-model.ts) all read it, so the
// clothes and the gear cannot drift apart. Colours are sRGB hex.
//
// docs/CHARACTER.md (Look) explains the choices.

export const PALETTE = {
  /** Jacket body and sleeves. */
  jacket: '#2a4a94',
  /** Jacket yoke, hood, cuffs and hem band. */
  yoke: '#1c2650',
  /** Zip tape, piping, drawcord ends, glove tabs, goggle strap, ratchets and the board's graphic. */
  accent: '#c8f03c',
  /** Pants: a mid charcoal, light enough that their folds and panels read in shade. */
  pants: '#b19b73',
  /** The pants' articulated knee panels and cargo-pocket flaps: the second tone, a clearly darker
   * olive-brown, so the pants read as two-tone cut-and-sewn panels from the chase camera. */
  pantsPanel: '#7f6d4d',
  /** The pants' scuff guard over the boots. */
  scuff: '#5e503c',
  /** Beanie knit: the warm hue against the cobalt, so the head is the figure's focal point. */
  beanie: '#c4521f',
  /** Neck gaiter knit. */
  gaiter: '#232b4a',
  /** Gloves, boots and binding plastics. */
  dark: '#1d1f23',
  /** The gloves' leather palm and finger fronts: a lighter grey than the shell, so the hands read as two-tone gloves (a tan read as bare skin at the chase camera). */
  leather: '#5a5d63',
  /** Mirror lens coating: deep at the top of the lens, running into lensLow at the bottom. */
  lens: '#c8240a',
  lensLow: '#ffb21a',
  /** Board topsheet ground: the accent, a little deeper, so a whole sunlit board does not bloom. */
  board: '#aed326',
  /** Skin tint over the face texture (white keeps the texture's own colour). */
  skin: '#ffffff',
} as const;

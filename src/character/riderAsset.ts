// Loads the rider once: the modelled outfit, gear and skeleton
// (public/models/gear.glb), the face texture (face.webp, cropped from the CC0
// Quaternius base body's skin) and the clothes' fold height map
// (fabric-height.webp), all in parallel. Each RiderModel builds its own
// skeleton and meshes from this shared data.
//
// public/models/rider.glb, the base body everything is fitted to, is a build
// input only (tools/character/); the game never downloads it.

import { NoColorSpace, SRGBColorSpace, TextureLoader, type Texture } from 'three';
import { gearFromGltf, loadGearGltf, type GearAsset } from './gearAsset.ts';

export interface RiderAsset {
  /** Clothes and beanie, face, goggles, gloves, boots, board, skis and poles, and the skeleton they are skinned to. */
  readonly gear: GearAsset;
  /** The face's skin colour (sRGB). */
  readonly skinMap: Texture;
  /** The clothes' fine folds, pockets and seams as a height map on their shared atlas (linear, 0.5 = flat). */
  readonly fabricHeight: Texture;
}

export const FACE_TEXTURE_URL = `${import.meta.env.BASE_URL}models/face.webp`;
export const FABRIC_HEIGHT_URL = `${import.meta.env.BASE_URL}models/fabric-height.webp`;

let pending: Promise<RiderAsset> | null = null;

/** Starts loading the rider (once) and returns the shared promise. */
export function loadRiderAsset(): Promise<RiderAsset> {
  pending ??= load().catch((err: unknown) => {
    pending = null;
    throw err;
  });
  return pending;
}

async function texture(url: string): Promise<Texture> {
  try {
    return await new TextureLoader().loadAsync(url);
  } catch (err: unknown) {
    throw new Error(`Rider texture ${url} failed to load`, { cause: err });
  }
}

async function load(): Promise<RiderAsset> {
  const [gltf, skinMap, fabricHeight] = await Promise.all([loadGearGltf(), texture(FACE_TEXTURE_URL), texture(FABRIC_HEIGHT_URL)]);
  skinMap.colorSpace = SRGBColorSpace;
  fabricHeight.colorSpace = NoColorSpace;
  fabricHeight.anisotropy = 8;
  return { gear: gearFromGltf(gltf), skinMap, fabricHeight };
}

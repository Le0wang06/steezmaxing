// Plain lit materials standing out on the mountain (course flags, the finish
// arch) take the baked sun visibility where they stand, as the terrain and
// trees do, instead of the dimming applied at the rider (sceneUniforms.uSunScale):
// a gate in sunlight stays bright while the rider rides through a shadow, and a
// gate in a mountain's shadow goes dark like the snow around it.

import type { MeshStandardMaterial } from 'three';
import { sceneUniforms } from './sceneUniforms.ts';

/** A sun visibility, 0 (in a mountain's shadow) to 1 (in sun), as a shader uniform. */
export interface SunVisibility {
  value: number;
}

/** Patches `material` so its direct sunlight follows `sun` (one value for everything drawn with it). */
export function useBakedSun(material: MeshStandardMaterial, sun: SunVisibility): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uSunScale'] = sceneUniforms.uSunScale;
    shader.uniforms['uStzSunVis'] = sun;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uSunScale;\nuniform float uStzSunVis;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
reflectedLight.directDiffuse *= uStzSunVis * uSunScale;
reflectedLight.directSpecular *= uStzSunVis * uSunScale;`,
      );
  };
  material.customProgramCacheKey = () => 'steez-baked-sun-v1';
}

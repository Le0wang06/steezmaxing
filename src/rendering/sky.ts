// Sky dome: the physically based sky table (atmosphere.ts) in every
// direction, plus the sun disc. The terrain's aerial perspective reads the
// same table, so distant peaks fade into exactly the sky behind them.

import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from 'three';
import { AERIAL_GLSL, sceneUniforms } from './sceneUniforms.ts';

/**
 * The sky's colour by elevation, as a hue at luminance 1 (Rec. 709): a pale blue low down, where the
 * aerial perspective on the terrain must meet it, and a deep, clear blue overhead, the sky of a clear
 * alpine day. The model's own luminance is kept (lifted overhead by `zenithLift`, since thin air over a
 * snowfield is brighter than single scattering says) and its own hue is kept around the sun, where the
 * glow belongs to the model. Single scattering alone, through the tone curve, gave a slate grey overhead
 * (sRGB 101, 123, 144 at the top of the Whistler vista).
 */
export const SKY_LOOK = {
  horizon: [0.78, 1.0, 1.28],
  zenith: [0.2, 0.98, 3.2],
  zenithLift: 2.5,
  /** Elevation (sine) by which the zenith hue is fully reached. */
  zenithAt: 0.55,
} as const;

export function createSky(radius: number, segments: number): Mesh {
  const material = new ShaderMaterial({
    uniforms: { ...sceneUniforms },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
        vec4 p = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      ${AERIAL_GLSL}
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        vec3 col = texture2D(uSky, stzSkyUv(dir)).rgb * uSkyScale;
        // Below the horizon (only seen past the edge of the world): the horizon haze, darkening a little.
        if (dir.y < 0.0) col = texture2D(uSky, stzSkyUv(normalize(vec3(dir.x, 0.0, dir.z)))).rgb * uSkyScale * (1.0 + dir.y * 0.6);
        // On the direct path (low) the horizon takes the haze saturation the terrain's aerial perspective
        // takes (uHazeSat), so the two still meet.
        col = stzHazeSat(col);
        // The designed hue by elevation (SKY_LOOK), on the model's luminance; the model's colour right at
        // the horizon (where the haze on the terrain fades into it) and around the sun.
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float up = smoothstep(0.0, ${SKY_LOOK.zenithAt.toFixed(3)}, dir.y);
        vec3 hue = mix(vec3(${SKY_LOOK.horizon.join(', ')}), vec3(${SKY_LOOK.zenith.join(', ')}), up);
        vec3 designed = lum * hue * mix(1.0, ${SKY_LOOK.zenithLift.toFixed(3)}, up);
        float model = (1.0 - smoothstep(0.0, 0.05, dir.y)) + smoothstep(0.85, 0.99, dot(dir, uSunDir)) * 0.5;
        col = mix(designed, col, clamp(model, 0.0, 1.0));
        // Sun disc (0.27 degree radius) with limb darkening, bright enough to bloom.
        float c = dot(dir, uSunDir);
        float disc = smoothstep(0.99998, 0.999992, c);
        float r = clamp((1.0 - c) / (1.0 - 0.99998), 0.0, 1.0);
        col += vec3(1.0, 0.86, 0.66) * disc * (1.0 - 0.45 * r) * 60.0;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const mesh = new Mesh(new SphereGeometry(radius, segments, Math.max(8, segments / 2)), material);
  // Drawn after the opaque world at the far plane (the depth test leaves only sky pixels to shade), so the
  // dome costs the sky's share of the frame rather than every pixel; the sky glow (renderOrder 100) follows.
  mesh.renderOrder = 99;
  mesh.frustumCulled = false;
  mesh.name = 'sky';
  return mesh;
}

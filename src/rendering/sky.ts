// Sky dome: the physically based sky table (atmosphere.ts) in every
// direction, plus the sun disc. The terrain's aerial perspective reads the
// same table, so distant peaks fade into exactly the sky behind them.

import { BackSide, Mesh, ShaderMaterial, SphereGeometry } from 'three';
import { AERIAL_GLSL, sceneUniforms } from './sceneUniforms.ts';

/** Extra saturation of the sky dome well above the horizon (0 keeps the model's colour). */
export const SKY_SATURATION = 0.9;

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
        // AgX greys a mid-bright blue (the model's sky 15 degrees up, linear 0.06, 0.10, 0.15, came out
        // sRGB 100, 124, 142); the sky of a clear mountain day reads a deep blue, so its saturation is
        // lifted (luminance kept), from none at the horizon, where the aerial perspective must match it,
        // to most by about 25 degrees up.
        // On the direct path (low) the horizon also takes the haze saturation the terrain's aerial
        // perspective takes (uHazeSat), so the two still meet.
        col = stzHazeSat(col);
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col = max(mix(vec3(lum), col, 1.0 + ${SKY_SATURATION.toFixed(3)} * smoothstep(0.03, 0.42, dir.y)), 0.0);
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
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  mesh.name = 'sky';
  return mesh;
}

// Gradient sky dome with a soft sun. Its horizon colour is the fog colour, so
// distant peaks fade into the sky without a seam.

import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';

export interface SkyPalette {
  readonly zenith: Color;
  readonly horizon: Color;
  readonly sunColor: Color;
}

export function createSky(radius: number, sunDir: Vector3, palette: SkyPalette): Mesh {
  const material = new ShaderMaterial({
    uniforms: {
      uZenith: { value: palette.zenith },
      uHorizon: { value: palette.horizon },
      uSunColor: { value: palette.sunColor },
      uSunDir: { value: sunDir.clone().normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize((modelMatrix * vec4(position, 1.0)).xyz - cameraPosition);
        vec4 p = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float h = dir.y;
        float t = pow(clamp(h, 0.0, 1.0), 0.45);
        vec3 col = mix(uHorizon, uZenith, t);
        // Slightly denser haze just above the horizon, a touch darker below it.
        col = mix(col, uHorizon * 1.04, exp(-max(h, 0.0) * 18.0) * 0.5);
        col = mix(col, uHorizon * 0.92, clamp(-h * 4.0, 0.0, 1.0));
        float s = max(dot(dir, normalize(uSunDir)), 0.0);
        col += uSunColor * (pow(s, 900.0) * 18.0 + pow(s, 24.0) * 0.22 + pow(s, 4.0) * 0.06);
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
  const mesh = new Mesh(new SphereGeometry(radius, 48, 24), material);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return mesh;
}

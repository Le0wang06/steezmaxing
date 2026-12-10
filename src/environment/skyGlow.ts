// The stylised sky over the physically based dome (src/rendering/sky.ts): a deeper blue overhead and a
// warm glow around the sun, a wide halo and a tight aureole, scaled by the sky's own radiance there so the
// glow always belongs to the sky it sits in (palette and shapes in artStyle.ts).
//
// One sphere centred on the camera, drawn after the opaque world at the far plane, so only sky pixels pay
// for it (the depth test drops the rest). It blends as out = glow + sky * (1 - deepen): `deepen` pulls the
// zenith towards a deeper blue (the shader adds that blue back in its colour), and the glow is added on top,
// before tone mapping. Not drawn on the low level (one more full-screen fill is what a software renderer
// cannot spare, and there the sky goes straight to the screen already tone mapped).

import { BackSide, CustomBlending, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, SphereGeometry } from 'three';
import { AERIAL_GLSL, sceneUniforms } from '../rendering/sceneUniforms.ts';
import { CLOUD_GLSL } from '../rendering/clouds.ts';
import { SKY_GLOW, glslRgb } from './artStyle.ts';

export function createSkyGlow(): Mesh<SphereGeometry, ShaderMaterial> {
  const material = new ShaderMaterial({
    name: 'SteezSkyGlow',
    uniforms: { ...sceneUniforms },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        // Centred on the camera wherever the mesh is, and on the far plane.
        vec4 p = projectionMatrix * viewMatrix * vec4(cameraPosition + position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      ${AERIAL_GLSL}
      uniform vec3 uCloudSun;
      uniform vec3 uCloudShade;
      uniform float uCloudTime;
      ${CLOUD_GLSL}
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        vec3 sky = texture2D(uSky, stzSkyUv(normalize(vec3(dir.x, max(dir.y, 0.0), dir.z)))).rgb * uSkyScale;
        float above = smoothstep(-0.08, 0.0, dir.y);
        float l = dot(sky, vec3(0.2126, 0.7152, 0.0722));
        // Overhead: towards a deeper, more saturated blue of the same brightness, away from the sun.
        float deepen = ${SKY_GLOW.zenithDeepen.toFixed(3)} * smoothstep(0.12, 0.75, dir.y) * (1.0 - smoothstep(0.6, 0.95, dot(dir, uAerialSun)));
        vec3 deep = vec3(0.24, 0.56, 1.75) * l;
        // The glow is mostly the sky's brightness in the sun's warm colour, a little of its own blue.
        vec3 glow = (sky * 0.35 + l * 0.65) * ${glslRgb(SKY_GLOW.warm)} * stzSunGlow(dot(dir, uAerialSun)) * above;
        // The cloud deck over all of it (premultiplied): out = cloud + (glow + deep blue + sky behind) * (1 - cover).
        vec4 cloud = stzClouds(dir, uAerialSun);
        // Distant cloud takes the haze of the sky behind it, as the far ridges do.
        float far = 1.0 - smoothstep(0.03, 0.3, dir.y);
        cloud.rgb = mix(cloud.rgb, sky * cloud.a * 1.15, far * 0.55);
        float keep = (1.0 - deepen) * (1.0 - cloud.a);
        gl_FragColor = vec4(cloud.rgb + (glow + deep * deepen) * (1.0 - cloud.a), 1.0 - keep);
      }
    `,
    side: BackSide,
    depthWrite: false,
    depthTest: true,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
    toneMapped: false,
    fog: false,
  });
  const mesh = new Mesh(new SphereGeometry(1000, 32, 16), material);
  mesh.name = 'sky-glow';
  // After every opaque thing at render order 0, so the depth test leaves only the sky to shade.
  mesh.renderOrder = 100;
  mesh.frustumCulled = false;
  return mesh;
}

// The base Earth (NASA Blue Marble day map, Black Marble city lights), its
// atmosphere rim, and the background: stars in space, blue sky near the ground.
// Everything is in kilometres, Earth-centred (see geo.ts for the axes).

import * as THREE from 'three';
import { EARTH_RADIUS_KM } from './geo.ts';
import { mulberry32 } from '../core/rng.ts';

export const ATMOSPHERE_KM = 110;

/** Uniform objects shared by the base globe and the tile layer (same references). */
export interface SharedUniforms {
  readonly uSun: { value: THREE.Vector3 };
  readonly uDay: { value: THREE.Texture | null };
  readonly uNight: { value: THREE.Texture | null };
  /** Vertical exaggeration of relief (1 = true scale). */
  readonly uExag: { value: number };
  /** 0..1 aerial perspective strength. */
  readonly uHaze: { value: number };
  /** Distance over which haze builds, km. */
  readonly uHazeScale: { value: number };
  readonly uHazeColor: { value: THREE.Color };
  /** 0..1: blue limb haze, for views from orbit only. */
  readonly uLimb: { value: number };
  /** Sun glint strength on water: a flat-sphere highlight reads as snow when seen up close. */
  readonly uGlint: { value: number };
}

export function createSharedUniforms(): SharedUniforms {
  return {
    uSun: { value: new THREE.Vector3(0.4, 0.5, 0.8).normalize() },
    uDay: { value: null },
    uNight: { value: null },
    uExag: { value: 1 },
    uHaze: { value: 0 },
    uHazeScale: { value: 200 },
    uLimb: { value: 1 },
    uGlint: { value: 1 },
    uHazeColor: { value: new THREE.Color(0.7, 0.79, 0.9) },
  };
}

/** GLSL shared by the globe and tiles: day/night, ocean glint, limb haze. */
export const SURFACE_GLSL = /* glsl */ `
uniform vec3 uSun;
uniform sampler2D uNight;
uniform float uHaze;
uniform float uHazeScale;
uniform float uLimb;
uniform float uGlint;
uniform vec3 uHazeColor;

// Day-side factor for a surface normal: a soft terminator.
float dayFactor(vec3 up) {
  return smoothstep(-0.12, 0.28, dot(up, uSun));
}

// Blue Marble bathymetry is strongly blue; use that as an ocean mask for the glint.
float waterMask(vec3 albedo) {
  return smoothstep(0.035, 0.1, albedo.b - max(albedo.r, albedo.g));
}

vec3 shadeSurface(vec3 albedo, vec3 up, vec3 normal, vec3 world, float water, vec2 baseUv) {
  float day = dayFactor(up);
  float lambert = max(dot(normal, uSun), 0.0);
  float flatL = max(dot(up, uSun), 0.0);
  // Mostly the imagery's own (baked) light, with the relief shading on top.
  float relief = clamp((lambert + 0.12) / (flatL + 0.12), 0.5, 1.45);
  vec3 col = albedo * mix(0.025, 1.0, day) * mix(1.0, relief, 0.55 * day);
  vec3 view = normalize(cameraPosition - world);
  vec3 h = normalize(uSun + view);
  float glint = pow(max(dot(normal, h), 0.0), 90.0) * 0.55 + pow(max(dot(normal, h), 0.0), 12.0) * 0.05;
  col += vec3(1.0, 0.93, 0.82) * glint * water * day * uGlint;
  // City lights on the night side.
  float lights = smoothstep(0.32, 0.9, texture2D(uNight, baseUv).r);
  col += vec3(1.0, 0.72, 0.42) * lights * lights * (1.0 - day) * 0.85;
  // Thin blue haze toward the limb, stronger on the day side.
  float limb = 1.0 - max(dot(up, view), 0.0);
  // (Only from orbit: near the ground every view is grazing, and this would turn the land blue.)
  col = mix(col, vec3(0.32, 0.55, 0.95) * (0.15 + 0.85 * day), pow(limb, 4.0) * 0.55 * uLimb);
  // Aerial perspective near the ground.
  float dist = length(world - cameraPosition);
  float haze = uHaze * (1.0 - exp(-dist / uHazeScale));
  col = mix(col, uHazeColor * (0.12 + 0.88 * day), haze);
  return col;
}
`;

function sphereGeometry(radius: number, lonSegments: number, latSegments: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= latSegments; j++) {
    const lat = 90 - (180 * j) / latSegments;
    const la = (lat * Math.PI) / 180;
    for (let i = 0; i <= lonSegments; i++) {
      const lon = -180 + (360 * i) / lonSegments;
      const lo = (lon * Math.PI) / 180;
      positions.push(radius * Math.cos(la) * Math.sin(lo), radius * Math.sin(la), radius * Math.cos(la) * Math.cos(lo));
      uvs.push(i / lonSegments, (lat + 90) / 180);
    }
  }
  const row = lonSegments + 1;
  for (let j = 0; j < latSegments; j++) {
    for (let i = 0; i < lonSegments; i++) {
      const a = j * row + i;
      const b = a + row;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

export function createEarth(shared: SharedUniforms): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: { ...shared },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDay;
      varying vec3 vWorld;
      varying vec2 vUv;
      ${SURFACE_GLSL}
      void main() {
        vec3 up = normalize(vWorld);
        vec3 albedo = texture2D(uDay, vUv).rgb;
        vec3 col = shadeSurface(albedo, up, up, vWorld, waterMask(albedo), vUv);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(sphereGeometry(EARTH_RADIUS_KM, 256, 128), material);
  mesh.name = 'earth';
  mesh.renderOrder = 0;
  return mesh;
}

/** Back-face shell whose brightness follows how close each view ray passes to the surface. */
export function createAtmosphere(shared: SharedUniforms): { mesh: THREE.Mesh; strength: { value: number } } {
  const strength = { value: 1 };
  const outer = EARTH_RADIUS_KM + ATMOSPHERE_KM;
  const material = new THREE.ShaderMaterial({
    uniforms: { uSun: shared.uSun, uStrength: strength },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun;
      uniform float uStrength;
      varying vec3 vWorld;
      const float R = ${EARTH_RADIUS_KM.toFixed(4)};
      const float RA = ${outer.toFixed(4)};
      void main() {
        vec3 rd = normalize(vWorld - cameraPosition);
        float tc = max(-dot(cameraPosition, rd), 0.0);
        vec3 pc = cameraPosition + rd * tc;
        float p = length(pc);
        float h = clamp((p - R) / (RA - R), 0.0, 1.0);
        float glow = pow(1.0 - h, 2.4);
        float lit = smoothstep(-0.3, 0.45, dot(pc / max(p, 1.0), uSun));
        vec3 deep = vec3(0.16, 0.36, 0.95);
        vec3 bright = vec3(0.55, 0.78, 1.0);
        vec3 col = mix(deep, bright, glow) * glow * (0.12 + 0.88 * lit);
        gl_FragColor = vec4(col * uStrength * 1.25, 1.0);
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(outer, 160, 80), material);
  mesh.name = 'atmosphere';
  mesh.renderOrder = 2;
  return { mesh, strength };
}

/**
 * Background drawn before the Earth with a rotation-only camera: a star field
 * and, near the ground, a sky gradient that fades the stars out.
 */
export class Background {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
  private readonly sky: THREE.Mesh;
  private readonly skyUniforms = {
    uInvProj: { value: new THREE.Matrix4() },
    uCamRot: { value: new THREE.Matrix4() },
    uUp: { value: new THREE.Vector3(0, 1, 0) },
    uSun: { value: new THREE.Vector3() },
    uAmount: { value: 0 },
    uHorizonDip: { value: 0 },
  };
  private readonly starUniforms = { uFade: { value: 1 }, uPixelRatio: { value: 1 } };

  constructor(shared: SharedUniforms) {
    this.skyUniforms.uSun = shared.uSun;
    this.scene.add(this.createStars());
    this.sky = this.createSky();
    this.scene.add(this.sky);
  }

  private createStars(): THREE.Points {
    const rng = mulberry32(20261207);
    const count = 4200;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const size = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      // Uniform on the sphere, with a gentle thickening toward one great circle.
      let x = rng() * 2 - 1;
      let y = rng() * 2 - 1;
      let z = rng() * 2 - 1;
      if (rng() < 0.35) y *= 0.18;
      const l = Math.hypot(x, y, z) || 1;
      x /= l;
      y /= l;
      z /= l;
      // Tilt the band away from the equator.
      const t = 1.05;
      const yy = y * Math.cos(t) - z * Math.sin(t);
      const zz = y * Math.sin(t) + z * Math.cos(t);
      pos.set([x * 900, yy * 900, zz * 900], i * 3);
      // Magnitude-like distribution: most stars faint, a few bright.
      const m = rng() ** 3.2;
      size[i] = 0.7 + m * 2.4;
      const temp = rng();
      const tint = temp < 0.15 ? [1.0, 0.82, 0.66] : temp > 0.8 ? [0.72, 0.82, 1.0] : [1.0, 0.97, 0.94];
      const b = 0.25 + m * 0.75;
      col.set([tint[0]! * b, tint[1]! * b, tint[2]! * b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    const m = new THREE.ShaderMaterial({
      uniforms: this.starUniforms,
      vertexShader: /* glsl */ `
        attribute float size;
        attribute vec3 color;
        uniform float uPixelRatio;
        varying vec3 vColor;
        void main() {
          vColor = color;
          gl_PointSize = size * uPixelRatio;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uFade;
        varying vec3 vColor;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(d));
          gl_FragColor = vec4(vColor * a * uFade, 1.0);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    const points = new THREE.Points(g, m);
    points.frustumCulled = false;
    return points;
  }

  private createSky(): THREE.Mesh {
    const m = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vNdc;
        void main() {
          vNdc = position.xy;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform mat4 uInvProj;
        uniform mat4 uCamRot;
        uniform vec3 uUp;
        uniform vec3 uSun;
        uniform float uAmount;
        uniform float uHorizonDip;
        varying vec2 vNdc;
        void main() {
          vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
          vec3 dir = normalize((uCamRot * vec4(normalize(v.xyz / v.w), 0.0)).xyz);
          float e = dot(dir, uUp) + uHorizonDip;
          float sunUp = smoothstep(-0.15, 0.25, dot(uUp, uSun));
          vec3 zenith = vec3(0.09, 0.22, 0.52);
          vec3 horizon = vec3(0.62, 0.74, 0.9);
          float k = pow(clamp(1.0 - max(e, 0.0), 0.0, 1.0), 5.0);
          vec3 col = mix(zenith, horizon, k);
          float s = max(dot(dir, uSun), 0.0);
          col += vec3(1.0, 0.9, 0.75) * (pow(s, 600.0) * 3.0 + pow(s, 12.0) * 0.12);
          col *= 0.08 + 0.92 * sunUp;
          gl_FragColor = vec4(col, uAmount);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    return mesh;
  }

  /** Follows the main camera's orientation; `skyAmount` 0 is space, 1 is full daylight sky. */
  update(main: THREE.PerspectiveCamera, skyAmount: number, pixelRatio: number): void {
    this.camera.fov = main.fov;
    this.camera.aspect = main.aspect;
    this.camera.updateProjectionMatrix();
    this.camera.quaternion.copy(main.quaternion);
    this.camera.updateMatrixWorld();
    this.skyUniforms.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    this.skyUniforms.uCamRot.value.extractRotation(this.camera.matrixWorld);
    this.skyUniforms.uUp.value.copy(main.position).normalize();
    const d = main.position.length();
    this.skyUniforms.uHorizonDip.value = Math.sin(Math.acos(Math.min(1, EARTH_RADIUS_KM / d)));
    this.skyUniforms.uAmount.value = skyAmount;
    this.sky.visible = skyAmount > 0.001;
    this.starUniforms.uFade.value = 1 - skyAmount;
    this.starUniforms.uPixelRatio.value = pixelRatio;
  }
}

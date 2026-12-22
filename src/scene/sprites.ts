import * as THREE from 'three';
import { random, type Uniform, type Uniforms } from './util';

function quads(count: number, seed: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const rand = random(seed);
  geometry.setAttribute('aRandom', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count * 4 }, rand), 4));
  geometry.setAttribute(
    'aRank',
    new THREE.InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => (i + 0.5) / count), 1),
  );
  geometry.instanceCount = count;
  return geometry;
}

const OUTPUT = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`;

export type Puffs = {
  mesh: THREE.Mesh;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  color: THREE.Color;
  /** 0..1, share of the puffs in use. */
  amount: Uniform<number>;
};

/** Soft round puffs that stream from a point: gas from a leak, dust under the landing ship. */
export function createPuffs(
  time: Uniform<number>,
  options: { count: number; speed: number; reach: number; size: number; spread: number; opacity: number; color: number },
): Puffs {
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color(options.color);
  const amount = { value: 0 };
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: time,
      uAmount: amount,
      uOrigin: { value: origin },
      uDirection: { value: direction },
      uColor: { value: color },
      uShape: { value: new THREE.Vector4(options.speed, options.reach, options.size, options.spread) },
      uOpacity: { value: options.opacity },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aRandom; attribute float aRank;
      uniform float uTime, uAmount, uOpacity; uniform vec3 uOrigin, uDirection; uniform vec4 uShape;
      varying vec2 vUv; varying float vAlpha;
      void main() {
        float life = fract(uTime * uShape.x * (0.7 + 0.6 * aRandom.w) + aRandom.x);
        float go = 1.0 - pow(1.0 - life, 2.0);
        vec3 sideways = normalize(aRandom.xyz - 0.5 + 1e-3) * uShape.w;
        vec3 centre = uOrigin + (uDirection + sideways) * go * uShape.y;
        centre.y = max(centre.y, 0.12);
        float size = uShape.z * (0.15 + 1.2 * go);
        vec4 mv = viewMatrix * vec4(centre, 1.0);
        mv.xy += position.xy * size;
        vUv = position.xy;
        vAlpha = uOpacity * smoothstep(0.0, 0.08, life) * (1.0 - life) * (1.0 - life) * step(aRank, uAmount);
        gl_Position = projectionMatrix * mv;
        if (aRank > uAmount) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec2 vUv; varying float vAlpha;
      void main() {
        float a = smoothstep(1.0, 0.0, length(vUv)) * vAlpha;
        gl_FragColor = vec4(uColor, a);
        ${OUTPUT}
      }`,
  });
  const mesh = new THREE.Mesh(quads(options.count, 5), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  return { mesh, origin, direction, color, amount };
}

/** Wind-blown dust around the dome: fine streaks and a few large veils, all moved by the graphics card. */
export function createStormDust(uniforms: Uniforms): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aRandom; attribute float aRank;
      uniform float uWind, uStorm; varying vec2 vUv; varying float vAlpha, vVeil, vHeight;
      void main() {
        vVeil = step(aRank, 0.05);
        float speed = mix(0.7 + aRandom.w * 0.7, 0.35 + aRandom.w * 0.2, vVeil);
        vec3 wind = normalize(vec3(1.0, 0.02, 0.28));
        vec3 c = vec3(fract(aRandom.x + uWind * speed * 0.35) * 44.0 - 22.0,
                      0.15 + aRandom.y * aRandom.y * mix(9.0, 16.0, vVeil),
                      aRandom.z * 34.0 - 19.0);
        c.z += c.x * 0.28;
        c.y += sin(uWind * 1.3 + aRandom.z * 40.0) * 0.25;
        float outside = smoothstep(6.3, 7.4, length(c));
        float ends = smoothstep(0.0, 0.12, fract(aRandom.x + uWind * speed * 0.35))
                   * (1.0 - smoothstep(0.88, 1.0, fract(aRandom.x + uWind * speed * 0.35)));
        vec4 mv = viewMatrix * vec4(c, 1.0);
        vec2 along = normalize((viewMatrix * vec4(wind, 0.0)).xy);
        vec2 across = vec2(-along.y, along.x);
        vec2 size = mix(vec2(0.1 + 0.35 * aRandom.w, 0.012 + 0.012 * aRandom.y), vec2(6.5, 2.4), vVeil);
        vec2 offset = along * position.x * size.x + across * position.y * size.y;
        mv.xy += offset;
        vHeight = c.y + (transpose(mat3(viewMatrix)) * vec3(offset, 0.0)).y;
        vUv = position.xy;
        vAlpha = outside * ends * mix(0.75, 0.2, vVeil) * smoothstep(0.0, 1.0, uStorm);
        gl_Position = projectionMatrix * mv;
        if (uStorm < 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uDust; uniform sampler2D uNoise; varying vec2 vUv; varying float vAlpha, vVeil, vHeight;
      void main() {
        float a = smoothstep(1.0, 0.0, length(vUv)) * vAlpha;
        a *= mix(1.0, texture2D(uNoise, vUv * vec2(0.18, 0.1) + vAlpha).r * 1.5 * smoothstep(0.0, 2.2, vHeight), vVeil);
        gl_FragColor = vec4(uDust * mix(1.35, 1.0, vVeil), a);
        ${OUTPUT}
      }`,
  });
  const mesh = new THREE.Mesh(quads(900, 21), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9;
  return mesh;
}

export const SPRITE_OUTPUT = OUTPUT;

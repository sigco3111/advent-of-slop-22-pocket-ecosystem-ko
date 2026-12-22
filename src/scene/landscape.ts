import * as THREE from 'three';
import { BUMP, glsl, patch, random, smooth, type Uniform, type Uniforms } from './util';

const wave = (x: number, z: number) =>
  Math.sin(x * 0.31 + 1.7) * Math.cos(z * 0.27 - 0.4) + 0.5 * Math.sin(x * 0.67 - z * 0.53 + 2.1) + 0.25 * Math.sin(z * 1.3 + x * 0.9);

/** Flat around the dome, low dunes beyond, mesas on the horizon. */
function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const a = Math.atan2(z, x);
  const dunes = wave(x, z) * 0.32 * smooth(9.5, 20, r) + wave(x * 0.3, z * 0.3) * 1.1 * smooth(18, 45, r);
  // Long flat-topped ridges with a worn slope below the cliff.
  const ridge = 0.5 + 0.5 * Math.sin(a * 2 + 1.1) * Math.cos(a * 3 - 0.7) + 0.06 * Math.sin(a * 11);
  const mesas = smooth(0.42, 0.6, ridge) * 0.72 + smooth(0.56, 0.6, ridge) * 0.28;
  return dunes + mesas * 6.5 * smooth(60, 84, r + 5 * Math.sin(a * 9));
}

export function createLandscape(noise: Uniform<THREE.Texture>, sky: Uniforms): THREE.Group {
  const group = new THREE.Group();

  const segments = 160;
  const rings = 64;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const r = 5 + 145 * (i / rings) ** 2.4;
    for (let j = 0; j <= segments; j++) {
      const a = (j / segments) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      positions.push(x, groundHeight(x, z), z);
      if (i < rings && j < segments) {
        const k = i * (segments + 1) + j;
        indices.push(k, k + 1, k + segments + 1, k + 1, k + segments + 2, k + segments + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const ground = new THREE.Mesh(
    geometry,
    patch(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), { uNoise: noise }, {
      key: 'ground',
      vertexHead: 'varying vec3 vW;',
      vertex: 'vW = transformed;',
      fragmentHead: `varying vec3 vW; uniform sampler2D uNoise;\n${BUMP}`,
      color: /* glsl */ `
        vec4 nBig = texture2D(uNoise, vW.xz * 0.021);
        vec4 nMid = texture2D(uNoise, vW.xz * 0.09 + 0.3);
        vec4 nFine = texture2D(uNoise, vW.xz * 0.47);
        vec3 rust = mix(${glsl(0x80492c)}, ${glsl(0xad7148)}, smoothstep(0.25, 0.75, nBig.r * 0.6 + nMid.r * 0.4));
        rust = mix(rust, ${glsl(0x5a3324)}, smoothstep(0.55, 0.85, nMid.a) * 0.32);
        rust *= 0.78 + 0.44 * nFine.g;
        float reach = length(vW.xz);
        // Trodden, slightly paler ground around the dome, and its contact shadow.
        rust = mix(rust * 1.12 + 0.012, rust, smoothstep(7.0, 10.5, reach + nMid.r * 2.0));
        rust *= mix(0.45, 1.0, smoothstep(6.0, 7.1, reach));
        diffuseColor.rgb = rust;`,
      normal: /* glsl */ `
        float near = 1.0 - smoothstep(14.0, 34.0, length(vW.xz));
        normal = bump(-vViewPosition, normal, (texture2D(uNoise, vW.xz * 0.12).r * 0.35
          + texture2D(uNoise, vW.xz * 0.5).g * 0.05) * near);`,
    }),
  );
  ground.receiveShadow = true;
  group.add(ground);

  const rand = random(8);
  const rockGeometry = new THREE.IcosahedronGeometry(1, 1);
  const p = rockGeometry.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    v.multiplyScalar(0.78 + 0.34 * Math.abs(Math.sin(v.x * 3.1 + 1) * Math.cos(v.y * 2.7) + 0.4 * Math.sin(v.z * 5.3)));
    p.setXYZ(i, v.x, v.y * 0.72, v.z);
  }
  rockGeometry.computeVertexNormals();
  const rocks = new THREE.InstancedMesh(rockGeometry, new THREE.MeshStandardMaterial({ roughness: 0.95 }), 240);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const color = new THREE.Color();
  for (let i = 0; i < rocks.count; i++) {
    const a = rand() * Math.PI * 2;
    // The panel field and the airlock path stay clear.
    const clear = a > 0.3 && a < 3.1 ? 11.5 : 7.6;
    const r = clear + 32 * rand() ** 1.7;
    const size = (0.05 + 0.5 * rand() ** 5) * (1 + r * 0.03);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    q.setFromEuler(new THREE.Euler(rand() * 0.6, rand() * 6.3, rand() * 0.6));
    m.compose(new THREE.Vector3(x, groundHeight(x, z) + size * 0.15, z), q, new THREE.Vector3(size * (0.8 + rand() * 0.7), size, size));
    rocks.setMatrixAt(i, m);
    rocks.setColorAt(i, color.set(0x7a4430).multiplyScalar(0.65 + rand() * 0.6));
  }
  rocks.castShadow = rocks.receiveShadow = true;
  rocks.computeBoundingSphere();
  group.add(rocks);

  const skyMesh = new THREE.Mesh(
    new THREE.SphereGeometry(170, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: sky,
      vertexShader: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform vec3 uHorizon, uZenith, uSunDirection, uSunColor; uniform float uStorm; varying vec3 vD;
        void main() {
          vec3 d = normalize(vD);
          vec3 c = mix(uHorizon, uZenith, smoothstep(0.0, 0.5, d.y));
          float s = max(dot(d, uSunDirection), 0.0);
          c += uSunColor * (0.25 * pow(s, 12.0) + 2.0 * smoothstep(0.9994, 0.9998, s)) * (1.0 - uStorm);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  skyMesh.renderOrder = -1;
  group.add(skyMesh);
  return group;
}

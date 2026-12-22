import * as THREE from 'three';

export const DOME_RADIUS = 6;
export const WALL_INNER = 5.55;
export const WALL_OUTER = 6.15;
export const WALL_HEIGHT = 0.6;
export const BED_COUNT = 6;
export const BED_INNER = 1.95;
export const BED_OUTER = 4.55;
export const BED_HEIGHT = 0.36;
export const LAMP_HEIGHT = 1.95;
/** Ground angles, radians, x = cos, z = sin. The default camera stands at +z. */
export const AIRLOCK_ANGLE = 0.85;

export type Uniform<T> = { value: T };
export type Uniforms = Record<string, Uniform<unknown>>;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent approach to a target. */
export const damp = (from: number, to: number, rate: number, dt: number) => lerp(to, from, Math.exp(-rate * dt));

/** Small seeded generator: the scene looks the same on every visit. */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A colour as a GLSL literal, in the linear space that shaders work in. */
export function glsl(hex: number): string {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

/** Four channels of tiling noise, computed once: cheap to sample, no downloads. */
export function noiseTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let channel = 0; channel < 4; channel++) {
    const rand = random(channel * 97 + 11);
    const field = new Float32Array(size * size);
    const base = channel === 1 ? 16 : 4;
    let amplitude = 1;
    for (let octave = 0; octave < 5; octave++) {
      const cells = base << octave;
      if (cells > size / 2) break;
      const lattice = Float32Array.from({ length: cells * cells }, rand);
      for (let y = 0; y < size; y++) {
        const gy = (y / size) * cells;
        const y0 = Math.floor(gy);
        const fy = gy - y0;
        const sy = fy * fy * (3 - 2 * fy);
        const y1 = (y0 + 1) % cells;
        for (let x = 0; x < size; x++) {
          const gx = (x / size) * cells;
          const x0 = Math.floor(gx);
          const fx = gx - x0;
          const sx = fx * fx * (3 - 2 * fx);
          const x1 = (x0 + 1) % cells;
          const top = lerp(lattice[y0 * cells + x0]!, lattice[y0 * cells + x1]!, sx);
          const bottom = lerp(lattice[y1 * cells + x0]!, lattice[y1 * cells + x1]!, sx);
          field[y * size + x]! += amplitude * lerp(top, bottom, sy);
        }
      }
      amplitude *= 0.55;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const v of field) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    for (let i = 0; i < field.length; i++) data[i * 4 + channel] = ((field[i]! - min) / (max - min)) * 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

type Patch = {
  /** Distinguishes the compiled programs. */
  key: string;
  vertexHead?: string;
  /** Runs after `transformed` is set. */
  vertex?: string;
  fragmentHead?: string;
  /** May change diffuseColor. */
  color?: string;
  /** May change roughnessFactor. */
  roughness?: string;
  /** May change normal (view space). */
  normal?: string;
  /** May add to totalEmissiveRadiance. */
  emissive?: string;
};

export const BUMP = /* glsl */ `
vec3 bump(vec3 p, vec3 n, float h) {
  vec3 dx = dFdx(p), dy = dFdy(p);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1);
  vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - g);
}`;

/** Adds shader code to a built-in material. Fails when three.js no longer has the expected hook. */
export function patch<M extends THREE.Material>(material: M, uniforms: Uniforms, code: Patch): M {
  const after = (source: string, include: string, extra: string | undefined) => {
    if (!extra) return source;
    const hook = `#include <${include}>`;
    if (!source.includes(hook)) throw new Error(`Scene shader "${code.key}": three.js has no hook ${hook}`);
    return source.replace(hook, `${hook}\n${extra}`);
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = after(shader.vertexShader, 'common', code.vertexHead);
    shader.vertexShader = after(shader.vertexShader, 'begin_vertex', code.vertex);
    let f = shader.fragmentShader;
    f = after(f, 'common', code.fragmentHead);
    f = after(f, 'color_fragment', code.color);
    f = after(f, 'roughnessmap_fragment', code.roughness);
    f = after(f, 'normal_fragment_maps', code.normal);
    f = after(f, 'emissivemap_fragment', code.emissive);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => code.key;
  return material;
}

/** Paints a whole geometry in one colour, so that many parts can share one draw call. */
export function paint(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const plain = geometry.index ? geometry.toNonIndexed() : geometry;
  const c = new THREE.Color(hex);
  const count = plain.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([c.r, c.g, c.b], i * 3);
  plain.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return plain;
}

export function disposeTree(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.InstancedMesh) node.dispose();
    if (node instanceof THREE.Mesh || node instanceof THREE.Points) {
      node.geometry.dispose();
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) (m as THREE.Material).dispose();
      node.customDepthMaterial?.dispose();
    }
  });
}

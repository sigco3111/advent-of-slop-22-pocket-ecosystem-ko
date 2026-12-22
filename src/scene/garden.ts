import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SPRITE_OUTPUT } from './sprites';
import {
  BED_COUNT, BED_HEIGHT, BED_INNER, BED_OUTER, BUMP, LAMP_HEIGHT, WALL_INNER, glsl, paint, patch, random, type Uniform, type Uniforms,
} from './util';

const AISLE = 0.36; // half width
const SECTOR = (Math.PI * 2) / BED_COUNT;

/** Bed k lies between the aisles at k and k + 1 sectors; aisles run straight, so the ends of a bed depend on the radius. */
const bedStart = (k: number, r: number, inset: number) => k * SECTOR + Math.asin((AISLE + inset) / r);
const bedEnd = (k: number, r: number, inset: number) => (k + 1) * SECTOR - Math.asin((AISLE + inset) / r);
export const bedMiddle = (k: number) => (k + 0.5) * SECTOR;

const LAMPS_GLSL = /* glsl */ `
uniform float uBeds[${BED_COUNT}]; uniform vec3 uLampColor;
float bedLamp(float angle) {
  int k = int(mod(floor(angle / ${SECTOR.toFixed(6)}), ${BED_COUNT.toFixed(1)}));
  return uBeds[k];
}`;

type Leaf = { base: THREE.Vector3; out: THREE.Vector3; length: number; width: number; bendBase: number; bendTip: number; color: number };

/** Builds one plant from folded leaf blades, thin stems and small blobs. */
class PlantBuilder {
  private position: number[] = [];
  private normal: number[] = [];
  private color: number[] = [];
  /** x: 0 at the stem, 1 at the tip. y: 0 leaf, 1 flower or pod, 2 stem. */
  private info: number[] = [];

  private triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, bends: number[], shade: number[], hex: number, kind: number) {
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    if (n.y < 0) n.negate();
    const tint = new THREE.Color(hex);
    [a, b, c].forEach((v, i) => {
      // Lean the normals up and outward: a soft canopy instead of glittering shards.
      const soft = n.clone().multiplyScalar(0.55).add(new THREE.Vector3(v.x * 1.1, 0.5, v.z * 1.1)).normalize();
      this.position.push(v.x, v.y, v.z);
      this.normal.push(soft.x, soft.y, soft.z);
      this.color.push(tint.r * shade[i]!, tint.g * shade[i]!, tint.b * shade[i]!);
      this.info.push(bends[i]!, kind);
    });
  }

  leaf({ base, out, length, width, bendBase, bendTip, color }: Leaf) {
    const side = new THREE.Vector3(-out.z, 0, out.x).normalize().multiplyScalar(width / 2);
    const at = (t: number, lift: number) => base.clone().addScaledVector(out, length * t).add(new THREE.Vector3(0, lift, 0));
    const mid = at(0.45, 0);
    const left = at(0.42, width * 0.22).add(side);
    const right = at(0.42, width * 0.22).sub(side);
    const tip = at(1, -length * 0.16);
    const bm = (bendBase + bendTip) / 2;
    this.triangle(base, left, mid, [bendBase, bm, bm], [0.62, 1.05, 0.8], color, 0);
    this.triangle(base, mid, right, [bendBase, bm, bm], [0.62, 0.8, 1], color, 0);
    this.triangle(left, tip, mid, [bm, bendTip, bm], [1.05, 1.2, 0.8], color, 0);
    this.triangle(mid, tip, right, [bm, bendTip, bm], [0.8, 1.2, 1], color, 0);
  }

  stem(from: THREE.Vector3, to: THREE.Vector3, width: number, bend: number, color: number) {
    const side = new THREE.Vector3(to.z - from.z + 0.01, 0, -(to.x - from.x) + 0.01).normalize().multiplyScalar(width);
    this.triangle(from.clone().sub(side), from.clone().add(side), to, [0, 0, bend], [0.8, 0.8, 1], color, 2);
    this.triangle(from.clone().add(new THREE.Vector3(side.z, 0, side.x)), from.clone().sub(new THREE.Vector3(side.z, 0, side.x)), to, [0, 0, bend], [0.7, 0.7, 1], color, 2);
  }

  flower(at: THREE.Vector3, size: number, petals: number, heart: number) {
    for (let i = 0; i < 5; i++) {
      const p = (k: number, r: number, y: number) =>
        at.clone().add(new THREE.Vector3(Math.cos((k / 5) * 6.283) * r * size, y * size, Math.sin((k / 5) * 6.283) * r * size));
      this.triangle(at, p(i - 0.42, 1, 0.25), p(i + 0.42, 1, 0.25), [0.5, 0.5, 0.5], [0.9, 1, 1], petals, 1);
    }
    const up = new THREE.Vector3(0, size * 0.75, 0);
    this.triangle(at.clone().add(up), at.clone().add(new THREE.Vector3(size * 0.3, size * 0.1, 0)), at.clone().add(new THREE.Vector3(-size * 0.2, size * 0.1, size * 0.25)), [0.5, 0.5, 0.5], [1, 1, 1], heart, 1);
  }

  pod(at: THREE.Vector3, angle: number, size: number, color: number) {
    const d = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const s = new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(size * 0.24);
    const end = at.clone().addScaledVector(d, size * 0.45).add(new THREE.Vector3(0, -size, 0));
    const mid = at.clone().lerp(end, 0.5).addScaledVector(d, size * 0.2);
    this.triangle(at, mid.clone().add(s), end, [0.4, 0.4, 0.4], [1, 1.1, 0.9], color, 1);
    this.triangle(at, end, mid.clone().sub(s), [0.4, 0.4, 0.4], [1, 0.9, 1], color, 1);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 2));
    return g;
  }
}

/** A low, dense mound of compound leaves with white flowers. */
function potatoPlant(): THREE.BufferGeometry {
  const b = new PlantBuilder();
  const rand = random(3);
  const greens = [0x3f7a34, 0x34692e, 0x4c8a3b, 0x2f6030];
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4 + rand() * 0.4;
    const lean = 0.25 + 0.75 * ((i % 5) / 4);
    const height = 0.4 - 0.17 * lean + rand() * 0.04;
    const root = new THREE.Vector3(Math.cos(a) * 0.02, 0, Math.sin(a) * 0.02);
    const top = new THREE.Vector3(Math.cos(a) * 0.2 * lean, height, Math.sin(a) * 0.2 * lean);
    b.stem(root, top, 0.009, 0.5, 0x5b8a45);
    for (let j = 0; j < 4; j++) {
      const turn = a + (j === 0 ? 0 : (j - 2) * 1.25);
      const base = root.clone().lerp(top, j === 0 ? 1 : 0.62 + 0.11 * j);
      const out = new THREE.Vector3(Math.cos(turn), 0.12 + 0.25 * (1 - lean), Math.sin(turn)).normalize();
      b.leaf({ base, out, length: 0.15 + rand() * 0.05, width: 0.12, bendBase: 0.45, bendTip: 1, color: greens[(i + j) % 4]! });
    }
  }
  for (let i = 0; i < 3; i++) {
    const a = i * 2.2 + 0.5;
    b.flower(new THREE.Vector3(Math.cos(a) * 0.1, 0.42 + 0.02 * i, Math.sin(a) * 0.1), 0.042, i === 1 ? 0xd9c6ee : 0xf6f1ff, 0xf2b632);
  }
  return b.build();
}

/** Taller and upright, with broad light-green leaves in threes and hanging pods. */
function soyPlant(): THREE.BufferGeometry {
  const b = new PlantBuilder();
  const rand = random(9);
  const greens = [0x86ac3e, 0x769f38, 0x98b94a];
  const top = new THREE.Vector3(0.01, 0.62, 0);
  b.stem(new THREE.Vector3(), top, 0.013, 0.15, 0x7d8f45);
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4;
    const h = 0.14 + i * 0.056;
    const reach = 0.13 - i * 0.007;
    const joint = new THREE.Vector3(0, h, 0);
    const end = new THREE.Vector3(Math.cos(a) * reach, h + 0.075, Math.sin(a) * reach);
    b.stem(joint, end, 0.006, 0.45, 0x8da554);
    for (let j = -1; j <= 1; j++) {
      const turn = a + j * 1.35;
      const out = new THREE.Vector3(Math.cos(turn), 0.05, Math.sin(turn)).normalize();
      b.leaf({ base: end, out, length: 0.145 + rand() * 0.03, width: 0.105, bendBase: 0.45, bendTip: 1, color: greens[(i + j + 3) % 3]! });
    }
    if (i > 0 && i < 7) b.pod(joint.clone().add(new THREE.Vector3(Math.cos(a + 1) * 0.03, 0.02, Math.sin(a + 1) * 0.03)), a + 1, 0.085, 0xc6cf7a);
  }
  return b.build();
}

export type StandUniforms = { growth: Uniform<number>; health: Uniform<number>; blight: Uniform<number> };

function stand(
  geometry: THREE.BufferGeometry,
  slots: { x: number; z: number; share: number }[],
  own: StandUniforms,
  share: Uniform<number>,
  wantsBelow: boolean,
  shared: Uniforms,
  name: string,
): THREE.InstancedMesh {
  const uniforms: Uniforms = { ...shared, uGrowth: own.growth, uHealth: own.health, uBlight: own.blight, uShare: share };
  const vertexHead = /* glsl */ `
    attribute vec2 aInfo; attribute vec4 aPlant;
    uniform float uGrowth, uHealth, uBlight, uShare, uTime, uSway;
    varying vec3 vLocal; varying float vHealth, vKind, vRandom, vAngle;`;
  const vertex = /* glsl */ `
    vKind = aInfo.y; vRandom = aPlant.y; vAngle = aPlant.z; vLocal = position;
    vHealth = clamp(uHealth + (aPlant.y - 0.5) * 0.5 * (1.0 - uHealth) * smoothstep(0.02, 0.3, uHealth), 0.0, 1.0);
    float present = ${wantsBelow ? 'smoothstep(-0.006, 0.02, uShare * 1.026 - aPlant.x - 0.006)' : 'smoothstep(-0.006, 0.02, aPlant.x - uShare * 1.026 + 0.022)'};
    float g = clamp(uGrowth * (0.86 + 0.28 * aPlant.w), 0.0, 1.0);
    if (aInfo.y > 0.5 && aInfo.y < 1.5) transformed = mix(vec3(0.0, 0.08, 0.0), transformed, step(0.5, aPlant.y) * smoothstep(0.55, 0.8, g) * smoothstep(0.35, 0.75, vHealth) * (1.0 - smoothstep(0.1, 0.5, uBlight)));
    float droop = (1.0 - smoothstep(0.1, 0.85, vHealth)) * (0.75 + 0.4 * aPlant.w);
    float bend = aInfo.x;
    transformed.y *= 1.0 - 0.6 * droop;
    transformed.y = max(transformed.y - droop * bend * bend * 0.24, 0.012);
    transformed.xz *= 1.0 + 0.18 * droop * bend;
    transformed.xz += uSway * bend * 0.012 * vec2(sin(uTime * 0.9 + aPlant.y * 20.0), cos(uTime * 0.7 + aPlant.w * 20.0));
    transformed *= present * (0.14 + 0.98 * pow(g, 0.7));`;
  const material = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, side: THREE.DoubleSide }), uniforms, {
    key: `plant-${name}`,
    vertexHead,
    vertex,
    fragmentHead: `varying vec3 vLocal; varying float vHealth, vKind, vRandom, vAngle; uniform float uBlight; uniform sampler2D uNoise;\n${LAMPS_GLSL}`,
    color: /* glsl */ `
      if (vKind < 0.5 || vKind > 1.5) {
        vec3 leaf = diffuseColor.rgb * (0.85 + 0.35 * vRandom);
        float light = dot(leaf, vec3(0.3, 0.6, 0.1));
        vec3 yellow = ${glsl(0xb79a3c)} * (0.35 + light * 2.9) * (0.8 + 0.4 * vRandom);
        vec3 brown = ${glsl(0x6b4a2a)} * (0.45 + light * 3.0);
        leaf = mix(yellow, leaf, smoothstep(0.3, 0.92, vHealth));
        leaf = mix(brown, leaf, smoothstep(0.05, 0.36, vHealth));
        // Late blight: brown lesions with a pale yellow rim, on some plants first, then on most.
        float ill = clamp(uBlight * 1.9 - vRandom, 0.0, 1.0) * step(0.001, uBlight);
        vec2 skin = vLocal.xz * 3.6 + vLocal.y * 2.6 + vRandom * 7.0;
        float spot = texture2D(uNoise, skin).r * 0.65 + texture2D(uNoise, skin * 2.1 + 0.4).a * 0.35;
        float cut = mix(0.8, 0.49, ill) - 0.2 * smoothstep(0.93, 1.0, vRandom) * uBlight;
        leaf = mix(leaf, ${glsl(0xc9b04a)} * 0.85, smoothstep(cut - 0.1, cut, spot) * ill * 0.85);
        leaf = mix(leaf, ${glsl(0x3a2114)}, smoothstep(cut, cut + 0.05, spot) * smoothstep(0.0, 0.2, ill));
        diffuseColor.rgb = leaf;
      }`,
    emissive: /* glsl */ `
      totalEmissiveRadiance += diffuseColor.rgb * uLampColor * bedLamp(vAngle) * (0.25 + 0.85 * smoothstep(0.0, 0.5, vLocal.y));`,
  });

  // Each species counts from its own end, so that only the plants in use are drawn.
  const sorted = [...slots].sort((a, b) => (wantsBelow ? a.share - b.share : b.share - a.share));
  const mesh = new THREE.InstancedMesh(geometry, material, sorted.length);
  const rand = random(wantsBelow ? 31 : 32);
  const plant = new Float32Array(sorted.length * 4);
  const matrix = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  sorted.forEach((slot, i) => {
    q.setFromAxisAngle(up, rand() * 6.283);
    const size = 1.05 + rand() * 0.25;
    matrix.compose(new THREE.Vector3(slot.x, BED_HEIGHT + 0.03, slot.z), q, new THREE.Vector3(size, size * (0.9 + rand() * 0.2), size));
    mesh.setMatrixAt(i, matrix);
    let angle = Math.atan2(slot.z, slot.x);
    if (angle < 0) angle += Math.PI * 2;
    plant.set([slot.share, rand(), angle, rand()], i * 4);
  });
  geometry.setAttribute('aPlant', new THREE.InstancedBufferAttribute(plant, 4));
  mesh.customDepthMaterial = patch(new THREE.MeshDepthMaterial({ side: THREE.DoubleSide }), uniforms, { key: `plant-depth-${name}`, vertexHead, vertex });
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** An arc of a box: lamp housings and bed kerbs follow the curve of the dome. */
function arcBox(r: number, from: number, to: number, y: number, width: number, height: number, steps: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    const [x, z] = [Math.cos(a) * (r + width / 2), Math.sin(a) * (r + width / 2)];
    if (i === 0) shape.moveTo(x, z);
    else shape.lineTo(x, z);
  }
  for (let i = steps; i >= 0; i--) {
    const a = from + ((to - from) * i) / steps;
    shape.lineTo(Math.cos(a) * (r - width / 2), Math.sin(a) * (r - width / 2));
  }
  return new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, y + height, 0);
}

function bedShape(k: number, inset: number): THREE.Shape {
  const shape = new THREE.Shape();
  const steps = 14;
  const [r0, r1] = [BED_INNER + inset, BED_OUTER - inset];
  for (let i = 0; i <= steps; i++) {
    const a = bedStart(k, r1, inset) + ((bedEnd(k, r1, inset) - bedStart(k, r1, inset)) * i) / steps;
    if (i === 0) shape.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
    else shape.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
  }
  for (let i = steps; i >= 0; i--) {
    const a = bedStart(k, r0, inset) + ((bedEnd(k, r0, inset) - bedStart(k, r0, inset)) * i) / steps;
    shape.lineTo(Math.cos(a) * r0, Math.sin(a) * r0);
  }
  return shape;
}

export type Motes = { soilCO2: Uniform<number>; wallCO2: Uniform<number>; cropO2: Uniform<number>; soilO2: Uniform<number> };
export type Garden = { group: THREE.Group; setShare(share: number): void };

export function createGarden(
  own: { potato: StandUniforms; soy: StandUniforms; share: Uniform<number>; richness: Uniform<number>; beds: Uniform<number[]>; lampColor: Uniform<THREE.Color>; motes: Motes },
  shared: { time: Uniform<number>; noise: Uniform<THREE.Texture>; sway: Uniform<number>; pixels: Uniform<number> },
): Garden {
  const group = new THREE.Group();
  const lampUniforms: Uniforms = { uBeds: own.beds, uLampColor: own.lampColor };
  const plantUniforms: Uniforms = { ...lampUniforms, uTime: shared.time, uNoise: shared.noise, uSway: shared.sway };

  // Planters: a kerb around each bed, soil heaped inside.
  const kerbs: THREE.BufferGeometry[] = [];
  const soils: THREE.BufferGeometry[] = [];
  for (let k = 0; k < BED_COUNT; k++) {
    const shape = bedShape(k, 0);
    shape.holes.push(bedShape(k, 0.09));
    kerbs.push(
      new THREE.ExtrudeGeometry(shape, { depth: BED_HEIGHT, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2 })
        .rotateX(Math.PI / 2).translate(0, BED_HEIGHT, 0),
    );
    const nr = 14;
    const na = 26;
    const position: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= nr; i++) {
      const r = BED_INNER + 0.06 + (BED_OUTER - BED_INNER - 0.12) * (i / nr);
      for (let j = 0; j <= na; j++) {
        const a = bedStart(k, r, 0.06) + (bedEnd(k, r, 0.06) - bedStart(k, r, 0.06)) * (j / na);
        const heap = Math.min(1, 5 * Math.min(i / nr, 1 - i / nr), 8 * Math.min(j / na, 1 - j / na));
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        position.push(x, BED_HEIGHT - 0.06 + heap * (0.08 + 0.035 * Math.cos(((r - ROWS[0]!) / ROW_STEP) * Math.PI * 2) + 0.015 * Math.sin(x * 13) * Math.cos(z * 11)), z);
        if (i < nr && j < na) {
          const v = i * (na + 1) + j;
          index.push(v, v + 1, v + na + 1, v + 1, v + na + 2, v + na + 1);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    soils.push(g);
  }
  const kerb = new THREE.Mesh(mergeGeometries(kerbs), new THREE.MeshStandardMaterial({ color: 0xcbb692, roughness: 0.7 }));
  kerb.castShadow = kerb.receiveShadow = true;
  group.add(kerb);

  const soil = new THREE.Mesh(
    mergeGeometries(soils),
    patch(new THREE.MeshStandardMaterial({ roughness: 0.96, side: THREE.DoubleSide }), { ...lampUniforms, uNoise: shared.noise, uRichness: own.richness }, {
      key: 'soil',
      vertexHead: 'varying vec3 vW;',
      vertex: 'vW = transformed;',
      fragmentHead: `varying vec3 vW; uniform sampler2D uNoise; uniform float uRichness;\n${LAMPS_GLSL}\n${BUMP}`,
      color: /* glsl */ `
        vec4 s1 = texture2D(uNoise, vW.xz * 0.35);
        vec4 s2 = texture2D(uNoise, vW.xz * 1.9);
        vec3 poor = mix(${glsl(0x6d4a33)}, ${glsl(0x83583c)}, s1.r);
        vec3 rich = mix(${glsl(0x1f140e)}, ${glsl(0x3a261a)}, s1.r);
        diffuseColor.rgb = mix(poor, rich, uRichness) * (0.55 + 0.9 * s2.g);
        diffuseColor.rgb = mix(diffuseColor.rgb, ${glsl(0x8f6b3d)}, smoothstep(0.76, 0.84, s2.r) * 0.55 * uRichness);`,
      normal: 'normal = bump(-vViewPosition, normal, s2.g * 0.06 + s2.r * 0.03);',
      emissive: /* glsl */ `
        float soilAngle = mod(atan(vW.z, vW.x) + 6.2831853, 6.2831853);
        totalEmissiveRadiance += diffuseColor.rgb * uLampColor * bedLamp(soilAngle) * 0.7;`,
    }),
  );
  soil.receiveShadow = true;
  group.add(soil);

  // Plant slots in curved rows, numbered around the dome: the potato part grows from one side.
  const slots: { x: number; z: number; share: number }[] = [];
  const rand = random(12);
  for (let k = 0; k < BED_COUNT; k++) {
    for (const r of ROWS) {
      const from = bedStart(k, r, 0.24);
      const to = bedEnd(k, r, 0.24);
      const count = Math.max(1, Math.round(((to - from) * r) / 0.37));
      for (let j = 0; j <= count; j++) {
        const a = from + ((to - from) * j) / count + (rand() - 0.5) * 0.02;
        const rr = r + (rand() - 0.5) * 0.06;
        slots.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, share: a / (Math.PI * 2) });
      }
    }
  }
  slots.sort((a, b) => a.share - b.share).forEach((slot, i) => (slot.share = (i + 0.5) / slots.length));
  const potatoes = stand(potatoPlant(), slots, own.potato, own.share, true, plantUniforms, 'potato');
  const soybeans = stand(soyPlant(), slots, own.soy, own.share, false, plantUniforms, 'soy');
  group.add(potatoes, soybeans);

  // Grow lamps: two curved bars over each bed, on thin posts.
  const housings: THREE.BufferGeometry[] = [];
  const tubes: THREE.BufferGeometry[] = [];
  const beams: number[] = [];
  const beamInfo: number[] = [];
  for (let k = 0; k < BED_COUNT; k++) {
    for (const r of LAMP_RADII) {
      const from = bedStart(k, r, 0.14);
      const to = bedEnd(k, r, 0.14);
      housings.push(paint(arcBox(r, from, to, LAMP_HEIGHT + 0.03, 0.05, 0.03, 12), 0x3c4245));
      const tube = arcBox(r, from + 0.012, to - 0.012, LAMP_HEIGHT - 0.035, 0.085, 0.065, 12);
      const n = tube.getAttribute('position').count;
      tube.setAttribute('aBed', new THREE.Float32BufferAttribute(new Float32Array(n).fill(k), 1));
      tubes.push(tube);
      const steps = 12;
      for (const [lean, strength] of [[-0.42, 1], [0.42, 1]] as const) {
        for (let i = 0; i < steps; i++) {
          const corner = (t: number, low: number) => {
            const a = from + ((to - from) * t) / steps;
            const rr = r + low * lean;
            beams.push(Math.cos(a) * rr, low ? BED_HEIGHT + 0.12 : LAMP_HEIGHT - 0.03, Math.sin(a) * rr);
            beamInfo.push(low, k, strength * Math.min(1, Math.min(t, steps - t)));
          };
          corner(i, 0); corner(i + 1, 0); corner(i, 1);
          corner(i + 1, 0); corner(i + 1, 1); corner(i, 1);
        }
      }
    }
    for (const a of [bedStart(k, 3.2, 0.05), bedEnd(k, 3.2, 0.05)]) {
      housings.push(paint(new THREE.CylinderGeometry(0.018, 0.018, LAMP_HEIGHT, 6).translate(Math.cos(a) * 3.2, LAMP_HEIGHT / 2 + 0.05, Math.sin(a) * 3.2), 0x4d5457));
      const bar = new THREE.BoxGeometry(LAMP_RADII[1]! - LAMP_RADII[0]! + 0.25, 0.03, 0.03).translate((LAMP_RADII[0]! + LAMP_RADII[1]!) / 2, 0, 0);
      housings.push(paint(bar.rotateY(-a).translate(0, LAMP_HEIGHT + 0.05, 0), 0x4d5457));
    }
  }
  const housing = new THREE.Mesh(mergeGeometries(housings), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.4 }));
  housing.castShadow = true;
  group.add(housing);
  const tube = new THREE.Mesh(
    mergeGeometries(tubes),
    patch(new THREE.MeshStandardMaterial({ color: 0x6a6266, roughness: 0.4 }), lampUniforms, {
      key: 'tubes',
      vertexHead: 'attribute float aBed; varying float vBed;',
      vertex: 'vBed = aBed;',
      fragmentHead: `varying float vBed;\n${LAMPS_GLSL}`,
      emissive: 'totalEmissiveRadiance += (uLampColor + 0.3) * uBeds[int(vBed + 0.5)] * 1.7;',
    }),
  );
  group.add(tube);
  const beamGeometry = new THREE.BufferGeometry();
  beamGeometry.setAttribute('position', new THREE.Float32BufferAttribute(beams, 3));
  beamGeometry.setAttribute('aBeam', new THREE.Float32BufferAttribute(beamInfo, 3));
  const beam = new THREE.Mesh(
    beamGeometry,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: lampUniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aBeam; varying float vDown, vAlong, vLight; uniform float uBeds[${BED_COUNT}];
        void main() { vDown = aBeam.x; vAlong = aBeam.z; vLight = uBeds[int(aBeam.y + 0.5)]; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uLampColor; varying float vDown, vAlong, vLight;
        void main() {
          gl_FragColor = vec4(uLampColor, vLight * 0.075 * pow(1.0 - vDown, 1.6) * vAlong);
          ${SPRITE_OUTPUT}
        }`,
    }),
  );
  beam.renderOrder = 3;
  group.add(beam);

  // Motes that show the hidden exchange: amber carbon dioxide, pale blue oxygen.
  const total = 420;
  const seeds = new Float32Array(total * 4);
  const kinds = new Float32Array(total * 2);
  for (let i = 0; i < total; i++) {
    seeds.set([rand(), rand(), rand(), rand()], i * 4);
    kinds.set([i % 4, (Math.floor(i / 4) + 0.5) / (total / 4)], i * 2);
  }
  const moteGeometry = new THREE.BufferGeometry();
  moteGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 3), 3));
  moteGeometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  moteGeometry.setAttribute('aKind', new THREE.BufferAttribute(kinds, 2));
  const motes = new THREE.Points(
    moteGeometry,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: shared.time, uPixels: shared.pixels, uA: own.motes.soilCO2, uB: own.motes.wallCO2, uC: own.motes.cropO2, uD: own.motes.soilO2 },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; attribute vec2 aKind; uniform float uTime, uPixels, uA, uB, uC, uD; varying vec4 vColor;
        void main() {
          float life = fract(uTime * (0.07 + 0.05 * aSeed.w) + aSeed.z);
          float sector = floor(aSeed.x * 6.0);
          float angle = (sector + 0.12 + 0.76 * fract(aSeed.x * 6.0)) * ${SECTOR.toFixed(6)};
          float r = mix(${(BED_INNER + 0.3).toFixed(2)}, ${(BED_OUTER - 0.3).toFixed(2)}, sqrt(aSeed.y));
          float y = 0.5; float amount = uA; vec3 c = ${glsl(0xffab3d)};
          if (aKind.x < 0.5) { y = 0.42 + life * 2.6; }
          else if (aKind.x < 1.5) { amount = uB; float go = life * life; angle += 0.2 * (aSeed.w - 0.5);
            y = mix(0.7 + 2.2 * aSeed.y, 0.2 + 0.5 * aSeed.w, go); r = mix(3.2 + 1.4 * aSeed.y, ${WALL_INNER.toFixed(2)}, go); }
          else if (aKind.x < 2.5) { amount = uC; y = 0.85 + life * 3.4; c = ${glsl(0xa9e4ff)}; }
          else { amount = uD; y = 0.45 + (1.0 - life) * 2.0; c = ${glsl(0xa9e4ff)}; }
          angle += 0.05 * sin(uTime * 0.4 + aSeed.w * 30.0); r += 0.1 * sin(uTime * 0.5 + aSeed.x * 40.0);
          float show = step(aKind.y, amount) * smoothstep(0.0, 0.15, life) * (1.0 - smoothstep(0.75, 1.0, life));
          vColor = vec4(c, show * 0.85);
          vec4 mv = modelViewMatrix * vec4(cos(angle) * r, y, sin(angle) * r, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = show > 0.0 ? uPixels * (0.075 + 0.04 * aSeed.w) / -mv.z : 0.0;
          if (show <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vColor.rgb, vColor.a * (0.35 * smoothstep(1.0, 0.2, d) + 0.65 * smoothstep(0.5, 0.3, d)));
          ${SPRITE_OUTPUT}
        }`,
    }),
  );
  motes.frustumCulled = false;
  motes.renderOrder = 5;
  group.add(motes);

  return {
    group,
    setShare(share) {
      const n = slots.length;
      potatoes.count = Math.min(n, Math.ceil(share * 1.03 * n) + 4);
      soybeans.count = Math.min(n, Math.ceil((1 - share) * 1.03 * n) + 8);
      potatoes.visible = share > 0.002;
      soybeans.visible = share < 0.998;
    },
  };
}

const ROW_STEP = 0.375;
const ROWS = Array.from({ length: 6 }, (_, i) => BED_INNER + 0.33 + i * ROW_STEP);
const LAMP_RADII = [2.65, 3.9];

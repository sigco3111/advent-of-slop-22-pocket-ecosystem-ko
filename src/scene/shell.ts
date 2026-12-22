import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  AIRLOCK_ANGLE, BUMP, DOME_RADIUS, WALL_HEIGHT, WALL_INNER, WALL_OUTER, glsl, paint, patch, type Uniform, type Uniforms,
} from './util';

const SIDES = 16;
const BASE_ELEVATION = Math.asin(WALL_HEIGHT / DOME_RADIUS);
const RING_ELEVATIONS = [BASE_ELEVATION, 0.4, 0.68, 0.96, 1.23, 1.46];

const node = (ring: number, i: number) => {
  const elevation = RING_ELEVATIONS[ring]!;
  const a = ((i + (ring % 2) / 2) / SIDES) * Math.PI * 2;
  const r = DOME_RADIUS * Math.cos(elevation);
  return new THREE.Vector3(Math.cos(a) * r, DOME_RADIUS * Math.sin(elevation), Math.sin(a) * r);
};

/** Flat triangular panes on a braced frame. */
function paneTriangles(): THREE.Vector3[][] {
  const panes: THREE.Vector3[][] = [];
  for (let ring = 0; ring < RING_ELEVATIONS.length - 1; ring++) {
    const shift = ring % 2;
    for (let i = 0; i < SIDES; i++) {
      panes.push([node(ring, i), node(ring, i + 1), node(ring + 1, i + shift)]);
      panes.push([node(ring + 1, i + shift), node(ring, i + 1), node(ring + 1, i + 1 + shift)]);
    }
  }
  return panes;
}

/** The point of the glass that lies in the given direction from the centre. */
export function pointOnGlass(direction: THREE.Vector3): { point: THREE.Vector3; normal: THREE.Vector3 } {
  const ray = new THREE.Ray(new THREE.Vector3(), direction.clone().normalize());
  for (const [a, b, c] of paneTriangles()) {
    const point = ray.intersectTriangle(a!, b!, c!, false, new THREE.Vector3());
    if (!point) continue;
    const normal = new THREE.Triangle(a!, b!, c!).getNormal(new THREE.Vector3());
    if (normal.dot(point) < 0) normal.negate();
    return { point, normal };
  }
  throw new Error(`Scene: direction ${direction.toArray().join(', ')} does not hit the glass`);
}

export type ShellUniforms = {
  frost: Uniform<number>;
  crack: Uniform<THREE.Vector4>;
  haze: Uniform<number>;
  dull: Uniform<number>;
  carbonated: Uniform<number>;
  /** 0..1, how much of the ring is sealed. */
  sealed: Uniform<number>;
};

export function createShell(
  own: ShellUniforms,
  shared: { time: Uniform<number>; noise: Uniform<THREE.Texture>; lampGlow: Uniform<THREE.Color>; daylight: Uniform<number> },
  sky: Uniforms,
): THREE.Group {
  const group = new THREE.Group();

  // Concrete ring wall.
  const profile = [
    [WALL_INNER, 0], [WALL_OUTER, 0], [WALL_OUTER, WALL_HEIGHT - 0.07], [WALL_OUTER - 0.07, WALL_HEIGHT],
    [WALL_INNER + 0.05, WALL_HEIGHT], [WALL_INNER, WALL_HEIGHT - 0.05], [WALL_INNER, 0],
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const [a, b] = [profile[i]!, profile[i + 1]!];
    // One lathe per face keeps the edges crisp.
    parts.push(new THREE.LatheGeometry([new THREE.Vector2(a[0], a[1]), new THREE.Vector2(b[0], b[1])], 128));
  }
  const wall = new THREE.Mesh(
    mergeGeometries(parts),
    patch(
      new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide }),
      { uNoise: shared.noise, uCarbonated: own.carbonated, uSealed: own.sealed },
      {
        key: 'concrete',
        vertexHead: 'varying vec3 vW;',
        vertex: 'vW = transformed;',
        fragmentHead: `varying vec3 vW; uniform sampler2D uNoise; uniform float uCarbonated, uSealed;\n${BUMP}`,
        color: /* glsl */ `
          float turn = atan(vW.z, vW.x) / 6.2831853 + 0.5;
          float radius = length(vW.xz);
          vec2 at = vec2(turn * 32.0, vW.y + radius) ;
          vec4 n1 = texture2D(uNoise, at * vec2(0.125, 0.31));
          vec4 n2 = texture2D(uNoise, at * vec2(0.5, 1.1));
          vec3 fresh = mix(${glsl(0x5c5a55)}, ${glsl(0x77736b)}, n1.r) * (0.85 + 0.3 * n2.g);
          vec3 chalk = mix(${glsl(0xd9d3c5)}, ${glsl(0xf3eee2)}, n2.r);
          // Carbonation spreads in patches until the whole wall is chalk white.
          float front = smoothstep(-0.12, 0.12, uCarbonated * 1.35 - 0.12 - (n1.a * 0.7 + n2.r * 0.3));
          vec3 body = mix(fresh, chalk, front * 0.9 + uCarbonated * 0.1);
          float joint = abs(fract(turn * 32.0) - 0.5) * 2.0;
          float seam = smoothstep(0.965, 0.985, joint);
          float tie = 1.0 - smoothstep(0.03, 0.045, length(vec2((abs(fract(turn * 32.0) - 0.5) - 0.27) * 1.17, vW.y - 0.32)));
          body *= 1.0 - 0.45 * seam - 0.35 * tie;
          body *= mix(0.6, 1.0, smoothstep(0.0, 0.22, vW.y));
          float coat = smoothstep(0.0, 0.02, uSealed * 1.03 - fract(turn + 0.25));
          body = mix(body, body * vec3(0.62, 0.74, 0.78), coat * 0.75);
          diffuseColor.rgb = body;`,
        roughness: 'roughnessFactor = mix(0.95, 0.12, coat);',
        normal: 'normal = bump(-vViewPosition, normal, (n2.g * 0.02 - seam * 0.03) * (1.0 - 0.85 * coat));',
        emissive: 'totalEmissiveRadiance += coat * vec3(0.035, 0.06, 0.07) * pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.0);',
      },
    ),
  );
  wall.castShadow = wall.receiveShadow = true;
  group.add(wall);

  // Floor inside: compacted regolith paving.
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(WALL_INNER + 0.05, 64).rotateX(-Math.PI / 2).translate(0, 0.015, 0),
    patch(new THREE.MeshStandardMaterial({ roughness: 0.9 }), { uNoise: shared.noise }, {
      key: 'floor',
      vertexHead: 'varying vec3 vW;',
      vertex: 'vW = transformed;',
      fragmentHead: 'varying vec3 vW; uniform sampler2D uNoise;',
      color: /* glsl */ `
        vec4 f1 = texture2D(uNoise, vW.xz * 0.15);
        vec4 f2 = texture2D(uNoise, vW.xz * 0.9);
        float r0 = length(vW.xz);
        float row = r0 / 0.42;
        float stones = floor(6.2831853 * (floor(row) + 0.5) * 0.42 / 0.6);
        float along = fract((atan(vW.z, vW.x) / 6.2831853 + 0.5) * stones + 0.37 * floor(row));
        float gap = max(smoothstep(0.93, 0.985, abs(fract(row) - 0.5) * 2.0), smoothstep(0.95, 0.985, abs(along - 0.5) * 2.0));
        diffuseColor.rgb = mix(${glsl(0xa08467)}, ${glsl(0xc3aa8b)}, f1.r) * (0.8 + 0.35 * f2.g) * (1.0 - 0.45 * gap);`,
    }),
  );
  floor.receiveShadow = true;
  group.add(floor);

  // Frame.
  const struts: [THREE.Vector3, THREE.Vector3][] = [];
  for (let ring = 0; ring < RING_ELEVATIONS.length; ring++) {
    const shift = ring % 2;
    for (let i = 0; i < SIDES; i++) {
      struts.push([node(ring, i), node(ring, i + 1)]);
      if (ring + 1 < RING_ELEVATIONS.length) {
        struts.push([node(ring, i), node(ring + 1, i + shift)], [node(ring, i), node(ring + 1, i + shift - 1)]);
      }
    }
  }
  const metal = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, metalness: 0.3, roughness: 0.42 });
  const frame = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.017, 0.017, 1, 6), metal, struts.length);
  const up = new THREE.Vector3(0, 1, 0);
  const matrix = new THREE.Matrix4();
  struts.forEach(([a, b], i) => {
    const d = b.clone().sub(a);
    const length = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(up, d.normalize());
    matrix.compose(a.clone().lerp(b, 0.5), q, new THREE.Vector3(1, length, 1));
    frame.setMatrixAt(i, matrix);
  });
  frame.castShadow = true;
  group.add(frame);

  const topY = DOME_RADIUS * Math.sin(RING_ELEVATIONS.at(-1)!);
  const topR = DOME_RADIUS * Math.cos(RING_ELEVATIONS.at(-1)!);
  const lockX = Math.cos(AIRLOCK_ANGLE);
  const lockZ = Math.sin(AIRLOCK_ANGLE);
  const place = (g: THREE.BufferGeometry, r: number, y: number) =>
    g.rotateY(Math.PI / 2 - AIRLOCK_ANGLE).translate(lockX * r, y, lockZ * r);
  const fittings = new THREE.Mesh(
    mergeGeometries([
      paint(new THREE.CylinderGeometry(topR * 0.7, topR + 0.04, 0.16, 24).translate(0, topY + 0.06, 0), 0xe8e2d5),
      paint(new THREE.CylinderGeometry(0.12, 0.12, 0.22, 12).translate(0, topY + 0.2, 0), 0xc8683c),
      paint(new THREE.TorusGeometry(DOME_RADIUS * Math.cos(BASE_ELEVATION), 0.05, 6, 96).rotateX(Math.PI / 2).translate(0, WALL_HEIGHT + 0.02, 0), 0xd8d2c6),
      // Airlock.
      paint(place(new THREE.CapsuleGeometry(0.66, 1.35, 6, 20).rotateX(Math.PI / 2), 6.75, 0.55), 0xe8e2d5),
      paint(place(new THREE.TorusGeometry(0.67, 0.045, 6, 32), 6.35, 0.55), 0xc8683c),
      paint(place(new THREE.TorusGeometry(0.67, 0.045, 6, 32), 7.35, 0.55), 0xc8683c),
      paint(place(new THREE.CylinderGeometry(0.44, 0.44, 0.1, 24).rotateX(Math.PI / 2), 8.02, 0.55), 0x3b4448),
      paint(place(new THREE.TorusGeometry(0.44, 0.05, 6, 28), 8.05, 0.55), 0xe8e2d5),
      paint(place(new THREE.BoxGeometry(0.85, 0.94, 0.12), 5.52, 0.47), 0x3b4448),
    ]),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.1 }),
  );
  fittings.castShadow = fittings.receiveShadow = true;
  group.add(fittings);

  // Air: one shell that works out how far the eye looks through the dome.
  const haze = new THREE.Mesh(
    new THREE.SphereGeometry(DOME_RADIUS * 0.985, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2 - 0.05),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: shared.time, uNoise: shared.noise, uHaze: own.haze, uDull: own.dull, uLampGlow: shared.lampGlow, uDaylight: shared.daylight,
      },
      vertexShader: 'varying vec3 vW; void main() { vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform float uTime, uHaze, uDull, uDaylight; uniform vec3 uLampGlow; uniform sampler2D uNoise; varying vec3 vW;
        void main() {
          vec3 d = normalize(vW - cameraPosition);
          float path = max(-2.0 * dot(vW, d), 0.0);
          if (d.y < 0.0) path = min(path, (0.45 - vW.y) / d.y);
          path = max(path, 0.0);
          float wisps = 0.0;
          for (int i = 0; i < 3; i++) {
            vec3 p = vW + d * path * (0.2 + 0.3 * float(i));
            wisps += texture2D(uNoise, p.xz * 0.055 + p.y * 0.05 + vec2(uTime * 0.006, -uTime * 0.004) + 0.3 * float(i)).r
                   * exp(-max(p.y, 0.0) * 0.16);
          }
          wisps = wisps / 3.0;
          float rim = smoothstep(0.0, 1.6, path);
          float thick = 1.0 - exp(-path * uHaze * (0.12 + 0.75 * wisps) * 0.33);
          float grey = 0.42 * uDull * rim;
          vec3 warm = ${glsl(0xe79a3c)} * (0.3 + 0.62 * uDaylight) + uLampGlow * 0.18;
          vec3 cold = ${glsl(0x3a4248)} * (0.35 + 0.65 * uDaylight);
          float a = 1.0 - (1.0 - thick) * (1.0 - grey);
          vec3 c = a > 0.0 ? (warm * thick + cold * grey * (1.0 - thick)) / a : warm;
          // A faint bloom of lamp light in clean air.
          vec3 glow = uLampGlow * 0.0075 * path * rim;
          gl_FragColor = vec4(c * a + glow, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    }),
  );
  haze.renderOrder = 4;
  group.add(haze);

  // Glass.
  const position: number[] = [];
  const normal: number[] = [];
  const corner: number[] = [];
  const seed: number[] = [];
  paneTriangles().forEach((pane, i) => {
    const n = new THREE.Triangle(pane[0], pane[1], pane[2]).getNormal(new THREE.Vector3());
    if (n.dot(pane[0]!) < 0) n.negate();
    pane.forEach((v, k) => {
      position.push(...v.toArray());
      normal.push(...n.toArray());
      corner.push(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
      seed.push((i * 0.618) % 1);
    });
  });
  const glassGeometry = new THREE.BufferGeometry();
  glassGeometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  glassGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  glassGeometry.setAttribute('aCorner', new THREE.Float32BufferAttribute(corner, 3));
  glassGeometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  const glass = new THREE.Mesh(
    glassGeometry,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { ...sky, uNoise: shared.noise, uFrost: own.frost, uCrack: own.crack, uDaylight: shared.daylight, uLampGlow: shared.lampGlow },
      vertexShader: /* glsl */ `
        attribute vec3 aCorner; attribute float aSeed; varying vec3 vW, vN, vCorner; varying float vSeed;
        void main() { vW = position; vN = normal; vCorner = aCorner; vSeed = aSeed; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uHorizon, uZenith, uSunDirection, uSunColor, uLampGlow; uniform float uStorm, uFrost, uDaylight;
        uniform vec4 uCrack; uniform sampler2D uNoise; varying vec3 vW, vN, vCorner; varying float vSeed;
        void main() {
          vec3 v = normalize(cameraPosition - vW);
          bool front = dot(vN, v) > 0.0;
          vec3 n = front ? vN : -vN;
          // Real panes are never perfectly flat.
          n = normalize(mix(n, (front ? 1.0 : -1.0) * normalize(vW), 0.62) + 0.05 * (texture2D(uNoise, vW.xy * 0.05 + vSeed).rga - 0.5));
          float facing = max(dot(n, v), 0.0);
          float fresnel = 0.03 + 0.46 * pow(1.0 - facing, 4.0);
          vec3 r = reflect(-v, n);
          vec3 sky = mix(uHorizon, uZenith, smoothstep(0.0, 0.7, r.y));
          sky = mix(${glsl(0x7a3d25)} * (0.25 + 0.75 * uDaylight), sky, smoothstep(-0.15, 0.1, r.y));
          // A soft window-like glint that never fills a whole pane.
          float sun = pow(max(dot(normalize(r + 0.12 * (vCorner - 0.333)), uSunDirection), 0.0), 220.0);
          float strength = front ? 1.0 : 0.45;
          vec3 light = (sky * vec3(0.86, 0.98, 1.08) * fresnel * 0.9 + uSunColor * sun * 0.3 * (1.0 - uStorm)) * strength;
          float a = fresnel * 0.55 * strength;

          // Frost creeps in from the frame.
          float edge = min(vCorner.x, min(vCorner.y, vCorner.z)) * 3.0;
          vec2 p = vec2(atan(vW.z, vW.x) * 5.0, vW.y * 1.1);
          vec4 f1 = texture2D(uNoise, p * 0.11);
          vec4 f2 = texture2D(uNoise, p * 0.42 + f1.ra * 0.35);
          float needles = 1.0 - abs(f2.g * 2.0 - 1.0);
          float reach = uFrost * 1.42 - edge * 0.95 - f1.r * 0.55 - 0.1 * vW.y / 6.0;
          float frost = smoothstep(0.0, 0.35, reach) * (0.3 + 0.6 * needles * needles) * min(1.0, uFrost * 3.0);
          frost *= front ? 0.82 : 0.3;
          vec3 ice = ${glsl(0xbfdcec)} * (0.16 + 0.42 * uDaylight) + uLampGlow * 0.05;
          light = mix(light, ice, frost);
          a = mix(a, 1.0, frost);

          // A star crack around the hole.
          if (uCrack.w > 0.001) {
            vec3 q = vW - uCrack.xyz;
            float d = length(q);
            if (d < 1.7) {
              vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), uCrack.xyz));
              vec3 top = normalize(cross(uCrack.xyz, side));
              float angle = atan(dot(q, top), dot(q, side));
              float jitter = texture2D(uNoise, vec2(angle * 0.4, d * 0.35)).g - 0.5;
              float rays = abs(fract(angle / 6.2831853 * 11.0 + jitter * 0.2 + 0.25 * sin(floor(angle * 1.75) * 9.0)) - 0.5);
              float line = 1.0 - smoothstep(0.0, 0.012 + 0.009 / (d + 0.08), rays);
              float ring = 1.0 - smoothstep(0.012, 0.03, abs(d + jitter * 0.22 - 0.42)) ;
              ring = max(ring, 0.7 * (1.0 - smoothstep(0.01, 0.025, abs(d + jitter * 0.35 - 0.85))));
              float reachOut = 1.0 - smoothstep(0.5, 1.6, d + jitter * 0.8 + (1.0 - uCrack.w));
              float crack = max(line, ring) * reachOut;
              float hole = 1.0 - smoothstep(0.08, 0.13, d + jitter * 0.12);
              light = mix(light, vec3(1.0, 0.98, 0.94) * (0.45 + 0.6 * uDaylight), crack * 0.95 * uCrack.w);
              light = mix(light, vec3(0.012), hole * uCrack.w);
              a = max(a, max(crack * 0.95, hole) * uCrack.w);
            }
          }
          gl_FragColor = vec4(light, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  glass.renderOrder = 6;
  group.add(glass);
  return group;
}

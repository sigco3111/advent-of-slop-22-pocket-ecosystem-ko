import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { glsl, paint, patch, random, type Uniform, type Uniforms } from './util';

export const PANEL_ANGLES = Array.from({ length: 6 }, (_, i) => 1.24 + i * 0.27);
export const PANEL_RADIUS = 8.35;
const BATTERY_ANGLE = 0.62;
const MAX_CRATES = 14;

const boxMaterial = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.15 });
const cylinder = (r: number, h: number, x: number, y: number, z: number, color: number, sides = 20) =>
  paint(new THREE.CylinderGeometry(r, r, h, sides).translate(x, y, z), color);
const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) =>
  paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);

export type Machines = {
  group: THREE.Group;
  set(state: { water: number; crates: number; charge: number; reserve: number; fanAngle: number; time: number }): void;
};

/** Life-support plant in the middle of the dome, solar panels and battery outside. */
export function createMachines(
  own: { panelDust: Uniform<number>; bubbles: Uniform<number> },
  shared: { time: Uniform<number>; noise: Uniform<THREE.Texture> },
): Machines {
  const group = new THREE.Group();

  const core: THREE.BufferGeometry[] = [
    cylinder(1.06, 0.1, 0, 0.05, 0, 0x8f959a, 40),
    // Water tank base and lid.
    cylinder(0.34, 0.14, -0.34, 0.17, -0.42, 0xe8e2d5),
    cylinder(0.34, 0.08, -0.34, 1.5, -0.42, 0xe8e2d5),
    // Electrolyser: cabinet with a bubbling column.
    box(0.5, 0.55, 0.42, 0.48, 0.38, -0.38, 0xe8e2d5),
    box(0.42, 0.05, 0.34, 0.48, 0.68, -0.38, 0x3c4245),
    cylinder(0.1, 0.05, 0.48, 1.3, -0.38, 0x3c4245),
    // Scrubber: cabinet with a round intake.
    box(0.52, 0.8, 0.44, 0.5, 0.5, 0.36, 0xe8e2d5),
    box(0.53, 0.07, 0.45, 0.5, 0.78, 0.36, 0xc8683c),
    paint(new THREE.TorusGeometry(0.19, 0.03, 8, 28).translate(0.5, 0.45, 0.59), 0x3c4245),
    // Table for food crates.
    box(0.8, 0.06, 0.6, -0.4, 0.13, 0.38, 0xa67c4e),
    // Pipes.
    cylinder(0.03, 1.1, -0.02, 0.6, -0.56, 0xc8683c, 8),
    cylinder(0.03, 1.1, 0.08, 0.6, -0.56, 0x6fa3b5, 8),
    // Power line from the battery.
  ];
  const batteryX = Math.cos(BATTERY_ANGLE) * 7.6;
  const batteryZ = Math.sin(BATTERY_ANGLE) * 7.6;
  const battery = new THREE.Group();
  battery.position.set(batteryX, 0, batteryZ);
  battery.rotation.y = -0.2;
  const batteryBody = new THREE.Mesh(
    mergeGeometries([
      box(0.95, 0.78, 0.5, 0, 0.42, 0, 0xe8e2d5),
      box(1, 0.06, 0.55, 0, 0.83, 0, 0x3c4245),
      box(1, 0.06, 0.55, 0, 0.05, 0, 0x3c4245),
      box(0.74, 0.3, 0.02, 0, 0.52, 0.255, 0x24292b),
    ]),
    boxMaterial(),
  );
  batteryBody.castShadow = batteryBody.receiveShadow = true;
  battery.add(batteryBody);
  const cells = new THREE.InstancedMesh(new THREE.BoxGeometry(0.105, 0.2, 0.02), new THREE.MeshBasicMaterial(), 5);
  const m = new THREE.Matrix4();
  for (let i = 0; i < 5; i++) cells.setMatrixAt(i, m.makeTranslation(-0.27 + i * 0.135, 0.52, 0.272));
  battery.add(cells);
  group.add(battery);

  const cable = (points: [number, number][]) =>
    paint(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(([a, r]) => new THREE.Vector3(Math.cos(a) * r, 0.03, Math.sin(a) * r))), 40, 0.028, 5),
      0x2c2622,
    );
  core.push(cable([[PANEL_ANGLES.at(-1)!, 7.6], [2.1, 7.35], [1.6, 7.45], [1.24, 7.35], [1.08, 8.5], [0.85, 8.75], [0.7, 8.4], [BATTERY_ANGLE + 0.02, 7.8]]));
  core.push(cable([[BATTERY_ANGLE, 7.4], [0.58, 6.8], [0.6, 6.1]]));
  const coreMesh = new THREE.Mesh(mergeGeometries(core), boxMaterial());
  coreMesh.castShadow = coreMesh.receiveShadow = true;
  group.add(coreMesh);

  const water = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.28, 1, 24).translate(0, 0.5, 0),
    new THREE.MeshStandardMaterial({ color: 0x3f8fae, roughness: 0.08, metalness: 0.1, emissive: 0x0b3a4d, emissiveIntensity: 0.7 }),
  );
  water.position.set(-0.34, 0.24, -0.42);
  group.add(water);
  const clear = new THREE.Mesh(
    mergeGeometries([
      new THREE.CylinderGeometry(0.315, 0.315, 1.22, 24, 1, true).translate(-0.34, 0.85, -0.42),
      new THREE.CylinderGeometry(0.1, 0.1, 0.6, 16, 1, true).translate(0.48, 0.99, -0.38),
    ]),
    new THREE.MeshStandardMaterial({ color: 0xdff2f7, transparent: true, opacity: 0.2, roughness: 0.05, metalness: 0.3, depthWrite: false }),
  );
  clear.renderOrder = 2;
  group.add(clear);

  // Column of the electrolyser: bubbles rise with the dial.
  const column = new THREE.Mesh(
    new THREE.CylinderGeometry(0.085, 0.085, 0.58, 16).translate(0.48, 0.99, -0.38),
    patch(new THREE.MeshStandardMaterial({ color: 0x2f7f9a, roughness: 0.1 }), { uTime: shared.time, uNoise: shared.noise, uBubbles: own.bubbles } as Uniforms, {
      key: 'column',
      vertexHead: 'varying vec3 vW;',
      vertex: 'vW = transformed;',
      fragmentHead: 'varying vec3 vW; uniform sampler2D uNoise; uniform float uTime, uBubbles;',
      emissive: /* glsl */ `
        float fizz = texture2D(uNoise, vec2(atan(vW.z + 0.38, vW.x - 0.48) * 0.18, vW.y * 0.8 - uTime * 0.22)).g;
        totalEmissiveRadiance += ${glsl(0x9be8ff)} * (0.12 + smoothstep(0.82 - 0.45 * uBubbles, 0.9 - 0.4 * uBubbles, fizz)) * uBubbles * 1.3;`,
    }),
  );
  group.add(column);

  // Oxygen bottles; one goes with each release.
  const bottles = new THREE.InstancedMesh(
    mergeGeometries([
      paint(new THREE.CapsuleGeometry(0.1, 0.46, 5, 14).translate(0, 0.42, 0), 0xf4f1ea),
      paint(new THREE.CylinderGeometry(0.103, 0.103, 0.1, 14).translate(0, 0.5, 0), 0x4a9cc4),
      paint(new THREE.CylinderGeometry(0.035, 0.035, 0.1, 8).translate(0, 0.79, 0), 0x3c4245),
    ]),
    boxMaterial(),
    3,
  );
  for (let i = 0; i < 3; i++) bottles.setMatrixAt(i, m.makeTranslation(-0.18 + i * 0.24, 0.1, 0.78 - Math.abs(i - 1) * 0.04));
  bottles.castShadow = true;
  group.add(bottles);

  const fan = new THREE.Mesh(
    mergeGeometries([0, 1, 2, 3, 4].map((i) => new THREE.BoxGeometry(0.06, 0.16, 0.01).rotateY(0.5).translate(0, 0.095, 0).rotateZ((i * Math.PI * 2) / 5))),
    new THREE.MeshStandardMaterial({ color: 0x596267, roughness: 0.4, metalness: 0.5 }),
  );
  fan.position.set(0.5, 0.45, 0.6);
  group.add(fan);

  // Food crates, stacked.
  const crates = new THREE.InstancedMesh(
    mergeGeometries([
      paint(new THREE.BoxGeometry(0.21, 0.13, 0.17), 0xb98a55),
      paint(new THREE.BoxGeometry(0.17, 0.05, 0.13).translate(0, 0.055, 0), 0xd9b56a),
    ]),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }),
    MAX_CRATES,
  );
  const rand = random(4);
  for (let i = 0; i < MAX_CRATES; i++) {
    const layer = Math.floor(i / 6);
    const cell = i % 6;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (rand() - 0.5) * 0.25, 0));
    m.compose(new THREE.Vector3(-0.64 + (cell % 3) * 0.24, 0.23 + layer * 0.145, 0.29 + Math.floor(cell / 3) * 0.2), q, new THREE.Vector3(1, 1, 1));
    crates.setMatrixAt(i, m);
  }
  crates.castShadow = crates.receiveShadow = true;
  crates.frustumCulled = false;
  group.add(crates);

  // Solar panels, in an arc around the front of the dome.
  const [w, d] = [1.95, 1.25];
  const stands: THREE.BufferGeometry[] = [];
  const faces: THREE.BufferGeometry[] = [];
  const pose = (g: THREE.BufferGeometry, a: number) =>
    g.rotateY(Math.PI / 2 - a).translate(Math.cos(a) * PANEL_RADIUS, 0, Math.sin(a) * PANEL_RADIUS);
  const TILT = 0.4;
  PANEL_ANGLES.forEach((a, i) => {
    stands.push(pose(paint(new THREE.BoxGeometry(w + 0.08, 0.05, d + 0.08).translate(0, -0.03, 0).rotateX(TILT).translate(0, 0.55, 0), 0xd8d2c6), a));
    stands.push(pose(paint(new THREE.CylinderGeometry(0.05, 0.07, 0.52, 8).translate(0, 0.26, 0), 0x6d7375), a));
    stands.push(pose(paint(new THREE.CylinderGeometry(0.24, 0.27, 0.06, 16).translate(0, 0.03, 0), 0x8f8a80), a));
    const face = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).rotateX(TILT).translate(0, 0.552, 0);
    const uv = face.getAttribute('uv');
    for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) + i * 2, uv.getY(k));
    faces.push(pose(face, a));
  });
  const standMesh = new THREE.Mesh(mergeGeometries(stands), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.4 }));
  standMesh.castShadow = standMesh.receiveShadow = true;
  group.add(standMesh);
  const panels = new THREE.Mesh(
    mergeGeometries(faces),
    patch(new THREE.MeshStandardMaterial({ roughness: 0.16, metalness: 0.35 }), { uNoise: shared.noise, uPanelDust: own.panelDust }, {
      key: 'panels',
      vertexHead: 'varying vec2 vCell;',
      vertex: 'vCell = uv;',
      fragmentHead: 'varying vec2 vCell; uniform sampler2D uNoise; uniform float uPanelDust;',
      color: /* glsl */ `
        vec2 cell = vec2(mod(vCell.x, 2.0), vCell.y);
        vec2 grid = abs(fract(cell * vec2(9.0, 6.0)) - 0.5) * 2.0;
        vec2 wide = fwidth(cell * vec2(9.0, 6.0)) * 1.5;
        float line = max(smoothstep(0.94 - wide.x, 0.98, grid.x), smoothstep(0.94 - wide.y, 0.98, grid.y));
        vec3 silicon = mix(${glsl(0x14264a)}, ${glsl(0x1f3a68)}, texture2D(uNoise, vCell * 0.7).r);
        silicon = mix(silicon, ${glsl(0x9fb0c4)}, line * 0.55);
        vec2 at = vCell * vec2(0.42, 0.3);
        float grain = texture2D(uNoise, at).r * 0.55 + texture2D(uNoise, at * 3.3).g * 0.45;
        // Dust gathers along the lower edge first.
        float cover = smoothstep(-0.25, 0.35, uPanelDust * 1.35 - grain * 0.75 - 0.25 * vCell.y + 0.05) * smoothstep(0.0, 0.06, uPanelDust);
        cover = clamp(cover * (0.45 + 0.55 * uPanelDust) + uPanelDust * 0.25, 0.0, 0.97);
        diffuseColor.rgb = mix(silicon, ${glsl(0xc08c62)} * (0.75 + 0.4 * grain), cover);`,
      roughness: 'roughnessFactor = mix(0.16, 1.0, cover);',
    }),
  );
  panels.castShadow = panels.receiveShadow = true;
  group.add(panels);

  const color = new THREE.Color();
  return {
    group,
    set({ water: level, crates: n, charge, reserve, fanAngle, time }) {
      water.scale.y = Math.max(0.015, Math.min(1, level) * 1.2);
      crates.count = Math.min(MAX_CRATES, Math.max(0, Math.ceil(n * MAX_CRATES)));
      crates.visible = crates.count > 0;
      bottles.count = Math.min(3, reserve);
      bottles.visible = bottles.count > 0;
      fan.rotation.z = fanAngle;
      const tone = charge > 0.5 ? 0x5fe08a : charge > 0.22 ? 0xffb63d : 0xff4d34;
      // A nearly empty battery breathes slowly instead of blinking.
      const breath = charge < 0.22 ? 0.75 + 0.25 * Math.sin(time * 2) : 1;
      for (let i = 0; i < 5; i++) {
        const lit = Math.min(1, Math.max(i === 0 ? 0.25 : 0, charge * 5 - i));
        cells.setColorAt(i, color.set(tone).multiplyScalar(0.04 + lit * 1.1 * breath));
      }
      cells.instanceColor!.needsUpdate = true;
    },
  };
}

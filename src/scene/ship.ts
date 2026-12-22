import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createPuffs, SPRITE_OUTPUT } from './sprites';
import { clamp01, paint, type Uniform } from './util';

const LANDING_SECONDS = 6.5;

/** The rescue ship: comes down on its engine beside the dome and stays. */
export class Ship {
  readonly group = new THREE.Group();
  private craft = new THREE.Group();
  private flame: THREE.Mesh;
  private light = { value: 0 };
  private dust;
  private age = -1;

  constructor(time: Uniform<number>) {
    const white = 0xf1ece0;
    const parts = [
      paint(new THREE.LatheGeometry(
        [[0, 4.9], [0.16, 4.82], [0.5, 4.3], [0.86, 3.4], [1.02, 2.5], [1.05, 1.5], [1.0, 1.0], [0.62, 0.86], [0, 0.86]].map(([x, y]) => new THREE.Vector2(x, y)), 36), white),
      paint(new THREE.CylinderGeometry(1.062, 1.062, 0.22, 36, 1, true).translate(0, 1.9, 0), 0xc8683c),
      paint(new THREE.CylinderGeometry(1.03, 1.05, 0.08, 36, 1, true).translate(0, 2.35, 0), 0x3c4245),
      paint(new THREE.CylinderGeometry(0.28, 0.46, 0.4, 24, 1, true).translate(0, 0.72, 0), 0x3c4245),
    ];
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + 0.5;
      const leg = new THREE.CylinderGeometry(0.05, 0.07, 1.5, 8).translate(0, -0.75, 0).rotateZ(0.62).translate(0.88, 1.32, 0);
      parts.push(paint(leg.rotateY(a), 0xb9b3a7));
      parts.push(paint(new THREE.CylinderGeometry(0.2, 0.24, 0.07, 16).translate(1.75, 0.06, 0).rotateY(a), 0x6d7375));
    }
    const body = new THREE.Mesh(mergeGeometries(parts.map((g) => (g.deleteAttribute('uv'), g))), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.15, side: THREE.DoubleSide }));
    body.castShadow = body.receiveShadow = true;
    const windows = new THREE.Mesh(
      mergeGeometries([-0.5, 0, 0.5].map((a) => new THREE.SphereGeometry(0.17, 16, 10).scale(1, 1.2, 0.35).rotateX(-0.28).translate(0, 3.35, 0.86).rotateY(a))),
      new THREE.MeshStandardMaterial({ color: 0x1d2a33, emissive: 0xffc67a, emissiveIntensity: 0.9, roughness: 0.1 }),
    );
    this.flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.42, 2.6, 24, 1, true).rotateX(Math.PI).translate(0, -0.75, 0),
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
        uniforms: { uPower: this.light },
        vertexShader: 'varying float vT; void main() { vT = clamp((0.55 - position.y) / 2.6, 0.0, 1.0); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: /* glsl */ `
          uniform float uPower; varying float vT;
          void main() { gl_FragColor = vec4(mix(vec3(1.0, 0.85, 0.6), vec3(1.0, 0.35, 0.1), vT) * 2.2, uPower * (1.0 - vT) * 0.85); ${SPRITE_OUTPUT} }`,
      }),
    );
    this.flame.renderOrder = 3;
    this.craft.add(body, windows, this.flame);
    this.dust = createPuffs(time, { count: 90, speed: 0.55, reach: 5.2, size: 1.25, spread: 0.3, opacity: 0.5, color: 0xc98a5e });
    this.group.add(this.craft, this.dust.mesh);
    this.craft.scale.setScalar(1.35);
    this.group.visible = false;
  }

  /** Starts the landing at this place on the ground. */
  arrive(x: number, z: number, landed: boolean) {
    if (this.age >= 0) return;
    this.age = landed ? LANDING_SECONDS : 0;
    this.craft.position.set(x, 0, z);
    this.craft.rotation.y = Math.atan2(-x, -z) + Math.PI;
    this.dust.origin.set(x, 0.1, z);
    this.group.visible = true;
  }

  reset() {
    this.age = -1;
    this.group.visible = false;
  }

  /** 0 before the arrival, 1 when landed. */
  update(dt: number): number {
    if (this.age < 0) return 0;
    this.age += dt;
    const t = clamp01(this.age / LANDING_SECONDS);
    const height = 26 * (1 - t) ** 2.6;
    this.craft.position.y = height;
    const off = clamp01((this.age - LANDING_SECONDS) / 1.2);
    this.light.value = 1 - off;
    this.flame.visible = off < 1;
    const near = clamp01(1 - height / 7);
    this.dust.amount.value = near * (1 - clamp01((this.age - LANDING_SECONDS) / 3));
    this.dust.mesh.visible = this.dust.amount.value > 0;
    // Dust runs outward along the ground.
    this.dust.direction.set(0, 0.06, 0);
    return t;
  }
}

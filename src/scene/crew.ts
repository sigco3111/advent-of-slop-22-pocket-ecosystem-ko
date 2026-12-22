import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ActionId, CrewMember } from '../sim/types';
import { AIRLOCK_ANGLE, BED_COUNT, BED_INNER, BED_OUTER, WALL_INNER, clamp01, damp, lerp, random } from './util';
import { PANEL_ANGLES, PANEL_RADIUS } from './machines';

const OUTER = (BED_OUTER + WALL_INNER) / 2;
const INNER = BED_INNER - 0.38;
const SECTOR = (Math.PI * 2) / BED_COUNT;
const OUTSIDE = 8.7;
const PANEL_WALK = PANEL_RADIUS + 1.05;

/** A little larger than life, so that the people read at dome size. */
const FIGURE_SCALE = 1.28;

const LOOK = [
  { suit: 0xe0a02e, skin: 0xd9a27c, hair: 0x2b1b14 },
  { suit: 0x2f8f8a, skin: 0x8a5a3c, hair: 0x15100e },
  { suit: 0xd2553a, skin: 0xf0c4a0, hair: 0xb9692e },
  { suit: 0xf1e8d6, skin: 0xb77a52, hair: 0x4a4a4e },
];

type Pose = { stoop: number; reach: number; swing: number; crouch: number };

/** Joints of one figure. The meshes themselves are shared by all four, one draw call per kind of part. */
class Figure {
  root = new THREE.Object3D();
  body = new THREE.Object3D();
  hips = new THREE.Object3D();
  chest = new THREE.Object3D();
  torso = new THREE.Object3D();
  pack = new THREE.Object3D();
  head = new THREE.Object3D();
  hair = new THREE.Object3D();
  bubble = new THREE.Object3D();
  shoulders: THREE.Object3D[] = [];
  elbows: THREE.Object3D[] = [];
  thighJoints: THREE.Object3D[] = [];
  knees: THREE.Object3D[] = [];
  limbs: THREE.Object3D[] = [];
  boots: THREE.Object3D[] = [];
  hands: THREE.Object3D[] = [];
  blanket = new THREE.Object3D();

  constructor() {
    const add = (parent: THREE.Object3D, child: THREE.Object3D, x = 0, y = 0, z = 0) => {
      child.position.set(x, y, z);
      parent.add(child);
      return child;
    };
    add(this.root, this.body);
    add(this.body, this.hips, 0, 0.44, 0);
    add(this.hips, this.chest);
    add(this.chest, this.torso, 0, 0.15, 0);
    add(this.chest, this.pack, 0, 0.2, -0.115);
    add(this.chest, this.head, 0, 0.43, 0.01);
    add(this.head, this.hair, 0, 0.012, -0.006);
    add(this.head, this.bubble);
    for (const s of [-1, 1]) {
      const shoulder = add(this.chest, new THREE.Object3D(), s * 0.135, 0.28, 0);
      const upper = add(shoulder, new THREE.Object3D(), 0, -0.09, 0);
      const elbow = add(shoulder, new THREE.Object3D(), 0, -0.18, 0);
      const lower = add(elbow, new THREE.Object3D(), 0, -0.075, 0);
      this.hands.push(add(elbow, new THREE.Object3D(), 0, -0.165, 0));
      this.shoulders.push(shoulder);
      this.elbows.push(elbow);
      const hip = add(this.hips, new THREE.Object3D(), s * 0.062, 0, 0);
      const thigh = add(hip, new THREE.Object3D(), 0, -0.1, 0);
      const knee = add(hip, new THREE.Object3D(), 0, -0.2, 0);
      const shin = add(knee, new THREE.Object3D(), 0, -0.1, 0);
      this.boots.push(add(knee, new THREE.Object3D(), 0, -0.21, 0.022));
      this.thighJoints.push(hip);
      this.knees.push(knee);
      this.limbs.push(upper, lower, thigh, shin);
    }
    add(this.body, this.blanket, 0, 0.36, 0.06);
  }

  pose({ stoop, reach, swing, crouch }: Pose, thin: number) {
    this.hips.position.y = 0.44 - crouch * 0.17;
    this.chest.rotation.x = stoop;
    this.head.rotation.x = stoop * 0.25;
    for (const i of [0, 1]) {
      const s = i ? 1 : -1;
      this.thighJoints[i]!.rotation.x = s * swing * 0.62 - crouch * 1.05;
      this.knees[i]!.rotation.x = Math.max(0, -s * swing) * 0.8 + crouch * 1.95;
      this.shoulders[i]!.rotation.set(-s * swing * 0.5 - reach - stoop * 0.7, 0, s * (0.12 + 0.1 * crouch));
      this.elbows[i]!.rotation.x = -0.18 - Math.abs(swing) * 0.3 - reach * 0.25;
    }
    this.torso.scale.set(thin, 1, thin);
    const limb = lerp(1, thin, 0.8);
    for (const l of this.limbs) l.scale.set(limb, 1, limb);
  }
}

type Worker = {
  figure: Figure;
  at: THREE.Vector2;
  path: THREE.Vector2[];
  heading: number;
  phase: number;
  pause: number;
  task: string;
  tending: number;
  face: number | null;
  crouch: number;
  stoop: number;
  reach: number;
  fallen: number;
  outside: boolean;
  ailing: boolean;
};

const polar = (r: number, a: number) => new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
const turnTo = (from: number, to: number) => ((((to - from + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

/** Waypoints along the ring paths and aisles, through the airlock when one end is outside. */
function route(from: THREE.Vector2, to: THREE.Vector2): THREE.Vector2[] {
  const path: THREE.Vector2[] = [];
  let r = from.length();
  let a = Math.atan2(from.y, from.x);
  const go = (nr: number, na: number) => {
    const turn = turnTo(a, na);
    const steps = Math.ceil(Math.abs(turn) / 0.2);
    for (let i = 1; i <= steps; i++) path.push(polar(r, a + (turn * i) / steps));
    a = na;
    if (Math.abs(nr - r) > 0.01) path.push(polar(nr, a));
    r = nr;
  };
  const targetR = to.length();
  const targetA = Math.atan2(to.y, to.x);
  const nearestAisle = (x: number) => Math.round(x / SECTOR) * SECTOR;
  const isOutside = (x: number) => x > WALL_INNER + 0.3;
  if (isOutside(r) && !isOutside(targetR)) {
    go(PANEL_WALK, a);
    go(OUTSIDE, AIRLOCK_ANGLE);
    go(OUTER, AIRLOCK_ANGLE);
  }
  if (!isOutside(r) && isOutside(targetR)) {
    if (r < BED_OUTER) go(OUTER, r > BED_INNER ? a : nearestAisle(a));
    go(r, AIRLOCK_ANGLE);
    go(PANEL_WALK, AIRLOCK_ANGLE);
  }
  if (!isOutside(r)) {
    const inner = targetR < BED_INNER;
    if (inner !== r < BED_INNER) {
      if (r > BED_INNER && r < BED_OUTER) go(inner ? INNER : OUTER, a);
      else {
        go(r, nearestAisle(targetA));
        go(inner ? INNER : OUTER, a);
      }
    }
  }
  go(r, targetA);
  path.push(to.clone());
  return path;
}

export type Work = { id: ActionId; progress: number } | null;

export class Crew {
  readonly group = new THREE.Group();
  private workers: Worker[] = [];
  private rand = random(77);
  private suits: THREE.InstancedMesh;
  private limbs: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private hairs: THREE.InstancedMesh;
  private eyes: THREE.InstancedMesh;
  private boots: THREE.InstancedMesh;
  private hands: THREE.InstancedMesh;
  private packs: THREE.InstancedMesh;
  private bubbles: THREE.InstancedMesh;
  private blankets: THREE.InstancedMesh;

  constructor() {
    const cloth = () => new THREE.MeshStandardMaterial({ roughness: 0.82 });
    const make = (geometry: THREE.BufferGeometry, count: number, material: THREE.Material = cloth()) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.suits = make(new THREE.CapsuleGeometry(0.108, 0.2, 6, 16).scale(1.08, 1, 0.82), 4);
    this.limbs = make(new THREE.CapsuleGeometry(0.05, 0.13, 4, 10), 32);
    this.heads = make(new THREE.SphereGeometry(0.105, 20, 14).scale(0.94, 1.06, 0.98), 4);
    this.hairs = make(new THREE.SphereGeometry(0.113, 20, 10, 0, Math.PI * 2, 0, 1.75).rotateX(-0.5), 4);
    this.eyes = make(
      mergeGeometries([-1, 1].map((s) => new THREE.SphereGeometry(0.0125, 8, 6).scale(0.8, 1.25, 0.5).translate(s * 0.036, 0.004, 0.099))),
      4, new THREE.MeshStandardMaterial({ color: 0x1a1412, roughness: 0.3 }));
    this.boots = make(new THREE.CapsuleGeometry(0.046, 0.055, 4, 10).rotateX(Math.PI / 2).scale(1, 0.85, 1), 8);
    this.hands = make(new THREE.SphereGeometry(0.042, 10, 8), 8);
    this.packs = make(new THREE.CapsuleGeometry(0.07, 0.1, 4, 12).scale(1.25, 1, 0.62), 4);
    this.bubbles = make(
      new THREE.SphereGeometry(0.17, 24, 16),
      4,
      new THREE.MeshStandardMaterial({ color: 0xf3e3c2, transparent: true, opacity: 0.32, roughness: 0.05, metalness: 0.4, depthWrite: false }),
    );
    this.bubbles.castShadow = false;
    this.blankets = make(new THREE.CapsuleGeometry(0.185, 0.45, 6, 18).scale(1, 1, 0.62), 4, new THREE.MeshStandardMaterial({ color: 0xe9e4d8, roughness: 0.95 }));

    LOOK.forEach(({ suit, skin, hair }, i) => {
      const c = new THREE.Color();
      this.suits.setColorAt(i, c.set(suit));
      this.packs.setColorAt(i, c.set(suit).multiplyScalar(0.55));
      this.heads.setColorAt(i, c.set(skin));
      this.hairs.setColorAt(i, c.set(hair));
      for (let k = 0; k < 8; k++) {
        // Order of limbs: upper arm, lower arm, thigh, shin, for each side. Sleeves are cream, legs match the bib.
        this.limbs.setColorAt(i * 8 + k, k % 4 < 2 ? c.set(i === 3 ? 0x7c8790 : 0xefe6d4) : c.set(suit).multiplyScalar(0.92));
      }
      for (let k = 0; k < 2; k++) {
        this.boots.setColorAt(i * 2 + k, c.set(0x4a3a30));
        this.hands.setColorAt(i * 2 + k, c.set(skin));
      }
    });
    this.reset();
  }

  /** Everyone back on their feet at the start of a run. */
  reset() {
    this.workers = LOOK.map((_, i) => {
      const at = polar(3.4, (i + 1) * SECTOR);
      return {
        figure: this.workers[i]?.figure ?? new Figure(), at, path: [], heading: i, phase: i, pause: 0, task: '', tending: 0, face: null,
        crouch: 0, stoop: 0, reach: 0, fallen: 0, outside: false, ailing: false,
      };
    });
  }

  private assign(w: Worker, i: number, index: number, work: Work, crackAngle: number, share: number) {
    // `index` counts the living; the first one or more do the job, the others keep gardening.
    const send = (task: string, to: THREE.Vector2, face: number | null) => {
      if (w.task === task) return;
      w.task = task;
      w.path = route(w.at, to);
      w.face = face;
      w.tending = 0;
    };
    if (work) {
      const id = work.id;
      if (id === 'dustPanels' && index < 2) {
        const n = PANEL_ANGLES.length / 2;
        const k = Math.min(n - 1, Math.floor(work.progress * n));
        const a = PANEL_ANGLES[index * n + k]!;
        return send(`${id}${k}`, polar(PANEL_WALK, a), a + Math.PI);
      }
      if (id === 'patchLeak' && index < 2) {
        const a = crackAngle + (index ? 0.09 : -0.07);
        return send(id, polar(OUTER + 0.2, a), a);
      }
      if (id === 'sealConcrete' && index < 3) {
        // The coat starts opposite to where the ring texture starts and runs once around.
        const k = Math.floor((work.progress * 0.999) * 12);
        const a = Math.PI / 2 + (k / 12) * Math.PI * 2 + (index - 1) * 0.16 + 0.12;
        return send(`${id}${k}`, polar(OUTER + 0.22, a), a);
      }
      if (id === 'releaseO2' && index < 1) return send(id, polar(1.28, 1.5), 1.5 + Math.PI);
      if (id === 'clearBlight' && index < 4) {
        const k = Math.floor(work.progress * 2.999);
        const a = ((index + 0.35 + k * 0.2) / 4) * Math.max(0.2, share) * Math.PI * 2;
        const r = index % 2 ? OUTER - 0.22 : INNER + 0.2;
        return send(`${id}${k}`, polar(r, a), index % 2 ? a + Math.PI : a);
      }
    }
    const onJob = w.task !== '' && !w.task.startsWith('garden');
    if (onJob) {
      w.task = 'garden-return';
      w.pause = 0;
      w.path = [];
    }
    if (w.path.length || w.pause > 0) return;
    // Next spot by a bed, usually near.
    if (w.ailing) {
      // The weak rest in the middle, in sight.
      w.task = '';
      send(`garden${i}-rest`, polar(INNER, 0.9 + i * 1.5), 0.9 + i * 1.5);
      w.pause = 6;
      return;
    }
    const bed = Math.floor(this.rand() * BED_COUNT);
    const a = (bed + 0.25 + this.rand() * 0.5) * SECTOR;
    const outer = this.rand() < 0.45;
    w.task = '';
    send(`garden${i}-${this.rand()}`, polar(outer ? OUTER - 0.24 : INNER + 0.22, a), outer ? a + Math.PI : a);
    w.pause = 2.2 + this.rand() * 3.5;
  }

  update(crew: readonly CrewMember[], work: Work, crackAngle: number, share: number, dt: number, hurry: number) {
    let index = 0;
    this.workers.forEach((w, i) => {
      const member = crew[i];
      if (!member) throw new Error(`Scene: snapshot.crew has no member ${i}`);
      const { figure } = w;
      const health = clamp01(member.health);
      const thin = Math.min(1.12, Math.max(0.55, 1 - 1.5 * (1 - member.massKg / member.startMassKg)));

      w.ailing = health < 0.3;
      if (!member.alive) {
        w.fallen = Math.min(1, w.fallen + dt / 2.2);
        w.path = [];
      } else {
        w.fallen = 0;
        this.assign(w, i, index, work, crackAngle, share);
        index++;
      }

      // Walk.
      let moving = false;
      if (w.path.length) {
        const onJob = !w.task.startsWith('garden');
        let left = 0;
        let from = w.at;
        for (const p of w.path) {
          left += from.distanceTo(p);
          from = p;
        }
        // A job lasts a couple of seconds on screen, so the crew jogs to it.
        const speed = (onJob ? Math.min(7, Math.max(1.6, left * 1.5)) : w.at.length() > WALL_INNER ? 4 : 0.75) * (0.3 + 0.7 * health) * hurry;
        let step = speed * dt;
        moving = true;
        while (step > 0 && w.path.length) {
          const next = w.path[0]!;
          const distance = w.at.distanceTo(next);
          if (distance > 1e-4) {
            const heading = Math.atan2(next.x - w.at.x, next.y - w.at.y);
            w.heading += turnTo(w.heading, heading) * (1 - Math.exp(-dt * (4 + speed * 3)));
          }
          if (distance <= step) {
            w.at.copy(next);
            w.path.shift();
            step -= distance;
          } else {
            w.at.lerp(next, step / distance);
            step = 0;
          }
        }
        w.phase += dt * Math.min(13, 3 + speed * 5);
      } else if (member.alive) {
        w.pause -= dt * hurry;
        w.tending += dt;
        w.phase += dt * 3.2 * (0.4 + 0.6 * health);
        if (w.face !== null) w.heading += turnTo(w.heading, Math.atan2(Math.cos(w.face), Math.sin(w.face))) * (1 - Math.exp(-7 * dt));
      }

      const weary = (1 - health) ** 1.2;
      const atWork = member.alive && !moving && w.path.length === 0;
      const high = w.task.startsWith('patch') || w.task.startsWith('seal') || w.task.startsWith('release');
      w.crouch = damp(w.crouch, atWork && w.task.startsWith('clear') ? 0.55 : 0, 6, dt);
      w.stoop = damp(w.stoop, member.alive ? 0.7 * weary + (atWork ? (high ? 0.1 : 0.55) : 0.05) : 0, 6, dt);
      const busy = Math.sin(w.phase * 1.7) * 0.22;
      w.reach = damp(w.reach, atWork ? (w.task.startsWith('patch') ? 2.3 : high ? 1.35 : 0.55) + busy : 0, 8, dt);
      figure.pose({ stoop: w.stoop, reach: w.reach, swing: moving ? Math.sin(w.phase) * (0.5 + 0.5 * health) : 0, crouch: w.crouch }, thin);

      // Lying on the back, arms at the sides, under a blanket.
      const f = w.fallen * w.fallen * (3 - 2 * w.fallen);
      figure.root.position.set(w.at.x, moving ? Math.abs(Math.sin(w.phase)) * 0.018 : 0, w.at.y);
      figure.root.rotation.y = w.heading;
      figure.root.scale.setScalar(FIGURE_SCALE);
      figure.body.rotation.x = -f * (Math.PI / 2);
      figure.body.position.set(0, f * 0.12, f * 0.45);
      figure.blanket.scale.setScalar(Math.max(0.001, clamp01(f * 3 - 2)));
      w.outside = w.at.length() > WALL_INNER + 0.4;
      figure.bubble.scale.setScalar(w.outside ? 1 : 0.001);
      figure.root.updateMatrixWorld(true);

      this.suits.setMatrixAt(i, figure.torso.matrixWorld);
      this.packs.setMatrixAt(i, figure.pack.matrixWorld);
      this.heads.setMatrixAt(i, figure.head.matrixWorld);
      this.eyes.setMatrixAt(i, figure.head.matrixWorld);
      this.hairs.setMatrixAt(i, figure.hair.matrixWorld);
      this.bubbles.setMatrixAt(i, figure.bubble.matrixWorld);
      this.blankets.setMatrixAt(i, figure.blanket.matrixWorld);
      figure.limbs.forEach((l, k) => this.limbs.setMatrixAt(i * 8 + k, l.matrixWorld));
      for (let k = 0; k < 2; k++) {
        this.boots.setMatrixAt(i * 2 + k, figure.boots[k]!.matrixWorld);
        this.hands.setMatrixAt(i * 2 + k, figure.hands[k]!.matrixWorld);
      }
    });
    this.bubbles.visible = this.workers.some((w) => w.outside);
    this.blankets.visible = this.workers.some((w) => w.fallen > 0.6);
    for (const mesh of this.group.children) (mesh as THREE.InstancedMesh).instanceMatrix.needsUpdate = true;
  }
}

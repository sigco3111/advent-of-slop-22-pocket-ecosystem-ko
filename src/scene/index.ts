import * as THREE from 'three';
import type { DomeScene, EventId, Snapshot } from '../sim/types';
import { OrbitCamera } from './camera';
import { Crew, type Work } from './crew';
import { createGarden } from './garden';
import { createLandscape } from './landscape';
import { createMachines } from './machines';
import { createShell, pointOnGlass } from './shell';
import { Ship } from './ship';
import { createPuffs, createStormDust } from './sprites';
import { BED_COUNT, clamp01, damp, disposeTree, lerp, noiseTexture, smooth } from './util';

/** Seconds for one slow turn of the light. A sol passes in a quarter of a second, so real days would flash. */
const LIGHT_CYCLE = 150;
const METEOR_SECONDS = 0.7;
const MAX_PATCHES = 6;

/** What the scene shows, as numbers that glide towards the simulation. */
const readings = (s: Snapshot) => {
  const event = (id: EventId) => s.events.find((e) => e.id === id);
  const strength = (id: EventId, warning: number) => {
    const e = event(id);
    return !e ? 0 : e.phase === 'warning' ? warning : 0.55 + 0.45 * e.severity;
  };
  return {
    lamps: clamp01(s.controls.lamps * s.power.supplied),
    failure: strength('lampFailure', 0.12),
    storm: strength('dustStorm', 0.14),
    blight: strength('blight', 0.12),
    share: clamp01(s.controls.potatoShare),
    potato: clamp01(s.crops.potatoGrowth),
    soy: clamp01(s.crops.soyGrowth),
    health: clamp01(s.crops.health),
    // 0.1 % is clean air, 5 % is deadly; the eye works in steps of ten times.
    haze: clamp01(Math.log(Math.max(s.air.co2Percent, 0.1) / 0.15) / Math.log(5 / 0.15)),
    dull: 1 - smooth(11.5, 18, s.air.o2KPa),
    frost: Math.max(1 - smooth(-4, 13, s.air.temperatureC), event('coldSnap') ? 0.1 : 0),
    chill: strength('coldSnap', 0.2),
    carbonated: clamp01(s.concrete.carbonatedFraction),
    panelDust: clamp01(s.power.panelDust),
    richness: clamp01((s.soil.organicCarbonKg / s.soil.startOrganicCarbonKg - 0.4) / 0.5) * 0.7 + 0.3 * clamp01(s.soil.nutrients),
    water: clamp01(s.water.litres / s.water.startLitres),
    crates: clamp01(s.food.daysLeft / 200),
    charge: clamp01(s.power.batteryKWh / s.power.capacityKWh),
    bubbles: clamp01(s.controls.electrolysis * s.power.supplied),
    scrubber: clamp01(s.controls.scrubber * s.power.supplied),
    soilCO2: clamp01(Math.abs(s.co2Flows.soil) / 8),
    wallCO2: clamp01(Math.abs(s.co2Flows.concrete) / 3),
    cropO2: clamp01(Math.max(0, s.o2Flows.crops) / 6),
    soilO2: clamp01(Math.abs(s.o2Flows.soil) / 6),
    sealed: s.concrete.sealed ? 1 : (s.actions.find((a) => a.id === 'sealConcrete')?.progress ?? 0),
  };
};
type Readings = ReturnType<typeof readings>;

export function createDomeScene(canvas: HTMLCanvasElement): DomeScene {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (cause) {
    throw new Error('This game needs WebGL 2, and this browser did not provide it.', { cause });
  }
  const coarse = matchMedia('(pointer: coarse)').matches;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const maxPixels = Math.min(devicePixelRatio, coarse ? 1.75 : 2);
  let pixelRatio = maxPixels;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  const orbit = new OrbitCamera(canvas);

  // Values shared by the shaders.
  const time = { value: 0 };
  const noise = { value: noiseTexture() as THREE.Texture };
  const number = (value = 0) => ({ value });
  const lampGlow = { value: new THREE.Color() };
  const daylight = number(1);
  const storm = number();
  const sky = {
    uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() }, uSunColor: { value: new THREE.Color() },
    uSunDirection: { value: new THREE.Vector3(0, 1, 0) }, uStorm: storm,
  };
  const shell = { frost: number(), crack: { value: new THREE.Vector4() }, haze: number(), dull: number(), carbonated: number(), sealed: number() };
  const crops = {
    potato: { growth: number(), health: number(1), blight: number() },
    soy: { growth: number(), health: number(1), blight: number() },
    share: number(), richness: number(1), beds: { value: Array.from({ length: BED_COUNT }, () => 0) },
    lampColor: { value: new THREE.Color(1, 0.78, 0.82) },
    motes: { soilCO2: number(), wallCO2: number(), cropO2: number(), soilO2: number() },
  };
  const pixels = number(1);
  const sway = number(1);
  const equipment = { panelDust: number(), bubbles: number() };

  scene.add(createLandscape(noise, sky), createShell(shell, { time, noise, lampGlow, daylight }, sky));
  const garden = createGarden(crops, { time, noise, sway, pixels });
  const machines = createMachines(equipment, { time, noise });
  const crew = new Crew();
  const ship = new Ship(time);
  const gas = createPuffs(time, { count: 70, speed: 0.75, reach: 3.1, size: 0.42, spread: 0.24, opacity: 0.8, color: 0xf4ece0 });
  const wind = number();
  const dustColor = { value: new THREE.Color() };
  const stormDust = createStormDust({ uWind: wind, uStorm: storm, uDust: dustColor, uNoise: noise });
  scene.add(garden.group, machines.group, crew.group, ship.group, gas.mesh, stormDust);

  // Repaired places keep a metal plate.
  const plates = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.2, 0.22, 0.05, 6),
    new THREE.MeshStandardMaterial({ color: 0xc8683c, roughness: 0.5, metalness: 0.3 }), MAX_PATCHES,
  );
  plates.count = 0;
  plates.frustumCulled = false;
  scene.add(plates);

  // A streak that fades to nothing at the tail.
  const streak = new THREE.CylinderGeometry(0.01, 0.055, 6, 8, 6, true).translate(0, 3, 0);
  const along = streak.getAttribute('position');
  streak.setAttribute('color', new THREE.Float32BufferAttribute(
    Array.from({ length: along.count }, (_, i) => Array<number>(3).fill((1 - along.getY(i) / 6) ** 2)).flat(), 3));
  const meteor = new THREE.Mesh(
    streak,
    new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, color: new THREE.Color(5, 3.2, 1.6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  meteor.visible = false;
  scene.add(meteor);

  // Light: one sun with soft shadows, sky fill, and the glow of the lamps.
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(coarse ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 5, far: 60 });
  sun.shadow.radius = 3;
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.0004;
  const fill = new THREE.HemisphereLight(0xffffff, 0x8a4a2c, 1);
  const lampLight = new THREE.PointLight(0xffd0d6, 0, 11, 1.4);
  lampLight.position.set(0, 3.1, 0);
  scene.add(sun, fill, lampLight);
  scene.fog = new THREE.FogExp2(0xffffff, 0.01);

  // Reflections for metal and wet surfaces, from a tiny painted sky.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x6b4632);
  studio.add(
    new THREE.Mesh(new THREE.SphereGeometry(30, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xc09a7a, side: THREE.BackSide })),
    new THREE.Mesh(new THREE.BoxGeometry(14, 1, 7).translate(-6, 20, -4), new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 6.4, 5.6) })),
  );
  const environment = pmrem.fromScene(studio, 0.03);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.45;
  disposeTree(studio);
  pmrem.dispose();

  let now: Readings | null = null;
  let lastSol = 0;
  let meteorKey = '';
  let meteorAge = -1;
  const meteorFrom = new THREE.Vector3();
  let crackAngle = 1;
  let crackNormal = new THREE.Vector3(1, 0, 0);
  let crackOpen = false;
  let fanAngle = 0;
  let wander = 0;
  let frames = 0;
  let slow = 0;
  let farewell = 0;
  let disposed = false;

  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0 || height === 0) return; // Hidden: the observer calls again when it is laid out.
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    orbit.setSize(width, height);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  const openCrack = () => {
    // On the side the player is looking at, so that nobody has to search for the hole.
    crackAngle = orbit.yaw + 0.5;
    const { point, normal } = pointOnGlass(new THREE.Vector3(Math.cos(crackAngle) * 0.86, 0.5, Math.sin(crackAngle) * 0.86));
    shell.crack.value.set(point.x, point.y, point.z, 0);
    crackNormal = normal;
    gas.origin.copy(point);
    gas.direction.copy(normal);
    meteorFrom.copy(point).addScaledVector(normal, 3).add(new THREE.Vector3(Math.cos(orbit.yaw + 1.9) * 12, 8, Math.sin(orbit.yaw + 1.9) * 12));
    crackOpen = true;
  };
  const closeCrack = () => {
    crackOpen = false;
    const slot = plates.count % MAX_PATCHES;
    const p = shell.crack.value;
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), crackNormal), new THREE.Vector3(1, 1, 1));
    plates.setMatrixAt(slot, m);
    plates.instanceMatrix.needsUpdate = true;
    plates.count = Math.min(MAX_PATCHES, plates.count + 1);
  };

  const startOver = () => {
    crew.reset();
    ship.reset();
    plates.count = 0;
    crackOpen = false;
    shell.crack.value.w = 0;
    meteorKey = '';
    meteorAge = -1;
    farewell = 0;
    now = null;
  };

  const update = (snapshot: Snapshot, dt: number, running: boolean) => {
    if (disposed) throw new Error('Scene: update called after dispose');
    if (!Number.isFinite(dt) || dt < 0) throw new Error(`Scene: update got dt = ${dt}`);
    const step = Math.min(dt, 0.1);
    const quiet = calm.matches;
    const pace = (running ? 1 : 0.3) * (quiet ? 0.35 : 1);
    if (snapshot.sol < lastSol) startOver();
    lastSol = snapshot.sol;

    const target = readings(snapshot);
    for (const [key, value] of Object.entries(target)) {
      if (!Number.isFinite(value)) throw new Error(`Scene: the snapshot gives ${key} = ${value}`);
    }
    if (!now) now = { ...target };
    else {
      const rates: Partial<Record<keyof Readings, number>> = { storm: 1.1, blight: 1, haze: 2, frost: 1.6, chill: 1.2, share: 2.5, potato: 3, soy: 3, health: 2, lamps: 6, sealed: 8 };
      for (const key of Object.keys(target) as (keyof Readings)[]) now[key] = damp(now[key], target[key], rates[key] ?? 3, step);
    }
    const s = now;

    time.value += step * pace;
    wind.value += step * (running ? 1 : 0.25) * (quiet ? 0.12 : 1);
    wander += step * pace * (0.1 + s.scrubber * 14);
    fanAngle = wander % (Math.PI * 2);

    // Light and weather.
    const turn = quiet ? 0.2 : (time.value / LIGHT_CYCLE + 0.17) % 1;
    const dusk = 0.12 + 0.88 * (0.5 - 0.5 * Math.cos(turn * Math.PI * 2));
    const day = lerp(1, 0.3, dusk) * (1 - 0.72 * s.storm);
    daylight.value = day;
    storm.value = s.storm;
    const elevation = lerp(0.72, 0.4, dusk);
    const bearing = 2.9 + 0.35 * Math.sin(turn * Math.PI * 2);
    sky.uSunDirection.value.set(Math.cos(bearing) * Math.cos(elevation), Math.sin(elevation), Math.sin(bearing) * Math.cos(elevation));
    sun.position.copy(sky.uSunDirection.value).multiplyScalar(28);
    sun.color.set(0xfff0dc).lerp(COLORS.dusk, dusk * 0.75).lerp(COLORS.storm, s.storm * 0.7).lerp(COLORS.cold, s.chill * 0.3);
    sun.intensity = 3.0 * lerp(1, 0.4, dusk) * (1 - 0.85 * s.storm);
    fill.color.set(0xf2d3bb).lerp(COLORS.night, dusk * 0.7).lerp(COLORS.cold, s.chill * 0.5);
    fill.intensity = 0.72 * lerp(1, 0.6, dusk) * (1 - 0.45 * s.storm);
    scene.environmentIntensity = 0.3 * day;
    sky.uHorizon.value.set(0xd9a47c).lerp(COLORS.duskHorizon, dusk * 0.9).lerp(COLORS.stormHorizon, s.storm * 0.9);
    sky.uZenith.value.set(0xa8785c).lerp(COLORS.duskZenith, dusk * 0.95).lerp(COLORS.stormZenith, s.storm * 0.95);
    sky.uSunColor.value.copy(sun.color).multiplyScalar(lerp(1, 0.5, dusk));
    const fog = scene.fog as THREE.FogExp2;
    fog.color.copy(sky.uHorizon.value);
    fog.density = lerp(0.0085, 0.026, s.storm);
    dustColor.value.set(0xc98254).multiplyScalar(0.35 + 0.65 * day);

    // Lamps. In a failure some bars dim and others waver slowly, never faster than about once a second.
    let total = 0;
    for (let k = 0; k < BED_COUNT; k++) {
      const hit = clamp01(s.failure * BED_COUNT * 1.05 - ((k * 5 + 2) % BED_COUNT));
      const waver = quiet ? 0 : 0.5 + 0.5 * Math.sin(time.value * (3.1 + k * 0.37) + k * 2.1);
      const level = s.lamps * lerp(1, 0.06 + 0.22 * waver * waver, hit);
      crops.beds.value[k] = level;
      total += level / BED_COUNT;
    }
    const dimmed = 1 - 0.35 * s.dull;
    lampLight.intensity = total * 9 * dimmed;
    crops.lampColor.value.setRGB(1.5, 1.08, 1.16).multiplyScalar(dimmed * 0.42);
    lampGlow.value.setRGB(1, 0.76, 0.8).multiplyScalar(total);

    // Garden.
    crops.share.value = s.share;
    garden.setShare(s.share);
    crops.potato.growth.value = s.potato;
    crops.soy.growth.value = s.soy;
    crops.potato.health.value = crops.soy.health.value = s.health;
    crops.potato.blight.value = s.blight;
    crops.richness.value = s.richness;
    crops.motes.soilCO2.value = s.soilCO2;
    crops.motes.wallCO2.value = s.wallCO2;
    crops.motes.cropO2.value = s.cropO2;
    crops.motes.soilO2.value = s.soilO2;
    sway.value = quiet ? 0 : 1;
    pixels.value = (canvas.clientHeight * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(orbit.camera.fov / 2)));

    // Dome.
    shell.haze.value = s.haze;
    shell.dull.value = s.dull;
    shell.frost.value = s.frost;
    shell.carbonated.value = s.carbonated;
    shell.sealed.value = s.sealed;
    equipment.panelDust.value = s.panelDust;
    equipment.bubbles.value = s.bubbles;
    const release = snapshot.actions.find((a) => a.id === 'releaseO2');
    machines.set({ water: s.water, crates: s.crates, charge: s.charge, reserve: release?.usesLeft ?? 3, fanAngle, time: quiet ? 0 : time.value });

    // Meteorite: streak, crack, leak, plate.
    const strike = snapshot.events.find((e) => e.id === 'meteorite' && e.phase === 'active');
    if (strike) {
      const key = String(strike.startSol);
      if (key !== meteorKey) {
        if (crackOpen) closeCrack();
        meteorKey = key;
        openCrack();
        meteorAge = quiet ? METEOR_SECONDS : 0;
      }
    } else if (crackOpen) closeCrack();
    if (meteorAge >= 0 && meteorAge < METEOR_SECONDS) {
      meteorAge += step;
      const t = clamp01(meteorAge / METEOR_SECONDS);
      const end = gas.origin;
      meteor.position.lerpVectors(meteorFrom, end, t);
      meteor.quaternion.setFromUnitVectors(UP, meteorFrom.clone().sub(end).normalize());
      meteor.visible = t < 1;
    } else meteor.visible = false;
    const hitYet = meteorAge >= METEOR_SECONDS;
    const patching = snapshot.actions.find((a) => a.id === 'patchLeak')?.progress ?? 0;
    const open = strike && crackOpen && hitYet ? 1 - 0.8 * patching : 0;
    shell.crack.value.w = damp(shell.crack.value.w, open, open ? 14 : 5, step);
    gas.amount.value = open * (0.4 + 0.6 * (strike?.severity ?? 0));
    gas.mesh.visible = open > 0;

    // People.
    const active = snapshot.actions.find((a) => a.progress !== null);
    const work: Work = active ? { id: active.id, progress: active.progress! } : null;
    crew.update(snapshot.crew, work, crackAngle, s.share, step * (running ? 1 : 0.35), quiet ? 0.7 : 1);

    // Rescue.
    if (snapshot.status === 'won') {
      const a = orbit.yaw + Math.PI + 0.62;
      ship.arrive(Math.cos(a) * 11, Math.sin(a) * 11, quiet);
    }
    ship.update(step);
    farewell = damp(farewell, snapshot.status === 'won' ? 1 : 0, 1.2, step);

    orbit.update(step, quiet, farewell);
    // The shadows move slowly: every second frame is enough.
    if (frames++ % 2 === 0) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, orbit.camera);

    // Keep the frame rate on weak devices by drawing fewer pixels.
    if (dt > 0 && dt < 0.25) slow = lerp(slow, dt > 0.021 ? 1 : 0, 0.02);
    if (slow > 0.6 && pixelRatio > 1 && frames > 90) {
      pixelRatio = Math.max(1, pixelRatio * 0.82);
      slow = 0;
      frames = 0;
      resize();
    }
  };

  return {
    update,
    setViewport: (rect) => orbit.setRect(rect),
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      orbit.dispose();
      disposeTree(scene);
      sun.dispose();
      noise.value.dispose();
      environment.dispose();
      renderer.dispose();
    },
  };
}

const UP = new THREE.Vector3(0, 1, 0);
const COLORS = {
  dusk: new THREE.Color(0xff9a5c), night: new THREE.Color(0x7d8fb3), storm: new THREE.Color(0xc06a3a), cold: new THREE.Color(0xa9c8ea),
  duskHorizon: new THREE.Color(0x8c5a50), duskZenith: new THREE.Color(0x2e2f45),
  stormHorizon: new THREE.Color(0x6e4c36), stormZenith: new THREE.Color(0x4a3324),
};

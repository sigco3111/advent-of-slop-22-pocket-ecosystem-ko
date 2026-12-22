import * as THREE from 'three';
import { clamp01, damp, lerp } from './util';

const DISTANCE = 21;
/** Radius around the target that must stay in view at zoom 1. */
const FRAME = 7.1;
const PITCH = { min: 0.12, max: 1.25, start: 0.4 };
const ZOOM = { min: 0.75, max: 2.6 };

/** Orbit by drag, zoom by wheel or pinch, centred in the free part of the window. */
export class OrbitCamera {
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.5, 260);
  yaw = Math.PI / 2 - 0.12;
  private pitch = PITCH.start;
  private zoom = 1;
  private yawTo = this.yaw;
  private pitchTo = this.pitch;
  private zoomTo = 1;
  private size = { width: 1, height: 1 };
  private rect: { x: number; y: number; width: number; height: number } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private untouched = 0;
  private abort = new AbortController();

  constructor(private canvas: HTMLCanvasElement) {
    const signal = this.abort.signal;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.pinch = 0;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    }, { signal });
    canvas.addEventListener('pointermove', (e) => {
      const last = this.pointers.get(e.pointerId);
      if (!last) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.untouched = 0;
      if (this.pointers.size === 1) {
        this.yawTo += dx * 0.0065;
        this.pitchTo = THREE.MathUtils.clamp(this.pitchTo + dy * 0.005, PITCH.min, PITCH.max);
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const spread = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (this.pinch > 0) this.setZoom((this.zoomTo * spread) / this.pinch);
        this.pinch = spread;
      }
    }, { signal });
    const release = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      this.pinch = 0;
      if (this.pointers.size === 0) canvas.style.cursor = 'grab';
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(type, release, { signal });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      this.setZoom(this.zoomTo * Math.exp(-THREE.MathUtils.clamp(pixels, -120, 120) * (e.ctrlKey ? 0.01 : 0.0016)));
      this.untouched = 0;
    }, { signal, passive: false });
  }

  private setZoom(z: number) {
    this.zoomTo = THREE.MathUtils.clamp(z, ZOOM.min, ZOOM.max);
  }

  setSize(width: number, height: number) {
    this.size = { width, height };
  }

  setRect(rect: { x: number; y: number; width: number; height: number }) {
    for (const [key, value] of Object.entries(rect)) {
      if (!Number.isFinite(value)) throw new Error(`Scene: setViewport got ${key} = ${value}`);
    }
    if (rect.width <= 0 || rect.height <= 0) throw new Error(`Scene: setViewport got an empty area, ${rect.width} by ${rect.height}`);
    this.rect = { ...rect };
  }

  /** `farewell` 0..1 widens the view for the rescue ship. */
  update(dt: number, still: boolean, farewell: number) {
    this.untouched += dt;
    const idle = still ? 0 : 0.018 * clamp01((this.untouched - 3) / 4);
    this.yawTo += Math.sin(performance.now() / 14000) * idle * dt;
    this.yaw = damp(this.yaw, this.yawTo, 10, dt);
    this.pitch = damp(this.pitch, this.pitchTo, 10, dt);
    this.zoom = damp(this.zoom, this.zoomTo, 9, dt);

    const { width, height } = this.size;
    const rect = this.rect ?? { x: 0, y: 0, width, height };
    // Same distance and perspective in any window; the field of view does the fitting.
    const pixels = (Math.min(rect.width, rect.height) / 2) * lerp(1, 0.78, farewell) * Math.min(1, this.zoom);
    const focal = (pixels * DISTANCE) / FRAME;
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / 2 / focal));
    this.camera.aspect = width / height;
    const dx = rect.x + rect.width / 2 - width / 2;
    const dy = rect.y + rect.height / 2 - height / 2;
    this.camera.setViewOffset(width, height, -dx, -dy, width, height);

    // Past zoom 1 the camera really moves in, and looks lower, at the beds.
    const near = Math.max(1, this.zoom);
    const distance = DISTANCE / near ** 0.85;
    const targetY = lerp(1.55, 0.9, clamp01((near - 1) / 1.2)) + farewell * 0.9;
    const flat = Math.cos(this.pitch) * distance;
    this.camera.position.set(Math.cos(this.yaw) * flat, targetY + Math.sin(this.pitch) * distance, Math.sin(this.yaw) * flat);
    this.camera.lookAt(0, targetY, 0);
    this.camera.updateMatrixWorld();
  }

  dispose() {
    this.abort.abort();
    this.canvas.style.touchAction = '';
    this.canvas.style.cursor = '';
  }
}

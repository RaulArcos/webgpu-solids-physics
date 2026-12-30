import type { Vec3 } from 'webgpu-solids-physics';
import type { Water } from 'webgpu-water-physics';
import { clamp01 } from '../shared/shapes';

/** Seconds that it trails behind. */
const LAG = 0.35;
/** Metres that it trails behind at most, however fast the subject is. */
const LEASH = 4;
/** Metres from which it glides to another subject instead. */
const JUMP = 25;
/** Seconds it takes to get behind a truck or a boat, and degrees that it stays beside it. */
const CHASE_LAG = 0.9;
const CHASE_ANGLE = 16;
/** Milliseconds without chasing after it was turned by hand. */
const DRAG_PAUSE = 4000;
/** m/s from which it starts to chase, and further until it does so with full strength. */
const CHASE_SPEED = [0.6, 2.6] as const;
const ZOOM_RANGE = [0.12, 9] as const;

export interface CameraGoal {
  readonly azimuth?: number;
  readonly elevation?: number;
  readonly zoom?: number;
}

/** What it follows. Without a heading, it does not turn along. */
export interface Subject {
  readonly speed: number;
  readonly heading?: number;
}

/** Follows a machine, and looks over the shoulder of the driver. */
export class ChaseCamera {
  /** Where it is going. Dragging or scrolling cancels it. */
  goal: CameraGoal | null = null;
  readonly #camera: Water['camera'];
  /** Zoom of the camera for a zoom of 1 here. */
  readonly #scale: number;
  #lastDrag = -Infinity;

  constructor(camera: Water['camera'], scale = 1) {
    this.#camera = camera;
    this.#scale = scale;
  }

  get zoom(): number {
    return this.#camera.zoom / this.#scale;
  }

  set zoom(value: number) {
    this.#camera.zoom = value * this.#scale;
  }

  /** The visitor turned it. */
  drag(): void {
    this.#lastDrag = performance.now();
  }

  /** The visitor scrolled by so many pixels. */
  scroll(pixels: number): void {
    this.goal = null;
    const zoom = this.zoom * Math.exp(-pixels * 0.0012);
    this.zoom = Math.min(Math.max(zoom, ZOOM_RANGE[0]), ZOOM_RANGE[1]);
  }

  /** Call every frame. Without a subject it looks at `target`. */
  update(elapsed: number, target: Vec3, subject: Subject | null): void {
    const camera = this.#camera;
    const share = 1 - Math.exp(-elapsed / LAG);
    const at = camera.target;
    const gap = Math.hypot(...target.map((value, axis) => value - at[axis]!));
    const isFast = subject !== null && gap < JUMP;
    const catchUp = isFast ? Math.max(share, 1 - LEASH / gap) : share;
    camera.target = [0, 1, 2].map(
      (axis) => at[axis]! + (target[axis]! - at[axis]!) * catchUp,
    ) as unknown as Vec3;
    if (subject) this.#chase(elapsed, subject);
    if (!this.goal) return;
    const { zoom = this.zoom, azimuth, elevation } = this.goal;
    this.zoom *= (zoom / this.zoom) ** share;
    if (elevation !== undefined) camera.elevation += (elevation - camera.elevation) * share;
    if (azimuth !== undefined) camera.azimuth += turnTo(camera.azimuth, azimuth) * share;
    if (Math.abs(this.zoom / zoom - 1) < 0.005) this.goal = null;
  }

  #chase(elapsed: number, { speed, heading }: Subject): void {
    if (heading === undefined || performance.now() - this.#lastDrag < DRAG_PAUSE) return;
    const [from, to] = CHASE_SPEED;
    const share = clamp01((speed - from) / (to - from)) * (1 - Math.exp(-elapsed / CHASE_LAG));
    if (share === 0) return;
    const behind = (Math.atan2(-Math.cos(heading), Math.sin(heading)) * 180) / Math.PI;
    this.#camera.azimuth += turnTo(this.#camera.azimuth, behind + CHASE_ANGLE) * share;
  }
}

/** Degrees of the shorter way from one direction to another. */
const turnTo = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

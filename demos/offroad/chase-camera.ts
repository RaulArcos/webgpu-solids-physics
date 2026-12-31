import { rotateVector, rotationAround, type Pose, type Vec3 } from 'webgpu-solids-physics';
import type { Water } from 'webgpu-water-physics';
import { clamp01, mix } from '../shared/shapes';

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
/** Seconds that the head of a driver takes to follow the bumps, and to look ahead again after a look around. */
const HEAD_LAG = 0.07;
const LOOK_LAG = 0.5;
/** Degrees that a driver looks down, and from the bottom of the picture to the top. */
const LOOK_DOWN = 5;
const FIELD_OF_VIEW = { start: 62, min: 30, max: 90 } as const;
/** Elevation of the camera that stands for looking ahead, so that dragging can go both ways from there. */
const LEVEL = 45;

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
  #riding: Riding | null = null;
  #fieldOfView: number = FIELD_OF_VIEW.start;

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
    if (this.#riding) {
      const wanted = this.#fieldOfView * Math.exp(pixels * 0.0008);
      this.#fieldOfView = Math.min(Math.max(wanted, FIELD_OF_VIEW.min), FIELD_OF_VIEW.max);
      return;
    }
    this.goal = null;
    const zoom = this.zoom * Math.exp(-pixels * 0.0012);
    this.zoom = Math.min(Math.max(zoom, ZOOM_RANGE[0]), ZOOM_RANGE[1]);
  }

  /** Call every frame. Without a subject it looks at `target`. */
  update(elapsed: number, target: Vec3, subject: Subject | null): void {
    const camera = this.#camera;
    this.#getOff();
    const share = 1 - Math.exp(-elapsed / LAG);
    const at = camera.target;
    const gap = Math.hypot(...target.map((value, axis) => value - at[axis]!));
    const isNear = subject !== null && gap < JUMP;
    // Something fast is followed closer in time, so that it is never further ahead than the leash.
    const along = isNear
      ? 1 - Math.exp(-elapsed * Math.max(1 / LAG, subject.speed / LEASH))
      : share;
    camera.target = [along, share, along].map((part, axis) =>
      mix(at[axis]!, target[axis]!, part),
    ) as unknown as Vec3;
    if (subject) this.#chase(elapsed, subject);
    if (!this.goal) return;
    const { zoom = this.zoom, azimuth, elevation } = this.goal;
    this.zoom *= (zoom / this.zoom) ** share;
    if (elevation !== undefined) camera.elevation += (elevation - camera.elevation) * share;
    if (azimuth !== undefined) camera.azimuth += turnTo(camera.azimuth, azimuth) * share;
    if (Math.abs(this.zoom / zoom - 1) < 0.005) this.goal = null;
  }

  /** Call every frame instead of `update` to look out of a seat, which looks along +X of its own axes. */
  ride(elapsed: number, seat: Pose): void {
    const camera = this.#camera;
    if (!this.#riding) {
      const { azimuth, elevation } = camera;
      this.#riding = { azimuth, elevation, ...axesOf(seat) };
      camera.azimuth = 0;
      camera.elevation = LEVEL;
    }
    const riding = this.#riding;
    if (performance.now() - this.#lastDrag > DRAG_PAUSE) {
      const back = 1 - Math.exp(-elapsed / LOOK_LAG);
      camera.azimuth += turnTo(camera.azimuth, 0) * back;
      camera.elevation += (LEVEL - camera.elevation) * back;
    }
    // The seat shakes with the machine, but the head stays calmer.
    const share = 1 - Math.exp(-elapsed / HEAD_LAG);
    const now = axesOf(seat);
    riding.ahead = blend(riding.ahead, now.ahead, share);
    riding.up = blend(riding.up, now.up, share);
    const { ahead, up } = riding;
    const right = cross(ahead, up);
    const nod = rotationAround(right, camera.elevation - LEVEL - LOOK_DOWN);
    const turn = rotationAround(up, -camera.azimuth);
    camera.eye = {
      position: seat.position,
      direction: rotateVector(turn, rotateVector(nod, ahead)),
      up,
      fieldOfView: this.#fieldOfView,
    };
    // For when the visitor gets off again.
    camera.target = seat.position;
  }

  #getOff(): void {
    if (!this.#riding) return;
    this.#camera.eye = null;
    this.#camera.azimuth = this.#riding.azimuth;
    this.#camera.elevation = this.#riding.elevation;
    this.#riding = null;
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

/** What it remembers while it looks out of a seat. */
interface Riding {
  /** Of the camera before that. */
  readonly azimuth: number;
  readonly elevation: number;
  /** How the head is held. */
  ahead: Vec3;
  up: Vec3;
}

const axesOf = ({ rotation }: Pose) => ({
  ahead: rotateVector(rotation, [1, 0, 0]),
  up: rotateVector(rotation, [0, 1, 0]),
});

const blend = (from: Vec3, to: Vec3, share: number): Vec3 => [
  mix(from[0], to[0], share),
  mix(from[1], to[1], share),
  mix(from[2], to[2], share),
];

const cross = ([ax, ay, az]: Vec3, [bx, by, bz]: Vec3): Vec3 => [
  ay * bz - az * by,
  az * bx - ax * bz,
  ax * by - ay * bx,
];

/** Degrees of the shorter way from one direction to another. */
const turnTo = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

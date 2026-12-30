import { rotateVector, type Body, type Vec3 } from 'webgpu-solids-physics';

/** m/s. Anything faster means that it was put somewhere else. */
const FASTEST = 90;
/** Seconds over which the speed is averaged, as poses come back from the GPU unevenly. */
const SPEED_SECONDS = 0.08;
/** Seconds without a new pose after which it is standing still. */
const NEWS_SECONDS = 0.3;

/** How fast something with a pose from the GPU really moves, whatever its wheels do. */
export class Speedometer {
  velocity: Vec3 = [0, 0, 0];
  /** Radians per second to the left. */
  turning = 0;
  readonly #body: Body;
  #last: Vec3;
  #lastHeading: number;
  #sinceNews = 0;

  constructor(body: Body) {
    this.#body = body;
    this.#last = body.position;
    this.#lastHeading = headingOf(body);
  }

  /** m/s over the ground. */
  get speed(): number {
    return Math.hypot(this.velocity[0], this.velocity[2]);
  }

  /** Call every frame. */
  update(elapsed: number): void {
    const { position } = this.#body;
    this.#sinceNews += elapsed;
    const isNews = position.some((value, axis) => value !== this.#last[axis]);
    if (elapsed <= 0 || (!isNews && this.#sinceNews < NEWS_SECONDS)) return;
    const passed = this.#sinceNews;
    const now = position.map((value, axis) => (value - this.#last[axis]!) / passed);
    const heading = headingOf(this.#body);
    const turned = heading - this.#lastHeading;
    this.#sinceNews = 0;
    this.#last = [...position];
    this.#lastHeading = heading;
    if (Math.hypot(...now) > FASTEST) return;
    const share = 1 - Math.exp(-passed / SPEED_SECONDS);
    this.velocity = this.velocity.map(
      (speed, axis) => speed + (now[axis]! - speed) * share,
    ) as unknown as Vec3;
    const rate = Math.atan2(Math.sin(turned), Math.cos(turned)) / passed;
    this.turning += (rate - this.turning) * share;
  }
}

/** Radians to the left of the x axis. */
export function headingOf({ rotation = [0, 0, 0, 1] }: Body): number {
  const [x, , z] = rotateVector(rotation, [1, 0, 0]);
  return Math.atan2(-z, x);
}

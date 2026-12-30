import type { Body, Vec3 } from 'webgpu-solids-physics';

/** m/s. Anything faster means that it was put somewhere else. */
const FASTEST = 30;
/** Seconds over which the speed is averaged, as poses come back from the GPU unevenly. */
const SPEED_SECONDS = 0.08;
/** Seconds without a new pose after which it is standing still. */
const NEWS_SECONDS = 0.3;

/** How fast something with a pose from the GPU really moves, whatever its wheels do. */
export class Speedometer {
  velocity: Vec3 = [0, 0, 0];
  readonly #body: Body;
  #last: Vec3;
  #sinceNews = 0;

  constructor(body: Body) {
    this.#body = body;
    this.#last = body.position;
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
    this.#sinceNews = 0;
    this.#last = [...position];
    if (Math.hypot(...now) > FASTEST) return;
    const share = 1 - Math.exp(-passed / SPEED_SECONDS);
    this.velocity = this.velocity.map(
      (speed, axis) => speed + (now[axis]! - speed) * share,
    ) as unknown as Vec3;
  }
}

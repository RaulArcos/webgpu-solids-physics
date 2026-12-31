import { rotateVector, type Body, type Vec3 } from 'webgpu-solids-physics';

/** Seconds that the motion is averaged over, as the ground shakes a machine. */
const SPEED_SECONDS = 0.05;

/** How fast something really moves, whatever its wheels do. */
export class Speedometer {
  velocity: Vec3 = [0, 0, 0];
  /** Radians per second to the left. */
  turning = 0;
  readonly #body: Body;

  constructor(body: Body) {
    this.#body = body;
  }

  /** m/s over the ground. */
  get speed(): number {
    return Math.hypot(this.velocity[0], this.velocity[2]);
  }

  /** Call every frame. */
  update(elapsed: number): void {
    const { motion, parked } = this.#body;
    if (!motion || elapsed <= 0) return;
    const now: Vec3 = parked ? [0, 0, 0] : motion.velocity;
    const share = 1 - Math.exp(-elapsed / SPEED_SECONDS);
    this.velocity = this.velocity.map(
      (speed, axis) => speed + (now[axis]! - speed) * share,
    ) as unknown as Vec3;
    this.turning += ((parked ? 0 : motion.spin[1]) - this.turning) * share;
  }
}

/** Radians to the left of the x axis. */
export function headingOf({ rotation = [0, 0, 0, 1] }: Body): number {
  const [x, , z] = rotateVector(rotation, [1, 0, 0]);
  return Math.atan2(-z, x);
}

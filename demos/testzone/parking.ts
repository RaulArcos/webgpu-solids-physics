import type { Body } from 'webgpu-solids-physics';
import { LAND_MACHINES, type LandFleet } from './fleet';

/** Seconds that a machine gets to settle before it is parked. */
const SETTLES = 3;
/** Metres from a machine at work at which its digging, dumping or driving may move another one. */
const REACH = 9;

/** Parks the machines that nobody uses. The ground below them can then rest, which saves a lot of work. */
export class Parking {
  readonly #bodies: readonly Body[];
  readonly #idle = new Map<Body, number>();

  constructor(fleet: LandFleet) {
    this.#bodies = LAND_MACHINES.map((name) => fleet[name].body);
  }

  /** Call every frame with the machines on land that are in use. */
  update(active: readonly Body[], elapsed: number): void {
    for (const body of this.#bodies) {
      const isNear = active.some(
        ({ position: [x, , z] }) => Math.hypot(x - body.position[0], z - body.position[2]) < REACH,
      );
      const idle = isNear ? 0 : (this.#idle.get(body) ?? 0) + elapsed;
      this.#idle.set(body, idle);
      body.parked = idle > SETTLES;
    }
  }

  /** Call when the machines were put somewhere else. */
  reset(): void {
    this.#idle.clear();
    for (const body of this.#bodies) body.parked = false;
  }
}

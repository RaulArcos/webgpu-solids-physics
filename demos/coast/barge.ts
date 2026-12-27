import {
  rotateVector,
  type Mesh,
  type Model,
  type Quaternion,
  type Vec3,
} from 'webgpu-solids-physics';
import type { BoxCollider } from 'webgpu-water-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { Box, Obstacle } from '../excavator/skip';
import { BERTH, DRAUGHT, HULL, QUAY, SEA_LEVEL } from './landscape';

/** What the skipper does, each from -1 to 1. */
export interface Helm {
  /** Ahead. */
  throttle: number;
  /** To the left. */
  rudder: number;
}

const DENSITY = (1000 * DRAUGHT) / HULL[1];
const WALL = 0.38;
/** The wheelhouse stands on a gantry over the stern, so the hold runs all the way below it. */
const CABIN = { x: -3.1, from: 1.75, to: 3.35, length: 1.3 } as const;

const GRAVITY = 9.81;
const THRUST = 26_000;
const STEERING = 42_000;
/** The mooring lines, in N/m and N per m/s. */
const LINE_STIFFNESS = 60_000;
const LINE_DAMPING = 16_000;
const FENDER_STIFFNESS = 60_000;
const FENDER_DAMPING = 14_000;
/**
 * Seconds per frame up to which lines and fenders have their full strength. They act on a position
 * from a few frames ago. The longer that is, the softer they must be, or they rock the boat.
 */
const FULL_STRENGTH_FRAME = 1 / 60;
/** Hands off for this long near the berth, and it ties up again. */
const TIE_UP_SECONDS = 1.5;
const BERTH_REACH = 1.6;
/** Seconds over which the scale averages, since the waves throw the cargo up and down. */
const WEIGHING_SECONDS = 2;

/** An open steel box that floats, with an engine: a cargo boat to pour things into. */
export class Barge implements Obstacle {
  readonly collider: BoxCollider = {
    shape: 'box',
    position: [BERTH[0], SEA_LEVEL - DRAUGHT + HULL[1] / 2, BERTH[1]],
    rotation: [0, 0, 0, 1],
    size: HULL,
    density: DENSITY,
    hollow: true,
    visible: false,
  };
  readonly model: Model = { mesh: drawBarge(), body: this.collider };
  readonly min: Vec3 = [-HULL[0] / 2, -HULL[1] / 2, -HULL[2] / 2];
  readonly max: Vec3 = [HULL[0] / 2, HULL[1] / 2, HULL[2] / 2];
  readonly walls: readonly Box[];
  moored = true;
  #last: Vec3 = this.collider.position;
  #velocity: Vec3 = [0, 0, 0];
  #idle = 0;
  #cargo = 0;
  /** Average seconds per frame. */
  #frame = FULL_STRENGTH_FRAME;

  constructor() {
    const [w, h, d] = this.max;
    const wall = (min: Vec3, max: Vec3): Box => ({ min, max });
    this.walls = [
      wall([-w, -h, -d], [w, -h + WALL, d]),
      wall([-w, -h, -d], [-w + WALL, h, d]),
      wall([w - WALL, -h, -d], [w, h, d]),
      wall([-w, -h, -d], [w, h, -d + WALL]),
      wall([-w, -h, d - WALL], [w, h, d]),
      wall([CABIN.x - CABIN.length / 2, CABIN.from, -d], [CABIN.x + CABIN.length / 2, CABIN.to, d]),
    ];
  }

  get heading(): number {
    const [x, , z] = rotateVector(this.#rotation, [1, 0, 0]);
    return Math.atan2(-z, x);
  }

  /** m/s */
  get speed(): number {
    return Math.hypot(this.#velocity[0], this.#velocity[2]);
  }

  /** What is in the hold, in kg. */
  get cargo(): number {
    return this.#cargo;
  }

  get #rotation(): Quaternion {
    return this.collider.rotation!;
  }

  toLocal(point: Vec3): Vec3 {
    const [x, y, z] = this.collider.position;
    const [qx, qy, qz, qw] = this.#rotation;
    return rotateVector([-qx, -qy, -qz, qw], [point[0] - x, point[1] - y, point[2] - z]);
  }

  reset(): void {
    this.moored = true;
    this.#cargo = this.#idle = 0;
    this.#velocity = [0, 0, 0];
    this.#last = this.collider.position;
  }

  /** Call every frame. `weight` is what presses down on it, in N. */
  update({ throttle, rudder }: Helm, weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    const { position } = this.collider;
    this.#frame += (elapsed - this.#frame) * 0.1;
    const damping = Math.min(FULL_STRENGTH_FRAME / this.#frame, 1);
    const stiffness = damping ** 2;
    const share = 1 - Math.exp(-elapsed / 0.15);
    this.#velocity = [0, 1, 2].map((axis) => {
      const now = (position[axis]! - this.#last[axis]!) / elapsed;
      return this.#velocity[axis]! + (now - this.#velocity[axis]!) * share;
    }) as unknown as Vec3;
    this.#last = position;
    const pressing = Math.max(weight / GRAVITY, 0);
    this.#cargo += (pressing - this.#cargo) * (1 - Math.exp(-elapsed / WEIGHING_SECONDS));

    const isDriven = throttle !== 0 || rudder !== 0;
    this.#idle = isDriven ? 0 : this.#idle + elapsed;
    const away = Math.hypot(position[0] - BERTH[0], position[2] - BERTH[1]);
    if (isDriven) this.moored = false;
    else if (this.#idle > TIE_UP_SECONDS && away < BERTH_REACH && Math.abs(this.heading) < 0.35) {
      this.moored = true;
    }

    const ahead = rotateVector(this.#rotation, [1, 0, 0]);
    const [vx, , vz] = this.#velocity;
    let force: [number, number, number] = [
      ahead[0] * throttle * THRUST,
      0,
      ahead[2] * throttle * THRUST,
    ];
    // The rudder needs water running past it, but the bow thruster helps when there is none.
    let turning = rudder * STEERING * (0.6 + 0.4 * Math.min(this.speed, 1));
    if (this.moored) {
      force = [
        (BERTH[0] - position[0]) * LINE_STIFFNESS * stiffness - vx * LINE_DAMPING * damping,
        0,
        (BERTH[1] - position[2]) * LINE_STIFFNESS * stiffness - vz * LINE_DAMPING * damping,
      ];
      turning = -this.heading * 60_000 * stiffness;
    }
    turning += this.#fend(force, stiffness, damping);
    this.collider.force = force;
    this.collider.torque = [0, turning, 0];
  }

  /** The fenders along the quay. Solids pass through each other otherwise. Returns the turning force. */
  #fend(force: [number, number, number], stiffness: number, damping: number): number {
    const [x, , z] = this.collider.position;
    const face = QUAY.z - QUAY.thickness / 2 - 0.08;
    let turning = 0;
    for (const along of [-1, 0, 1]) {
      for (const side of [-1, 1]) {
        const arm = rotateVector(this.#rotation, [(along * HULL[0]) / 2, 0, (side * HULL[2]) / 2]);
        const [px, pz] = [x + arm[0], z + arm[2]];
        const depth = pz - face;
        // Past the end of the wall, or already behind it.
        if (depth <= 0 || depth > 1.5 || px < QUAY.from || px > QUAY.to) continue;
        const push =
          -Math.min(depth * FENDER_STIFFNESS * stiffness, 90_000) -
          this.#velocity[2] * FENDER_DAMPING * damping;
        force[2] += push;
        turning -= arm[0] * push;
      }
    }
    return turning;
  }
}

const HULL_PAINT: Finish = ['#b4412c', 0.25];
const RIB: Finish = ['#8f3222', 0.25];
const RIM: Finish = ['#e9e4d8', 0.3];
const HOLD: Finish = ['#5b5f63', 0.3];
const WHITE: Finish = ['#f1eee6', 0.4];
const GLASS: Finish = ['#22323c', 1];
const DARK: Finish = ['#2b2e31', 0.2];
const LAMP: Finish = ['#ffd257', 0.9];

function drawBarge(): Mesh {
  const mesh = new MeshBuilder();
  const [w, h, d] = [HULL[0] / 2, HULL[1] / 2, HULL[2] / 2];
  mesh.box([0, -h + WALL / 2, 0], [2 * w, WALL, 2 * d], HOLD);
  for (const side of [-1, 1]) {
    mesh.box([side * (w - WALL / 2), 0, 0], [WALL, 2 * h, 2 * d], HULL_PAINT);
    mesh.box([0, 0, side * (d - WALL / 2)], [2 * w, 2 * h, WALL], HULL_PAINT);
    // Ribs like those of a shipping container.
    for (let x = -w + 0.2; x < w; x += 0.4) {
      mesh.box([x, -0.06, side * (d + 0.03)], [0.2, 2 * h - 0.3, 0.08], RIB);
    }
    for (let z = -d + 0.2; z < d; z += 0.4) {
      mesh.box([side * (w + 0.03), -0.06, z], [0.08, 2 * h - 0.3, 0.2], RIB);
    }
    mesh.box([side * (w - 0.17), h + 0.03, 0], [0.5, 0.1, 2 * d + 0.14], RIM);
    mesh.box([0, h + 0.03, side * (d - 0.17)], [2 * w + 0.14, 0.1, 0.5], RIM);
    for (const x of [-w + 1.9, 0.4, w - 0.6]) {
      mesh.cylinder([x, h, side * (d - 0.18)], [x, h + 0.3, side * (d - 0.18)], 0.09, DARK, 10);
    }
    for (const x of [CABIN.x - 0.5, CABIN.x + 0.5]) {
      const z = side * (d - 0.2);
      mesh.cylinder([x, h, z], [x, CABIN.from, z], 0.07, WHITE, 8);
    }
  }
  const middle = (CABIN.from + CABIN.to) / 2;
  mesh.box([CABIN.x, CABIN.from, 0], [CABIN.length + 0.3, 0.12, 2 * d], DARK);
  mesh.box([CABIN.x, middle, 0], [CABIN.length, CABIN.to - CABIN.from, 2], WHITE);
  mesh.box([CABIN.x, middle + 0.25, 0], [CABIN.length + 0.04, 0.6, 1.7], GLASS);
  mesh.box([CABIN.x, middle + 0.25, 0], [CABIN.length - 0.4, 0.6, 2.04], GLASS);
  mesh.box([CABIN.x, CABIN.to + 0.05, 0], [CABIN.length + 0.35, 0.12, 2.3], HULL_PAINT);
  mesh.cylinder(
    [CABIN.x - 0.4, CABIN.to, 0.5],
    [CABIN.x - 0.4, CABIN.to + 0.9, 0.5],
    0.12,
    DARK,
    12,
  );
  mesh.cylinder([CABIN.x, CABIN.to, -0.4], [CABIN.x, CABIN.to + 1.3, -0.4], 0.035, WHITE, 6);
  mesh.box([CABIN.x, CABIN.to + 1.35, -0.4], [0.14, 0.14, 0.14], LAMP);
  return mesh.build();
}

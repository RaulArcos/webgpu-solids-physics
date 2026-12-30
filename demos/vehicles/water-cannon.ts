import {
  combineRotations,
  rotateVector,
  rotationAround,
  type Body,
  type Mesh,
  type Model,
  type Vec3,
} from 'webgpu-solids-physics';
import type { Emitter } from 'webgpu-water-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';

/** What the crew does, each from -1 to 1. */
export interface CannonLevers {
  /** To the left. */
  readonly turn: number;
  readonly raise: number;
  readonly spray: boolean;
}
export const CANNON_AT_REST: CannonLevers = { turn: 0, raise: 0, spray: false };

/** m/s of the water, and metres. */
const JET_SPEED = 16;
const NOZZLE = { radius: 0.13, length: 1.15 } as const;
/** Radians, and radians per second. Any higher and it would hit the ceiling of the tank. */
const RAISED = { min: -0.45, max: 0.44, parked: 0.2 } as const;
const AIM_SPEED = 0.9;
/** Seconds until the pump is at full pressure. */
const PUMP_SECONDS = 0.5;
/** Share of the pressure below which it only drips. */
const LEAST = 0.15;
const WATER_DENSITY = 1000;

type Ship = Body & { force?: Vec3; torque?: Vec3 };

/** A water cannon on a ship. The jet is made of the same water as the sea, and pushes back on the ship. */
export class WaterCannon {
  readonly emitter: Emitter = {
    position: [0, 0, 0],
    velocity: [JET_SPEED, 0, 0],
    radius: NOZZLE.radius,
    enabled: false,
  };
  readonly model: Model;
  readonly #ship: Ship;
  readonly #place: Vec3;
  #heading = 0;
  #raised: number = RAISED.parked;
  #pressure = 0;

  /** `place` is where it is hinged, from the middle of the ship. */
  constructor(ship: Ship, place: Vec3) {
    this.#ship = ship;
    this.#place = place;
    this.model = { mesh: drawCannon(), body: ship, position: place };
    this.#aim();
  }

  reset(): void {
    this.#heading = this.#pressure = 0;
    this.#raised = RAISED.parked;
    this.#aim();
  }

  /** What someone else needs to know to show it the same way. */
  get motion(): readonly number[] {
    return [this.#heading, this.#raised, this.#pressure];
  }

  /** Call every frame instead of `update` while someone else aims it, with their `motion`. */
  follow([heading = 0, raised = 0, pressure = 0]: readonly number[]): void {
    this.#heading = heading;
    this.#raised = Math.min(Math.max(raised, RAISED.min), RAISED.max);
    this.#pressure = Math.min(Math.max(pressure, 0), 1);
    this.#aim();
  }

  /** Call every frame, after the ship has set its own forces. */
  update({ turn, raise, spray }: CannonLevers, elapsed: number): void {
    if (elapsed <= 0) return;
    this.#heading += turn * AIM_SPEED * elapsed;
    const raised = this.#raised + raise * AIM_SPEED * 0.5 * elapsed;
    this.#raised = Math.min(Math.max(raised, RAISED.min), RAISED.max);
    this.#pressure += (Number(spray) - this.#pressure) * (1 - Math.exp(-elapsed / PUMP_SECONDS));
    this.#aim();
    if (this.emitter.enabled) this.#pushBack();
  }

  #aim(): void {
    const { rotation = [0, 0, 0, 1], position } = this.#ship;
    const own = combineRotations(
      rotationAround([0, 1, 0], (this.#heading * 180) / Math.PI),
      rotationAround([0, 0, 1], (this.#raised * 180) / Math.PI),
    );
    this.model.rotation = own;
    const [mx, my, mz] = rotateVector(own, [NOZZLE.length, 0, 0]);
    const [x, y, z] = this.#place;
    const [ox, oy, oz] = rotateVector(rotation, [x + mx, y + my, z + mz]);
    const speed = JET_SPEED * Math.sqrt(this.#pressure);
    this.emitter.position = [position[0] + ox, position[1] + oy, position[2] + oz];
    this.emitter.velocity = rotateVector(combineRotations(rotation, own), [speed, 0, 0]);
    this.emitter.enabled = this.#pressure > LEAST;
  }

  /** The water that leaves takes its momentum from the ship. */
  #pushBack(): void {
    const { position, velocity, radius } = this.emitter;
    const flow = WATER_DENSITY * Math.PI * radius ** 2 * Math.hypot(...velocity);
    const [fx, fy, fz] = velocity.map((speed) => -speed * flow) as unknown as Vec3;
    const ship = this.#ship;
    const [ax, ay, az] = position.map((value, axis) => value - ship.position[axis]!) as [
      number,
      number,
      number,
    ];
    const [px, py, pz] = ship.force ?? [0, 0, 0];
    const [tx, ty, tz] = ship.torque ?? [0, 0, 0];
    ship.force = [px + fx, py + fy, pz + fz];
    ship.torque = [tx + ay * fz - az * fy, ty + az * fx - ax * fz, tz + ax * fy - ay * fx];
  }
}

const BRASS: Finish = ['#c9a14a', 0.7];
const DARK: Finish = ['#2b2e31', 0.3];
const RED: Finish = ['#b3271e', 0.4];

/** Around its hinge, pointing forwards. */
function drawCannon(): Mesh {
  const { length } = NOZZLE;
  return new MeshBuilder()
    .cylinder([0, 0, -0.24], [0, 0, 0.24], 0.15, DARK, 16)
    .cylinder([-0.3, 0, 0], [0.25, 0, 0], 0.13, RED, 16)
    .cylinder([0.2, 0, 0], [length - 0.25, 0, 0], 0.1, RED, 16)
    .cylinder([length - 0.3, 0, 0], [length, 0, 0], 0.135, BRASS, 16)
    .cylinder([length - 0.02, 0, 0], [length + 0.01, 0, 0], 0.1, DARK, 16)
    .build();
}

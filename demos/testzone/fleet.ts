import type { Collider, Model } from 'webgpu-solids-physics';
import { DENSITY as BARGE_DENSITY, type Barge } from '../coast/barge';
import { HULL } from '../coast/landscape';
import { LEVERS_AT_REST, type Excavator, type Levers } from '../excavator/excavator';
import type { ExcavatorLooks } from '../excavator/looks';
import type { Truck } from '../island/truck';
import type { Bulky } from './apart';
import type { Bulldozer } from './bulldozer';
import type { Loader } from './loader';
import type { Roller } from './roller';
import { HANDS_OFF, type Rover } from './rover';
import type { Ship } from './ships';

export const LAND_MACHINES = ['excavator', 'truck', 'bulldozer', 'loader', 'roller'] as const;
export type LandMachine = (typeof LAND_MACHINES)[number];

export const isOnLand = (name: string): name is LandMachine =>
  (LAND_MACHINES as readonly string[]).includes(name);

interface LandFleetParts {
  readonly excavator: Excavator;
  readonly looks: ExcavatorLooks;
  readonly truck: Truck;
  readonly bulldozer: Bulldozer;
  readonly loader: Loader;
  readonly roller: Roller;
}

/** The machines on land, of which one at a time has a driver. */
export class LandFleet {
  readonly excavator: Excavator;
  readonly truck: Truck;
  readonly bulldozer: Bulldozer;
  readonly loader: Loader;
  readonly roller: Roller;
  readonly #looks: ExcavatorLooks;
  readonly #rovers: readonly Rover[];

  constructor({ excavator, looks, truck, bulldozer, loader, roller }: LandFleetParts) {
    this.excavator = excavator;
    this.truck = truck;
    this.bulldozer = bulldozer;
    this.loader = loader;
    this.roller = roller;
    this.#looks = looks;
    this.#rovers = [bulldozer, loader, roller];
  }

  get colliders(): Collider[] {
    return LAND_MACHINES.flatMap((name) => [...this[name].colliders]);
  }

  get models(): Model[] {
    return [this.#looks, this.truck, ...this.#rovers].flatMap((one) => [...one.models]);
  }

  /** What has to be kept apart from other heavy things. */
  get bulky(): readonly Bulky[] {
    return [
      { pose: this.excavator.body, halfLength: 2, halfWidth: 1.6, mass: 14_000 },
      { pose: this.truck.body, halfLength: 3.1, halfWidth: 1.3, mass: 9_000 },
      { pose: this.bulldozer.body, halfLength: 2.1, halfWidth: 1.5, mass: 12_000 },
      { pose: this.loader.body, halfLength: 2.3, halfWidth: 1.35, mass: 11_000 },
      { pose: this.roller.body, halfLength: 2.3, halfWidth: 1.15, mass: 12_000 },
    ];
  }

  reset(): void {
    for (const name of LAND_MACHINES) this[name].reset();
  }

  /** m/s */
  speedOf(name: LandMachine): number {
    return name === 'excavator' ? 0 : Math.abs(this[name].speed);
  }

  /**
   * Call every frame with what the driver does, if one of these is in use. `others` has the motion of
   * those that are moved from elsewhere.
   */
  update(
    active: LandMachine | null,
    levers: Levers,
    elapsed: number,
    others: Readonly<Partial<Record<string, readonly number[]>>> = {},
  ): void {
    const { drive, steer, boom, bucket } = levers;
    if (others.excavator) this.excavator.follow(others.excavator, elapsed);
    else this.excavator.update(active === 'excavator' ? levers : LEVERS_AT_REST, elapsed);
    this.#looks.update();
    if (others.truck) this.truck.follow(others.truck, elapsed);
    else {
      this.truck.update(
        active === 'truck' ? { drive, steer, tip: boom } : { drive: 0, steer: 0, tip: 0 },
        elapsed,
      );
    }
    const pedals = { drive, steer, lift: boom, tilt: bucket };
    for (const name of ['bulldozer', 'loader', 'roller'] as const) {
      const motion = others[name];
      if (motion) this[name].follow(motion, elapsed);
      else this[name].update(active === name ? pedals : HANDS_OFF, elapsed);
    }
    for (const name of LAND_MACHINES) this[name].body.torque = [0, 0, 0];
  }
}

export function bulkOfBarge(barge: Barge): Bulky {
  const [length, height, width] = HULL;
  return {
    pose: barge.collider,
    halfLength: length / 2,
    halfWidth: width / 2,
    mass: BARGE_DENSITY * length * height * width,
  };
}

export const bulkOfShip = (ship: Ship): Bulky => ({
  pose: ship.collider,
  halfLength: ship.max[0],
  halfWidth: ship.max[2],
  mass: ship.mass,
});

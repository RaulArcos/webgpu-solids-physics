import type { Collider, Model } from 'webgpu-solids-physics';
import { DENSITY as BARGE_DENSITY, type Barge } from '../coast/barge';
import { HULL } from '../coast/landscape';
import { LEVERS_AT_REST, type Excavator, type Levers } from '../excavator/excavator';
import type { ExcavatorLooks } from '../excavator/looks';
import type { Truck } from '../vehicles/truck';
import type { Bulky } from '../vehicles/apart';
import type { Buggy } from '../vehicles/buggy';
import type { Bulldozer } from '../vehicles/bulldozer';
import type { Loader } from '../vehicles/loader';
import type { Roller } from '../vehicles/roller';
import { HANDS_OFF, type Rover } from '../vehicles/rover';
import type { Ship } from '../vehicles/ships';
import { Speedometer } from '../vehicles/speedometer';

export const LAND_MACHINES = [
  'excavator',
  'truck',
  'bulldozer',
  'loader',
  'roller',
  'buggy',
  'racer',
] as const;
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
  readonly buggy: Buggy;
  readonly racer: Buggy;
}

type Machine = Excavator | Truck | Rover;

/** The machines on land, of which one at a time has a driver. */
export class LandFleet {
  readonly excavator: Excavator;
  readonly truck: Truck;
  readonly bulldozer: Bulldozer;
  readonly loader: Loader;
  readonly roller: Roller;
  readonly buggy: Buggy;
  readonly racer: Buggy;
  readonly names = LAND_MACHINES;
  readonly #looks: ExcavatorLooks;
  readonly #rovers: readonly Rover[];
  readonly #speedometers: ReadonlyMap<LandMachine, Speedometer>;

  constructor(parts: LandFleetParts) {
    const { excavator, looks, truck, bulldozer, loader, roller, buggy, racer } = parts;
    this.excavator = excavator;
    this.truck = truck;
    this.bulldozer = bulldozer;
    this.loader = loader;
    this.roller = roller;
    this.buggy = buggy;
    this.racer = racer;
    this.#looks = looks;
    this.#rovers = [bulldozer, loader, roller, buggy, racer];
    this.#speedometers = new Map(
      this.names.map((name) => [name, new Speedometer(this.at(name).body)]),
    );
  }

  at(name: LandMachine): Machine {
    return this[name];
  }

  get colliders(): Collider[] {
    return this.names.flatMap((name) => [...this.at(name).colliders]);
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
      { pose: this.buggy.body, halfLength: 1.8, halfWidth: 1.1, mass: 900 },
      { pose: this.racer.body, halfLength: 2.1, halfWidth: 1.25, mass: 1_300 },
    ];
  }

  reset(): void {
    for (const name of this.names) this.at(name).reset();
  }

  /** m/s over the ground. */
  speedOf(name: LandMachine): number {
    return this.#speedometers.get(name)?.speed ?? 0;
  }

  /** m/s of its wheels or tracks, which is more than that where they spin. */
  wheelSpeedOf(name: LandMachine): number {
    const machine = this.at(name);
    return 'speed' in machine ? Math.abs(machine.speed) : 0;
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
    const brake = Math.max(levers.brake, 0);
    if (others.excavator) this.excavator.follow(others.excavator, elapsed);
    else this.excavator.update(active === 'excavator' ? levers : LEVERS_AT_REST, elapsed);
    this.#looks.update();
    if (others.truck) this.truck.follow(others.truck, elapsed);
    else {
      this.truck.update(
        active === 'truck' ? { drive, steer, tip: boom, brake } : { drive: 0, steer: 0, tip: 0 },
        elapsed,
      );
    }
    const pedals = { drive, steer, lift: boom, tilt: bucket, brake };
    for (const name of ['bulldozer', 'loader', 'roller', 'buggy', 'racer'] as const) {
      const machine = this[name];
      const motion = others[name];
      if (motion) machine.follow(motion, elapsed);
      else machine.update(active === name ? pedals : HANDS_OFF, elapsed);
    }
    for (const name of this.names) this.at(name).body.torque = [0, 0, 0];
    for (const speedometer of this.#speedometers.values()) speedometer.update(elapsed);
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

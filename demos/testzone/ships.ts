import { rotateVector, type Model, type Quaternion, type Vec3 } from 'webgpu-solids-physics';
import type { BoatCollider, BoatModel, BoxCollider } from 'webgpu-water-physics';
import type { Helm } from '../coast/barge';
import { installMachinery, type Controls, type MachineryType } from '../coast/machinery';
import type { Box, Obstacle } from '../excavator/skip';
import type { Place } from '../island/shapes';
import { drawBoat, drawHopper, shareBelow, type CabinPlace } from './hull';
import { SEA_LEVEL, surface } from './zone';

export interface ShipType {
  /** Length, height and width in metres. */
  readonly size: Vec3;
  /** Metres below the water with nothing on board. */
  readonly draught: number;
  readonly berth: Place;
  readonly machinery: MachineryType;
  /** Metres that its engine brings the weight aft, so that it lies level at rest. */
  readonly aft: number;
  /** How it looks, or a hopper that things can be loaded into. */
  readonly look:
    | 'hopper'
    | {
        readonly model: BoatModel;
        readonly paint: string;
        readonly bays?: readonly number[];
        readonly isFrigate?: boolean;
      };
}

/** The boats of the water engine's own demos, as large as real ones, and some bigger ships. */
export const SHIPS = {
  dinghy: {
    size: [5.2, 2.3, 2.3],
    draught: 0.5,
    berth: [4, -44.4],
    machinery: {
      thrust: 17_000,
      propellers: 1,
      propellerRadius: 0.35,
      rudderArea: 0,
      keelArea: 0.25,
    },
    aft: 0.09,
    look: { model: 'dinghy', paint: '#a5402d' },
  },
  workboat: {
    size: [8.6, 3.4, 3.3],
    draught: 0.8,
    berth: [-7, -45],
    machinery: {
      thrust: 48_000,
      propellers: 1,
      propellerRadius: 0.45,
      rudderArea: 0.9,
      keelArea: 1.2,
    },
    aft: 0.17,
    look: { model: 'workboat', paint: '#1f4e6b' },
  },
  freighter: {
    size: [15, 3.8, 4.8],
    draught: 1.05,
    berth: [0, -57],
    machinery: {
      thrust: 130_000,
      propellers: 1,
      propellerRadius: 0.6,
      rudderArea: 1.8,
      keelArea: 3,
    },
    aft: 0.15,
    look: { model: 'freighter', paint: '#2b3a42' },
  },
  container: {
    size: [27, 5, 7.6],
    draught: 1.15,
    berth: [34, -72],
    machinery: {
      thrust: 160_000,
      propellers: 2,
      propellerRadius: 0.75,
      rudderArea: 4,
      keelArea: 6,
    },
    aft: 0.3,
    look: { model: 'freighter', paint: '#27496d', bays: [3, 4, 4, 3, 4, 3, 2] },
  },
  // Like the F110 of the Spanish navy, about a quarter as long.
  frigate: {
    size: [36, 5, 5.6],
    draught: 1.1,
    berth: [-60, -100],
    machinery: {
      thrust: 560_000,
      propellers: 2,
      propellerRadius: 0.75,
      rudderArea: 4,
      keelArea: 6,
    },
    aft: 0.3,
    look: { model: 'freighter', paint: '#7f878d', isFrigate: true },
  },
  hopper: {
    size: [20, 2.1, 6.4],
    draught: 0.5,
    berth: [48, -45.7],
    machinery: {
      thrust: 130_000,
      propellers: 1,
      propellerRadius: 0.65,
      rudderArea: 2.5,
      keelArea: 4,
    },
    aft: 0,
    look: 'hopper',
  },
} as const satisfies Record<string, ShipType>;
export type ShipName = keyof typeof SHIPS;

/** Metres of a hull that the water feels. With all of it, a ship would push the shallow sea ahead of it. */
const FELT = 0.42;

/** How thick the sides of a hopper are drawn. */
const WALL = 0.42;
/** Its wheelhouse stands high enough to pour things in below it. */
const CABIN: CabinPlace = { x: -8.2, from: 2.6, to: 4.7, length: 2.2 };

/** Volumes relative to the box around them, as in the water engine. */
const FULLNESS: Readonly<Record<BoatModel, number>> = {
  dinghy: 0.3,
  workboat: 0.36,
  freighter: 0.41,
};

// All of these are for every kilogram of the ship, so that they suit a dinghy as well as a freighter.
/** Mooring lines: 1/s² and 1/s, and the same for turning. */
const LINES = { stiffness: 4, damping: 1.4, turning: 1.2, turnDamping: 1.6 } as const;
/** Of each of the eight places of the hull that can touch the ground. */
const GROUND = { stiffness: 6.5, damping: 1.5 } as const;
/** How far a box rides up on its own bow wave, see `BOW_LIFT` of the barge. */
const BOW_LIFT = 0.16;
const DEEPLY_AGROUND = 0.3;
const STEEPEST_GROUND = 0.95;
/** Seconds per frame up to which forces that depend on an old position have their full strength. */
const FULL_STRENGTH_FRAME = 1 / 60;
/** Share of the thrust that is left in reverse. */
const REVERSE = 0.7;
const TIE_UP_SECONDS = 1.5;
const RESPONSE = 0.4;
const WEIGHING_SECONDS = 2;
/** kg */
const EMPTY = 50;
const GRAVITY = 9.81;
const WATER_DENSITY = 1000;
/** m/s. Anything faster means that it was put somewhere else. */
const FASTEST = 20;
/** Seconds without a new pose from the GPU after which it is standing still. */
const NEWS_SECONDS = 0.4;

/** What a ship floats in, and what it can run aground on. */
export interface Waters {
  /** Metres above the floor. */
  readonly level: number;
  readonly ground: (x: number, z: number) => number;
}
const SEA: Waters = { level: SEA_LEVEL, ground: surface };

/** A ship or boat with an engine. It ties up again where it began when left alone there. */
export class Ship implements Obstacle {
  readonly collider: BoatCollider | BoxCollider;
  readonly model: Model;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly walls: readonly Box[];
  moored = true;
  readonly #density: number;
  readonly #mass: number;
  readonly #inertia: number;
  readonly #start: Vec3;
  readonly #ground: Waters['ground'];
  readonly #controls: Controls;
  #velocity: Vec3 = [0, 0, 0];
  #turnRate = 0;
  #last: Vec3;
  #lastHeading = 0;
  #throttle = 0;
  #rudder = 0;
  #idle = 0;
  #cargo = 0;
  /** What the machinery really does. */
  #pulled: readonly [throttle: number, rudder: number] = [0, 0];
  #sinceNews = 0;
  #aground: [stern: number, bow: number] = [0, 0];
  #frame = FULL_STRENGTH_FRAME;

  constructor(
    readonly type: ShipType,
    waters: Waters = SEA,
  ) {
    this.#ground = waters.ground;
    const { size, draught, berth, look } = type;
    const [length, height, width] = size;
    this.#start = [berth[0], waters.level - draught + height / 2, berth[1]];
    const isHopper = look === 'hopper';
    // As heavy as the water that it pushes away at its draught.
    const displaced = isHopper ? draught / height : shareBelow((2 * draught) / height - 1);
    const fullness = isHopper ? 1 : FULLNESS[look.model];
    const density = (WATER_DENSITY * displaced) / fullness;
    this.#density = density;
    const common = {
      position: this.#start,
      rotation: [0, 0, 0, 1],
      size,
      density,
      visible: false,
      // There is too little water below them to get out of their way. The water really carries the
      // boats, so they squat, rise and lean by themselves. A hopper full of sand is too heavy for that.
      steady: isHopper,
      keelGap: isHopper ? 0 : Math.max(draught - FELT, 0),
    } as const;
    this.collider = isHopper
      ? { ...common, shape: 'box', hollow: true }
      : { ...common, shape: 'boat', model: look.model };
    this.model = {
      body: this.collider,
      mesh: isHopper
        ? drawHopper(size, WALL, CABIN)
        : drawBoat({ ...look, size, waterline: (2 * draught) / height - 1 }),
    };
    this.#controls = installMachinery(this.collider, type.machinery, {
      reach: [length / 2, width / 2],
      bottom: -height / 2,
      waterline: draught - height / 2,
    });
    this.#mass = density * length * height * width * fullness;
    this.#inertia = (this.#mass * (length ** 2 + width ** 2)) / 12;
    this.#last = this.#start;
    this.max = [length / 2, height / 2, width / 2];
    this.min = [-length / 2, -height / 2, -width / 2];
    this.walls = isHopper ? hopperWalls(this.max) : [{ min: this.min, max: this.max }];
  }

  get #rotation(): Quaternion {
    return this.collider.rotation!;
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

  /** Metres that it reaches from its middle along x and z. */
  get reach(): Place {
    const [c, s] = [Math.abs(Math.cos(this.heading)), Math.abs(Math.sin(this.heading))];
    const [length, , width] = this.max;
    return [c * length + s * width, s * length + c * width];
  }

  get mass(): number {
    return this.#mass;
  }

  toLocal(point: Vec3): Vec3 {
    const [x, y, z] = this.collider.position;
    const [qx, qy, qz, qw] = this.#rotation;
    return rotateVector([-qx, -qy, -qz, qw], [point[0] - x, point[1] - y, point[2] - z]);
  }

  /** Whether there are grains on board, which only move where they are simulated. */
  get isLoaded(): boolean {
    return this.#cargo > EMPTY;
  }

  /** Drops anchor for good where nothing is simulated, or lifts it again. */
  hold(on: boolean): void {
    if (on === (this.collider.density === undefined)) return;
    this.collider.density = on ? undefined : this.#density;
    // A new position makes the engine look at the density again.
    this.collider.position = [...this.collider.position];
    this.#velocity = [0, 0, 0];
  }

  get position(): Vec3 {
    return this.collider.position;
  }

  reset(): void {
    this.collider.density = this.#density;
    this.collider.position = this.#last = this.#start;
    this.collider.rotation = [0, 0, 0, 1];
    this.collider.force = this.collider.torque = [0, 0, 0];
    this.#velocity = [0, 0, 0];
    this.#aground = [0, 0];
    this.#turnRate = this.#lastHeading = this.#throttle = this.#rudder = 0;
    this.#cargo = this.#idle = 0;
    this.#pull(0, 0);
    this.moored = true;
  }

  /** Call every frame. `weight` is what presses down on it, in N. */
  update({ throttle, rudder }: Helm, weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    const follow = 1 - Math.exp(-elapsed / RESPONSE);
    this.#throttle += (throttle - this.#throttle) * follow;
    this.#rudder += (rudder - this.#rudder) * follow;
    this.#weigh(weight, elapsed);
    this.#measure(elapsed);

    const { berth, aft, look } = this.type;
    const { heading } = this;
    const [x, , z] = this.collider.position;
    const isDriven = throttle !== 0 || rudder !== 0;
    this.#idle = isDriven ? 0 : this.#idle + elapsed;
    if (isDriven) this.moored = false;
    else if (this.#idle > TIE_UP_SECONDS) {
      const away = Math.hypot(x - berth[0], z - berth[1]);
      this.moored ||= away < 2 && Math.abs(heading) < 0.35;
    }

    const softness = Math.min(FULL_STRENGTH_FRAME / this.#frame, 1);
    // It has to move what it carries as well.
    const mass = this.#mass + this.#cargo;
    const inertia = this.#inertia * (mass / this.#mass);
    const [vx, , vz] = this.#velocity;
    const force: [number, number, number] = [0, 0, 0];
    let turning = 0;
    const ahead = [Math.cos(heading), -Math.sin(heading)] as const;
    if (this.moored) {
      const stiffness = LINES.stiffness * softness ** 2;
      const damping = LINES.damping * softness;
      force[0] = ((berth[0] - x) * stiffness - vx * damping) * mass;
      force[2] = ((berth[1] - z) * stiffness - vz * damping) * mass;
      turning =
        -heading * LINES.turning * softness ** 2 - this.#turnRate * LINES.turnDamping * softness;
      this.#pull(0, 0);
    } else {
      const isReversing = this.#throttle < 0;
      // The skipper eases off once it is aground, but can still get back the way it came.
      const free = Math.max(1 - this.#aground[isReversing ? 0 : 1], 0);
      this.#pull(this.#throttle * free * (isReversing ? REVERSE : 1), this.#rudder);
    }
    const torque: [number, number, number] = [0, turning * inertia, 0];
    const sternDown = aft * GRAVITY * this.#mass;
    torque[0] -= ahead[1] * sternDown;
    torque[2] += ahead[0] * sternDown;
    if (look === 'hopper') {
      const running = Math.min(Math.max(ahead[0] * vx + ahead[1] * vz, 0), 4);
      const lift = BOW_LIFT * running ** 2 * this.#mass;
      force[1] += lift;
      torque[0] -= ahead[1] * this.max[0] * lift;
      torque[2] += ahead[0] * this.max[0] * lift;
    }
    this.#touchGround(force, torque, softness);
    this.collider.force = force;
    this.collider.torque = torque;
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return this.#pulled;
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow([throttle = 0, rudder = 0]: readonly number[], weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    this.moored = false;
    this.#throttle = throttle;
    this.#rudder = rudder;
    this.#pull(throttle, rudder);
    this.#weigh(weight, elapsed);
    this.#measure(elapsed);
  }

  #pull(throttle: number, rudder: number): void {
    this.#pulled = [throttle, rudder];
    this.#controls.set(throttle, rudder);
  }

  #weigh(weight: number, elapsed: number): void {
    const pressing = Math.max(weight / GRAVITY, 0);
    this.#cargo += (pressing - this.#cargo) * (1 - Math.exp(-elapsed / WEIGHING_SECONDS));
  }

  /** Works out how it moves from its changing pose. */
  #measure(elapsed: number): void {
    const { position } = this.collider;
    const { heading } = this;
    this.#frame += (elapsed - this.#frame) * 0.1;
    // Poses come back from the GPU a few frames late, and not in every frame.
    this.#sinceNews += elapsed;
    if (position === this.#last && this.#sinceNews < NEWS_SECONDS) return;
    const passed = this.#sinceNews;
    this.#sinceNews = 0;
    const step = [0, 1, 2].map((axis) => position[axis]! - this.#last[axis]!);
    const turn = Math.atan2(
      Math.sin(heading - this.#lastHeading),
      Math.cos(heading - this.#lastHeading),
    );
    this.#last = position;
    this.#lastHeading = heading;
    if (Math.hypot(...step) > FASTEST * passed) return;
    const share = 1 - Math.exp(-passed / 0.15);
    this.#velocity = this.#velocity.map(
      (speed, axis) => speed + (step[axis]! / passed - speed) * share,
    ) as unknown as Vec3;
    this.#turnRate += (turn / passed - this.#turnRate) * share;
  }

  /** Holds it up where there is too little water, and pushes it back from walls. */
  #touchGround(
    force: [number, number, number],
    torque: [number, number, number],
    softness: number,
  ): void {
    const [x, y, z] = this.collider.position;
    const [length, , width] = this.max;
    // The hull of a boat gets narrow towards its ends, and a hopper is a box.
    const isBox = this.collider.shape === 'box';
    this.#aground = [0, 0];
    for (const along of [-1, -0.4, 0.4, 1]) {
      const breadth = isBox ? 1 : along === 1 ? 0.1 : 0.7;
      for (const side of [-1, 1]) {
        const reach = isBox ? 1 : 0.92;
        const corner: Vec3 = [along * length * reach, this.min[1], side * width * breadth];
        const arm = rotateVector(this.#rotation, corner);
        const [px, pz] = [x + arm[0], z + arm[2]];
        const depth = Math.min(this.#ground(px, pz) - y - arm[1], 1);
        if (depth <= 0) continue;
        const end = along < 0 ? 0 : 1;
        this.#aground[end] = Math.max(this.#aground[end], depth / DEEPLY_AGROUND);
        const slopeX = (this.#ground(px + 0.8, pz) - this.#ground(px - 0.8, pz)) / 1.6;
        const slopeZ = (this.#ground(px, pz + 0.8) - this.#ground(px, pz - 0.8)) / 1.6;
        const isWall = Math.hypot(slopeX, slopeZ) > STEEPEST_GROUND;
        const size = Math.hypot(slopeX, isWall ? 0 : 1, slopeZ);
        const normal: Vec3 = [-slopeX / size, isWall ? 0 : 1 / size, -slopeZ / size];
        const [vx, vy, vz] = this.#velocity;
        const away = vx * normal[0] + vy * normal[1] + vz * normal[2];
        const spring = depth * GROUND.stiffness * softness ** 2;
        const push = Math.max(spring - (away * GROUND.damping * softness) / 2, 0) * this.#mass;
        const drag = isWall ? 0 : (GROUND.damping * softness * this.#mass) / 4;
        const pull: Vec3 = [
          normal[0] * push - vx * drag,
          normal[1] * push,
          normal[2] * push - vz * drag,
        ];
        for (const axis of [0, 1, 2] as const) force[axis] += pull[axis];
        torque[0] += arm[1] * pull[2] - arm[2] * pull[1];
        torque[1] += arm[2] * pull[0] - arm[0] * pull[2];
        torque[2] += arm[0] * pull[1] - arm[1] * pull[0];
      }
    }
  }
}

function hopperWalls([w, h, d]: Vec3): Box[] {
  const { x, length, from, to } = CABIN;
  return [
    { min: [-w, -h, -d], max: [w, -h + WALL, d] },
    { min: [-w, -h, -d], max: [-w + WALL, h, d] },
    { min: [w - WALL, -h, -d], max: [w, h, d] },
    { min: [-w, -h, -d], max: [w, h, -d + WALL] },
    { min: [-w, -h, d - WALL], max: [w, h, d] },
    { min: [x - length / 2, from, -d], max: [x + length / 2, to, d] },
  ];
}

import { rotateVector, type Model, type Quaternion, type Vec3 } from 'webgpu-solids-physics';
import type { BoatCollider, BoatModel, BoxCollider } from 'webgpu-water-physics';
import type { Helm } from '../coast/barge';
import { installMachinery, type Controls, type MachineryType } from '../coast/machinery';
import type { Box, Obstacle } from '../excavator/skip';
import type { Place } from '../shared/shapes';
import { drawBoat, drawHopper, shareBelow, type CabinPlace } from './hull';
import { WaterCannon } from './water-cannon';

export interface ShipType {
  /** Length, height and width in metres. */
  readonly size: Vec3;
  /** Metres below the water with nothing on board. */
  readonly draught: number;
  readonly berth: Place;
  readonly machinery: MachineryType;
  /** Metres of its draught that the water feels. Less for hulls that are slimmer than a cell of the grid. */
  readonly felt?: number;
  /** Metres that its engine has its weight behind that of the hull, so that it lies level at rest. */
  readonly aft: number;
  /** Share of its height that its weight sits below its middle. Racing boats have lead in their keels. */
  readonly low?: number;
  /** How it looks, or a hopper that things can be loaded into. */
  readonly look:
    | 'hopper'
    | {
        readonly model: BoatModel;
        readonly paint: string;
        readonly bays?: readonly number[];
        readonly isFrigate?: boolean;
      };
  /**
   * For a boat that turns so easily that it needs a good driver, who feels how fast it turns: the most radians per
   * second and m/s² sideways that they go for, and how much rudder they give for each radian per second that is
   * missing or too much. They also ease off when it is about to fly or to fall over. Without this, the engine and the
   * rudder do just what the keys say.
   */
  readonly driver?: { readonly turnRate: number; readonly grip: number; readonly gain: number };
  /** Seconds that the engine and the rudder take to follow. Defaults to 0.4. */
  readonly response?: number;
  /** Has a cannon on its foredeck, so many metres ahead of its middle and above it. */
  readonly cannon?: readonly [ahead: number, up: number];
}

/** The boats of the water engine's own demos, as large as real ones, and some bigger ships. */
export const SHIPS = {
  dinghy: {
    size: [5.2, 2.3, 2.3],
    draught: 0.78,
    berth: [4, -44.4],
    machinery: {
      thrust: 75_000,
      propellers: 1,
      propellerRadius: 0.35,
      rudderArea: 0,
      keelArea: 0.8,
      keels: [-0.3],
      shaftSlope: 0.1,
      trimArea: 0.1,
    },
    aft: -0.2,
    response: 0.2,
    driver: { turnRate: 1.1, grip: 8, gain: 0.8 },
    look: { model: 'dinghy', paint: '#a5402d' },
  },
  workboat: {
    size: [8.6, 3.4, 3.3],
    draught: 1.1,
    low: 0.4,
    berth: [-7, -45],
    machinery: {
      thrust: 210_000,
      propellers: 1,
      propellerRadius: 0.45,
      rudderArea: 1.2,
      keelArea: 2.4,
      shaftSlope: 0.1,
    },
    aft: -0.3,
    look: { model: 'workboat', paint: '#1f4e6b' },
  },
  // Pumps water out of the sea, and throws it at the beach or into something.
  fireboat: {
    size: [10.4, 3.7, 3.7],
    draught: 1.15,
    low: 0.4,
    berth: [-22, -46],
    machinery: {
      thrust: 300_000,
      propellers: 2,
      propellerRadius: 0.42,
      rudderArea: 1.6,
      keelArea: 3.2,
      shaftSlope: 0.1,
    },
    aft: -0.3,
    look: { model: 'workboat', paint: '#a8261d' },
    cannon: [2.4, 1.15],
  },
  freighter: {
    size: [15, 3.8, 4.8],
    draught: 1.15,
    berth: [0, -57],
    machinery: {
      thrust: 200_000,
      propellers: 2,
      propellerRadius: 0.5,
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
      thrust: 450_000,
      propellers: 3,
      propellerRadius: 0.65,
      rudderArea: 6,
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
      thrust: 900_000,
      propellers: 4,
      propellerRadius: 0.55,
      rudderArea: 4,
      keelArea: 6,
      bilgeArea: 18,
    },
    aft: 0.3,
    look: { model: 'freighter', paint: '#7f878d', isFrigate: true },
  },
  // For races: two and a half times as much thrust as weight, and lead in its keels to stay on the water.
  catamaran: {
    size: [9.6, 2.8, 4.2],
    draught: 1.1,
    felt: 0.45,
    low: 0.4,
    berth: [12, -52],
    machinery: {
      thrust: 270_000,
      propellers: 2,
      // Small and fast, so that they still push at full speed.
      propellerRadius: 0.22,
      spread: 0.76,
      rudderArea: 0,
      keelArea: 1.1,
      keels: [-0.15],
      twist: 0.6,
    },
    aft: -0.4,
    response: 0.12,
    driver: { turnRate: 1.2, grip: 14, gain: 1.1 },
    look: { model: 'catamaran', paint: '#d9531e' },
  },
  hopper: {
    size: [20, 2.1, 6.4],
    draught: 0.5,
    berth: [48, -45.7],
    machinery: {
      thrust: 260_000,
      propellers: 2,
      propellerRadius: 0.5,
      rudderArea: 3.5,
      keelArea: 4,
      bowArea: 6,
    },
    aft: 0,
    look: 'hopper',
  },
} as const satisfies Record<string, ShipType>;
export type ShipName = keyof typeof SHIPS;

/** Metres of a hull that the water feels. With all of it, a ship would push the shallow sea ahead of it. */
const FELT = 0.42;

/** Share of a hull that its shape carries, and not the water that the particles press against it. */
const STEADY = 0.7;

/** How thick the sides of a hopper are drawn. */
const WALL = 0.42;
/** Its wheelhouse stands high enough to pour things in below it. */
const CABIN: CabinPlace = { x: -8.2, from: 2.6, to: 4.7, length: 2.2 };

/** Where a hull has its weight, below and behind its middle, as shares of its height and length. */
const BALLAST = { depth: 0.35, aft: 0.105 } as const;

/** Volumes relative to the box around them, as in the water engine. */
const FULLNESS: Readonly<Record<BoatModel, number>> = {
  dinghy: 0.3,
  workboat: 0.36,
  freighter: 0.41,
  catamaran: 0.23,
};

// All of these are for every kilogram of the ship, so that they suit a dinghy as well as a freighter.
/** Mooring lines: 1/s² and 1/s, and the same for turning. */
const LINES = { stiffness: 4, damping: 1.4, turning: 1.2, turnDamping: 1.6 } as const;
/** Of each of the eight places of the hull that can touch the ground. */
const GROUND = { stiffness: 6.5, damping: 1.5 } as const;
/** Share of its weight on the ground that it takes to slide a hull over it. */
const GROUND_FRICTION = 0.5;
const STEEPEST_GROUND = 0.95;
/** Seconds per frame up to which forces that depend on an old position have their full strength. */
const FULL_STRENGTH_FRAME = 1 / 60;
/** Share of the thrust that is left in reverse. */
const REVERSE = 0.7;
/** Rise of the bow and of one side, for each metre, at which a driver starts to ease off, and until they let go. */
const EASY_NOSE = 0.09;
const EASY_LEAN = 0.2;
const WILD = 0.14;
const TIE_UP_SECONDS = 1.5;
const RESPONSE = 0.4;
const WEIGHING_SECONDS = 2;
/** kg */
const EMPTY = 50;
const GRAVITY = 9.81;
const WATER_DENSITY = 1000;
/** m/s. Anything faster means that it was put somewhere else. */
const FASTEST = 60;
/** Seconds that the speed of a boat is averaged over. */
const FEELING_SECONDS = 0.15;

/** What a ship floats in, and what it can run aground on. */
export interface Waters {
  /** Metres above the floor. */
  readonly level: number;
  readonly ground: (x: number, z: number) => number;
}

/** A ship or boat with an engine. It ties up again where it began when left alone there. */
export class Ship implements Obstacle {
  readonly collider: BoatCollider | BoxCollider;
  readonly model: Model;
  readonly min: Vec3;
  readonly max: Vec3;
  readonly walls: readonly Box[];
  moored = true;
  readonly cannon: WaterCannon | null;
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
  #frame = FULL_STRENGTH_FRAME;

  constructor(
    readonly type: ShipType,
    waters: Waters,
  ) {
    this.#ground = waters.ground;
    const { size, draught, berth, look, aft, felt = FELT, low = BALLAST.depth } = type;
    const [length, height, width] = size;
    this.#start = [berth[0], waters.level - draught + height / 2, berth[1]];
    const isHopper = look === 'hopper';
    // As heavy as the water that it pushes away at its draught.
    const displaced = isHopper
      ? draught / height
      : shareBelow((2 * draught) / height - 1, look.model);
    const fullness = isHopper ? 1 : FULLNESS[look.model];
    const density = (WATER_DENSITY * displaced) / fullness;
    this.#density = density;
    // The engine sits further aft than the ballast of the hull.
    const ballast: Vec3 = isHopper
      ? [0, -height / 4, 0]
      : [-BALLAST.aft * length - aft, -low * height, 0];
    const common = {
      position: this.#start,
      rotation: [0, 0, 0, 1],
      size,
      density,
      visible: false,
      // Its flat bottom is thinner than what the grid can tell from the water around it, so it is
      // carried by the water that its shape pushes away.
      steady: isHopper || STEADY,
      // There is too little water below the big ones to get out of their way.
      keelGap: isHopper ? 0 : Math.max(draught - felt, 0),
      ballast,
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
    const { cannon } = type;
    this.cannon = cannon ? new WaterCannon(this.collider, [...cannon, 0]) : null;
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
    this.#turnRate = this.#lastHeading = this.#throttle = this.#rudder = 0;
    this.#cargo = this.#idle = 0;
    this.#pull(0, 0);
    this.moored = true;
    this.cannon?.reset();
  }

  /** Call every frame. `weight` is what presses down on it, in N. */
  update({ throttle, rudder }: Helm, weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    const { response = RESPONSE } = this.type;
    const follow = 1 - Math.exp(-elapsed / response);
    this.#throttle += (throttle - this.#throttle) * follow;
    this.#rudder += (this.#steer(rudder) - this.#rudder) * follow;
    this.#weigh(weight, elapsed);
    this.#frame += (elapsed - this.#frame) * 0.1;
    this.#feel(elapsed);

    const { berth } = this.type;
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
    if (this.moored) {
      const stiffness = LINES.stiffness * softness ** 2;
      const damping = LINES.damping * softness;
      force[0] = ((berth[0] - x) * stiffness - vx * damping) * mass;
      force[2] = ((berth[1] - z) * stiffness - vz * damping) * mass;
      turning =
        -heading * LINES.turning * softness ** 2 - this.#turnRate * LINES.turnDamping * softness;
      this.#pull(0, 0);
    } else {
      const share = this.#throttle < 0 ? REVERSE : this.#nerve;
      this.#pull(this.#throttle * share, this.#rudder);
    }
    const torque: [number, number, number] = [0, turning * inertia, 0];
    this.#touchGround(force, torque, softness);
    this.collider.force = force;
    this.collider.torque = torque;
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return [...this.#pulled, ...(this.cannon?.motion ?? [])];
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow(
    [throttle = 0, rudder = 0, ...cannon]: readonly number[],
    weight: number,
    elapsed: number,
  ): void {
    if (elapsed <= 0) return;
    this.cannon?.follow(cannon);
    this.moored = false;
    this.#throttle = throttle;
    this.#rudder = rudder;
    this.#pull(throttle, rudder);
    this.#weigh(weight, elapsed);
    this.#measure(elapsed);
  }

  /** Share of the throttle that a driver leaves in, as the bow or one side comes up. */
  get #nerve(): number {
    if (!this.type.driver) return 1;
    const [, nose] = rotateVector(this.#rotation, [1, 0, 0]);
    const [, side] = rotateVector(this.#rotation, [0, 0, 1]);
    const tooFar = Math.max((nose - EASY_NOSE) / WILD, (Math.abs(side) - EASY_LEAN) / WILD, 0);
    return Math.max(1 - tooFar, 0);
  }

  /** What a driver does with the rudder to turn as much as they want to. */
  #steer(wanted: number): number {
    const { driver } = this.type;
    if (!driver || Math.abs(this.#throttle) < 0.02) return wanted;
    const { turnRate, grip, gain } = driver;
    const most = Math.min(turnRate, grip / Math.max(this.speed, 0.1));
    // Backwards, the same rudder turns it the other way.
    const missing = (wanted * most - this.#turnRate) * Math.sign(this.#throttle);
    return Math.min(Math.max((wanted * most) / turnRate + gain * missing, -1), 1);
  }

  #pull(throttle: number, rudder: number): void {
    this.#pulled = [throttle, rudder];
    this.#controls.set(throttle, rudder);
  }

  #weigh(weight: number, elapsed: number): void {
    const pressing = Math.max(weight / GRAVITY, 0);
    this.#cargo += (pressing - this.#cargo) * (1 - Math.exp(-elapsed / WEIGHING_SECONDS));
  }

  /** How it moves, averaged over a moment, as the waves shake it. */
  #feel(elapsed: number): void {
    const { motion, density } = this.collider;
    if (!motion || density === undefined) return;
    const share = 1 - Math.exp(-elapsed / FEELING_SECONDS);
    this.#velocity = this.#velocity.map(
      (speed, axis) => speed + (motion.velocity[axis]! - speed) * share,
    ) as unknown as Vec3;
    this.#turnRate += (motion.spin[1] - this.#turnRate) * share;
  }

  /** The same while someone else drives it, from its changing pose. */
  #measure(elapsed: number): void {
    const { position } = this.collider;
    const { heading } = this;
    const step = [0, 1, 2].map((axis) => position[axis]! - this.#last[axis]!);
    const turn = Math.atan2(
      Math.sin(heading - this.#lastHeading),
      Math.cos(heading - this.#lastHeading),
    );
    this.#last = position;
    this.#lastHeading = heading;
    if (Math.hypot(...step) > FASTEST * elapsed) return;
    const share = 1 - Math.exp(-elapsed / FEELING_SECONDS);
    this.#velocity = this.#velocity.map(
      (speed, axis) => speed + (step[axis]! / elapsed - speed) * share,
    ) as unknown as Vec3;
    this.#turnRate += (turn / elapsed - this.#turnRate) * share;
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
    for (const along of [-1, -0.4, 0.4, 1]) {
      const breadth = isBox ? 1 : along === 1 ? 0.1 : 0.7;
      for (const side of [-1, 1]) {
        const reach = isBox ? 1 : 0.92;
        const corner: Vec3 = [along * length * reach, this.min[1], side * width * breadth];
        const arm = rotateVector(this.#rotation, corner);
        const [px, pz] = [x + arm[0], z + arm[2]];
        const depth = Math.min(this.#ground(px, pz) - y - arm[1], 1);
        if (depth <= 0) continue;
        const slopeX = (this.#ground(px + 0.8, pz) - this.#ground(px - 0.8, pz)) / 1.6;
        const slopeZ = (this.#ground(px, pz + 0.8) - this.#ground(px, pz - 0.8)) / 1.6;
        const isWall = Math.hypot(slopeX, slopeZ) > STEEPEST_GROUND;
        const size = Math.hypot(slopeX, isWall ? 0 : 1, slopeZ);
        const normal: Vec3 = [-slopeX / size, isWall ? 0 : 1 / size, -slopeZ / size];
        const [vx, vy, vz] = this.#velocity;
        const away = vx * normal[0] + vy * normal[1] + vz * normal[2];
        const spring = depth * GROUND.stiffness * softness ** 2;
        const push = Math.max(spring - (away * GROUND.damping * softness) / 2, 0) * this.#mass;
        // Friction, but never more than what would stop it.
        const sliding = Math.max(Math.hypot(vx, vz), 1e-3);
        const stopping = GROUND.damping * softness * this.#mass;
        const drag = isWall ? 0 : Math.min((GROUND_FRICTION * push) / sliding, stopping);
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

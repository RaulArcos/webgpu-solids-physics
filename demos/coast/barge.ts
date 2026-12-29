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
import { installMachinery, type Controls } from './machinery';
import { BERTH, DRAUGHT, HULL, QUAY, SEA_LEVEL } from './landscape';

/** Where a barge is, if that is not the coast. */
export interface Waters {
  readonly berth: readonly [x: number, z: number];
  readonly seaLevel: number;
  /** Height of the land and the bottom of the sea, which it can run aground on. */
  readonly ground?: (x: number, z: number) => number;
  /** Of the engine in newtons. With much more than usual, the bow wave comes over the bow. */
  readonly thrust?: number;
}

/** What the skipper does, each from -1 to 1. */
export interface Helm {
  /** Ahead. */
  throttle: number;
  /** To the left. */
  rudder: number;
}

export const DENSITY = (1000 * DRAUGHT) / HULL[1];
const WALL = 0.38;
/** The wheelhouse stands on a gantry over the stern, so the hold runs all the way below it. */
const CABIN = { x: -3.1, from: 1.75, to: 3.35, length: 1.3 } as const;

const GRAVITY = 9.81;
const THRUST = 19_000;
const MACHINERY = { propellers: 1, propellerRadius: 0.5, rudderArea: 1.4, keelArea: 1.2 } as const;
/**
 * A real barge has a sloping bow that rides up on the water ahead. The hull that the water feels is a
 * plain box, which would dig itself in. In N at 1 m/s, growing with the square of the speed.
 */
const BOW_LIFT = 1_500;
/** m/s from which it lifts no more. */
const MOST_LIFT_SPEED = 4;
/** The mooring lines, in N/m and N per m/s. */
const LINE_STIFFNESS = 60_000;
const LINE_DAMPING = 16_000;
const FENDER_STIFFNESS = 60_000;
const FENDER_DAMPING = 14_000;
/** Metres of the hull in the ground at which the engine cannot push it any further. */
const DEEPLY_AGROUND = 0.3;
/** Metres of rise per metre. Anything steeper is a wall. */
const STEEPEST_GROUND = 0.95;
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
  readonly collider: BoxCollider;
  readonly model: Model;
  readonly min: Vec3 = [-HULL[0] / 2, -HULL[1] / 2, -HULL[2] / 2];
  readonly max: Vec3 = [HULL[0] / 2, HULL[1] / 2, HULL[2] / 2];
  readonly walls: readonly Box[];
  moored = true;
  readonly #waters: Waters;
  readonly #controls: Controls;
  #last: Vec3;
  #velocity: Vec3 = [0, 0, 0];
  /** How badly the stern and the bow are stuck, from 0. */
  #aground: [stern: number, bow: number] = [0, 0];
  #idle = 0;
  #cargo = 0;
  /** What the machinery really does. */
  #pulled: readonly [throttle: number, rudder: number] = [0, 0];
  /** Average seconds per frame. */
  #frame = FULL_STRENGTH_FRAME;

  constructor(waters: Waters = { berth: BERTH, seaLevel: SEA_LEVEL }) {
    const { berth, seaLevel, thrust = THRUST } = waters;
    this.#waters = waters;
    this.collider = {
      shape: 'box',
      position: [berth[0], seaLevel - DRAUGHT + HULL[1] / 2, berth[1]],
      rotation: [0, 0, 0, 1],
      size: HULL,
      density: DENSITY,
      hollow: true,
      visible: false,
    };
    this.#controls = installMachinery(
      this.collider,
      { ...MACHINERY, thrust },
      {
        reach: [HULL[0] / 2, HULL[2] / 2],
        bottom: -HULL[1] / 2,
        waterline: DRAUGHT - HULL[1] / 2,
      },
    );
    this.model = { mesh: drawBarge(), body: this.collider };
    this.#last = this.collider.position;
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

  /**
   * Holds it in place, or lets go of it again. What it carries stays where it is outside of the part of
   * a large world that is simulated, so it has to stay there with it.
   */
  hold(on: boolean): void {
    if (on === (this.collider.density === undefined)) return;
    this.collider.density = on ? undefined : DENSITY;
    // A new position makes the engine look at the density again.
    this.collider.position = [...this.collider.position];
  }

  reset(): void {
    this.collider.density = DENSITY;
    this.moored = true;
    this.#cargo = this.#idle = 0;
    this.#velocity = [0, 0, 0];
    this.#aground = [0, 0];
    this.#last = this.collider.position;
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return this.#pulled;
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow([throttle = 0, rudder = 0]: readonly number[], weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    this.moored = false;
    this.#pull(throttle, rudder);
    this.#measure(weight, elapsed);
  }

  #pull(throttle: number, rudder: number): void {
    this.#pulled = [throttle, rudder];
    this.#controls.set(throttle, rudder);
  }

  /** Works out how fast it goes and what it carries. */
  #measure(weight: number, elapsed: number): void {
    const { position } = this.collider;
    const share = 1 - Math.exp(-elapsed / 0.15);
    this.#velocity = [0, 1, 2].map((axis) => {
      const now = (position[axis]! - this.#last[axis]!) / elapsed;
      return this.#velocity[axis]! + (now - this.#velocity[axis]!) * share;
    }) as unknown as Vec3;
    this.#last = position;
    const pressing = Math.max(weight / GRAVITY, 0);
    this.#cargo += (pressing - this.#cargo) * (1 - Math.exp(-elapsed / WEIGHING_SECONDS));
  }

  /** Call every frame. `weight` is what presses down on it, in N. */
  update({ throttle, rudder }: Helm, weight: number, elapsed: number): void {
    if (elapsed <= 0) return;
    const { position } = this.collider;
    const { berth } = this.#waters;
    this.#frame += (elapsed - this.#frame) * 0.1;
    const damping = Math.min(FULL_STRENGTH_FRAME / this.#frame, 1);
    const stiffness = damping ** 2;
    this.#measure(weight, elapsed);

    const isDriven = throttle !== 0 || rudder !== 0;
    this.#idle = isDriven ? 0 : this.#idle + elapsed;
    const away = Math.hypot(position[0] - berth[0], position[2] - berth[1]);
    if (isDriven) this.moored = false;
    else if (this.#idle > TIE_UP_SECONDS && away < BERTH_REACH && Math.abs(this.heading) < 0.35) {
      this.moored = true;
    }

    const ahead = rotateVector(this.#rotation, [1, 0, 0]);
    const [vx, , vz] = this.#velocity;
    // Aground, it can only get back the way it came.
    const free = Math.max(1 - this.#aground[throttle < 0 ? 0 : 1], 0);
    this.#pull(this.moored ? 0 : throttle * free, this.moored ? 0 : rudder);
    let force: [number, number, number] = [0, 0, 0];
    let turning = 0;
    if (this.moored) {
      force = [
        (berth[0] - position[0]) * LINE_STIFFNESS * stiffness - vx * LINE_DAMPING * damping,
        0,
        (berth[1] - position[2]) * LINE_STIFFNESS * stiffness - vz * LINE_DAMPING * damping,
      ];
      turning = -this.heading * 60_000 * stiffness;
    }
    const running = Math.min(Math.max(ahead[0] * vx + ahead[2] * vz, 0), MOST_LIFT_SPEED);
    const lift = BOW_LIFT * running ** 2;
    const bow = HULL[0] / 2;
    force[1] += lift;
    const torque: [number, number, number] = [
      -ahead[2] * bow * lift,
      turning,
      ahead[0] * bow * lift,
    ];
    const { ground } = this.#waters;
    if (ground) this.#touchGround(ground, force, torque, stiffness, damping);
    else torque[1] += this.#fend(force, stiffness, damping);
    this.collider.force = force;
    this.collider.torque = torque;
  }

  /**
   * Holds it up where there is less water than it needs, and pushes it back from walls. Solids only feel
   * the water otherwise, so a boat on a beach would fall through it.
   */
  #touchGround(
    ground: (x: number, z: number) => number,
    force: [number, number, number],
    torque: [number, number, number],
    stiffness: number,
    damping: number,
  ): void {
    const [x, y, z] = this.collider.position;
    this.#aground = [0, 0];
    for (const along of [-1, -0.4, 0.4, 1]) {
      for (const side of [-1, 1]) {
        const arm = rotateVector(this.#rotation, [
          (along * HULL[0]) / 2,
          -HULL[1] / 2,
          (side * HULL[2]) / 2,
        ]);
        const [px, pz] = [x + arm[0], z + arm[2]];
        const depth = Math.min(ground(px, pz) - y - arm[1], 1);
        if (depth <= 0) continue;
        const end = along < 0 ? 0 : 1;
        this.#aground[end] = Math.max(this.#aground[end], depth / DEEPLY_AGROUND);
        const reach = 0.8;
        const slopeX = (ground(px + reach, pz) - ground(px - reach, pz)) / (2 * reach);
        const slopeZ = (ground(px, pz + reach) - ground(px, pz - reach)) / (2 * reach);
        const isWall = Math.hypot(slopeX, slopeZ) > STEEPEST_GROUND;
        const size = Math.hypot(slopeX, isWall ? 0 : 1, slopeZ);
        const normal: Vec3 = [-slopeX / size, isWall ? 0 : 1 / size, -slopeZ / size];
        const [vx, vy, vz] = this.#velocity;
        const away = vx * normal[0] + vy * normal[1] + vz * normal[2];
        const push = Math.max(
          depth * FENDER_STIFFNESS * stiffness - (away * FENDER_DAMPING * damping) / 2,
          0,
        );
        const drag = isWall ? 0 : (FENDER_DAMPING * damping) / 4;
        const pull: Vec3 = [
          normal[0] * push - vx * drag,
          normal[1] * push,
          normal[2] * push - vz * drag,
        ];
        force[0] += pull[0];
        force[1] += pull[1];
        force[2] += pull[2];
        torque[0] += arm[1] * pull[2] - arm[2] * pull[1];
        torque[1] += arm[2] * pull[0] - arm[0] * pull[2];
        torque[2] += arm[0] * pull[1] - arm[1] * pull[0];
      }
    }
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

export function drawBarge(): Mesh {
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

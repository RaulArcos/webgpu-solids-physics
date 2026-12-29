import { beltSpeed } from '../excavator/excavator';
import { clamp01 } from '../island/shapes';
import {
  rotateVector,
  rotationAround,
  type Body,
  type BoxCollider,
  type Collider,
  type Model,
  type Quaternion,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';

/** What the driver does, each from -1 to 1. */
export interface Pedals {
  drive: number;
  /** To the left. */
  steer: number;
  /** Raises the blade or the arms. */
  lift: number;
  /** Tips the bucket forwards. */
  tilt: number;
}
export const HANDS_OFF: Pedals = { drive: 0, steer: 0, lift: 0, tilt: 0 };

export interface Chassis {
  /** m/s */
  readonly topSpeed: number;
  readonly reverseSpeed: number;
  /** m/s² */
  readonly acceleration: number;
  /** Radians per second at most, and radians per metre for those that cannot turn on the spot. */
  readonly turnRate: number;
  readonly curvature?: number;
  /** Metres from the middle to each belt, and half the length that stands on the ground. */
  readonly offset: number;
  readonly halfLength: number;
  /** N on the tool from which the engine slows down, and at which it stalls. */
  readonly pull: readonly [easy: number, most: number];
}

const BRAKES = 5;
const STEERING_SECONDS = 0.25;
const PULL_SECONDS = 0.2;

/** A machine that stands on belts or wheels, with some tool in front that is moved by hand. */
export abstract class Rover {
  readonly body: Body;
  abstract readonly colliders: readonly Collider[];
  abstract readonly models: readonly Model[];
  /** m/s */
  speed = 0;
  /** Metres that the left and right side have run. */
  readonly travelled: [left: number, right: number] = [0, 0];
  readonly #start: Vec3;
  readonly #chassis: Chassis;
  #turning = 0;

  constructor(position: Vec3, chassis: Chassis) {
    this.#start = position;
    this.#chassis = chassis;
    this.body = { position };
  }

  /** Left and right. */
  protected abstract readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  /** Moves the tool and everything that is drawn. */
  protected abstract work(pedals: Pedals, step: number): void;
  protected abstract park(): void;
  /** Where the tool is, for others. `moveTool` puts it there and moves everything that is drawn. */
  protected abstract readonly tool: readonly number[];
  protected abstract moveTool(tool: readonly number[]): void;
  /** The parts that the ground holds back. */
  protected readonly tools: readonly Collider[] = [];
  /** Share of its strength that the engine has left, averaged over a moment. */
  #ease = 1;

  get rotation(): Quaternion {
    return this.body.rotation ?? [0, 0, 0, 1];
  }

  get heading(): number {
    const [x, , z] = rotateVector(this.rotation, [1, 0, 0]);
    return Math.atan2(-z, x);
  }

  reset(): void {
    this.place(this.#start, 0);
    this.park();
  }

  /** Puts it down somewhere else. */
  place(position: Vec3, heading: number): void {
    this.speed = this.#turning = 0;
    this.body.position = position;
    this.body.rotation = rotationAround([0, 1, 0], (heading * 180) / Math.PI);
  }

  /** Call every frame. */
  update(pedals: Pedals, elapsed: number): void {
    if (elapsed <= 0) return;
    const step = Math.min(elapsed, 1 / 20);
    const { topSpeed, reverseSpeed, acceleration, turnRate, curvature, offset, halfLength, pull } =
      this.#chassis;
    const [easy, mostPull] = pull;
    const left =
      1 - clamp01((this.#resistance() * Math.sign(pedals.drive) - easy) / (mostPull - easy));
    this.#ease += (left - this.#ease) * (1 - Math.exp(-step / PULL_SECONDS));
    const wanted = pedals.drive * (pedals.drive < 0 ? reverseSpeed : topSpeed * this.#ease);
    const slows = Math.abs(wanted) < Math.abs(this.speed) || wanted * this.speed < 0;
    const most = (slows ? BRAKES : acceleration) * step;
    this.speed += Math.min(Math.max(wanted - this.speed, -most), most);

    const rate = curvature
      ? Math.min(Math.abs(this.speed) * curvature, turnRate) * Math.sign(this.speed)
      : turnRate;
    this.#turning +=
      (pedals.steer * rate - this.#turning) * (1 - Math.exp(-step / STEERING_SECONDS));
    // Both ends of a belt have to slip sideways in a bend, which holds it back.
    const across = this.#turning * (offset + (halfLength ** 2 / offset) * 0.7);
    this.belts.forEach((side, i) => {
      const speed = this.speed + (i === 0 ? -across : across);
      for (const belt of side) belt.belt = Math.abs(speed) < 1e-3 ? 0 : speed;
      this.travelled[i as 0 | 1] += speed * step;
    });
    this.body.force = [0, 0, 0];
    this.work(pedals, step);
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return [...this.travelled, ...this.tool];
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow([left = 0, right = 0, ...tool]: readonly number[], elapsed: number): void {
    if (elapsed <= 0) return;
    const speeds = [left, right].map((way, i) => beltSpeed(this.travelled[i]!, way, elapsed));
    this.belts.forEach((side, i) => {
      for (const belt of side) belt.belt = speeds[i]!;
    });
    this.speed = (speeds[0]! + speeds[1]!) / 2;
    this.#turning = 0;
    this.travelled[0] = left;
    this.travelled[1] = right;
    this.moveTool(tool);
  }

  /** N with which the ground pushes the tools backwards. */
  #resistance(): number {
    const [x, , z] = rotateVector(this.rotation, [1, 0, 0]);
    return this.tools.reduce((sum, { load }) => {
      const [fx, , fz] = load?.force ?? [0, 0, 0];
      return sum - fx * x - fz * z;
    }, 0);
  }

  protected box(position: Vec3, size: Vec3, density: number, friction?: number): BoxCollider {
    const { body } = this;
    return {
      shape: 'box',
      body,
      visible: false,
      position,
      size,
      density,
      ...(friction !== undefined && { friction }),
    };
  }

  protected belt(position: Vec3, size: Vec3, density: number): TrackCollider {
    const { body } = this;
    return {
      shape: 'track',
      body,
      visible: false,
      position,
      size,
      density,
      friction: 0.95,
      belt: 0,
    };
  }
}

export const leaning = (radians: number): Quaternion =>
  rotationAround([0, 0, 1], (radians * 180) / Math.PI);

import { Drivetrain, type Motor } from './drivetrain';
import { headingOf, Speedometer } from './speedometer';
import {
  feltBend,
  steadiestTurn,
  steeringAngles,
  tightestBend,
  type Axles,
  type Motion,
} from './steering';
import { beltSpeed } from '../excavator/excavator';
import { clamp01, mix } from '../shared/shapes';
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
  /** Of the handbrake, from 0 to 1, for those with a `motor`. */
  brake: number;
}
export const HANDS_OFF: Pedals = { drive: 0, steer: 0, lift: 0, tilt: 0, brake: 0 };

export interface Chassis {
  /** m/s */
  readonly topSpeed: number;
  readonly reverseSpeed: number;
  /** m/s² */
  readonly acceleration: number;
  /** Radians per second at most, and radians per metre for those on wheels. */
  readonly turnRate: number;
  readonly curvature?: number;
  /** For those with wheels that steer. The others run one side faster than the other instead. */
  readonly axles?: Axles;
  /** For wheels on springs, which the engine turns and the ground holds back. */
  readonly motor?: Motor;
  /** See `SteeringLimits`. */
  readonly grip?: number;
  readonly slip?: number;
  /**
   * m/s that the wheels may run ahead of the ground, straight on and with the wheel turned all the way, besides
   * the `TYRE_SPIN` that they need to pull. The engine eases off beyond that, since tyres that spin do not steer.
   */
  readonly wheelspin?: readonly [straight: number, turning: number];
  /**
   * N with which the air below its flat floor pulls it down for every (m/s)² ahead, close to the ground. Defaults
   * to 0.
   */
  readonly downforce?: number;
  /** Seconds that the wheels take to follow the driver. */
  readonly steeringSeconds?: number;
  /** Metres from the middle to each belt, and half the length that stands on the ground. */
  readonly offset: number;
  readonly halfLength: number;
  /** N on the tool from which the engine slows down, and at which it stalls. */
  readonly pull: readonly [easy: number, most: number];
}

const BRAKES = 5;
const STEERING_SECONDS = 0.25;
const PULL_SECONDS = 0.2;
/** Share of its speed that a tyre runs ahead of the ground by while it pulls as hard as it can. */
const TYRE_SPIN = 0.15;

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
  /** 1/m of the bend that the wheels are set to, to the left. */
  protected bend = 0;
  /** Radians that the wheels on the left and right are turned to the left, for each axle. */
  protected angles: readonly [readonly number[], readonly number[]] = [[], []];
  /** Whether someone else drives it, so that only what they send is known. */
  #isFollowing = false;

  readonly #ground: Speedometer;
  #drivetrain: Drivetrain | null = null;

  constructor(position: Vec3, chassis: Chassis) {
    this.#start = position;
    this.#chassis = chassis;
    this.body = { position };
    this.#ground = new Speedometer(this.body);
  }

  /** Call in the constructor of a machine with a `motor`. */
  protected connect(left: TrackCollider, right: TrackCollider): void {
    const { motor } = this.#chassis;
    if (motor) this.#drivetrain = new Drivetrain(motor, [left, right]);
  }

  /** Metres that a wheel is above where it stands at rest. */
  protected riseOf(side: 0 | 1, axle: number): number {
    return this.#drivetrain?.riseOf(side, axle) ?? 0;
  }

  /** Radians that a wheel has turned forwards. */
  protected turnOf(side: 0 | 1, axle: number, radius: number): number {
    if (this.#drivetrain && !this.#isFollowing) return this.#drivetrain.turnOf(side, axle);
    return this.travelled[side] / radius;
  }

  /** How it moves over the ground, seen from itself. */
  get #motion(): Motion {
    const [vx, , vz] = this.#ground.velocity;
    const [cos, sin] = [Math.cos(this.heading), Math.sin(this.heading)];
    return {
      ahead: vx * cos - vz * sin,
      aside: -vx * sin - vz * cos,
      turning: this.#ground.turning,
    };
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
    return headingOf(this.body);
  }

  reset(): void {
    this.place(this.#start, 0);
    this.park();
  }

  /** Puts it down somewhere else. */
  place(position: Vec3, heading: number): void {
    this.speed = this.#turning = this.bend = 0;
    this.#drivetrain?.reset();
    this.body.position = position;
    this.body.rotation = rotationAround([0, 1, 0], (heading * 180) / Math.PI);
  }

  /** Call every frame. */
  update(pedals: Pedals, elapsed: number): void {
    if (elapsed <= 0) return;
    const step = Math.min(elapsed, 1 / 20);
    const { topSpeed, reverseSpeed, acceleration, turnRate, curvature, offset, halfLength, pull } =
      this.#chassis;
    const { axles } = this.#chassis;
    this.#isFollowing = false;
    const [easy, mostPull] = pull;
    const left =
      1 - clamp01((this.resistance() * Math.sign(pedals.drive) - easy) / (mostPull - easy));
    this.#ease += (left - this.#ease) * (1 - Math.exp(-step / PULL_SECONDS));
    const wanted = pedals.drive * (pedals.drive < 0 ? reverseSpeed : topSpeed * this.#ease);
    const slows = Math.abs(wanted) < Math.abs(this.speed) || wanted * this.speed < 0;
    const most = (slows ? BRAKES : acceleration) * step;
    this.#ground.update(step);
    if (this.#drivetrain) {
      this.#drivetrain.update(pedals.drive, step, {
        ease: this.#ease * this.#traction(pedals),
        handbrake: pedals.brake,
      });
      this.speed = this.#drivetrain.speed;
    } else this.speed += Math.min(Math.max(wanted - this.speed, -most), most);

    // Wheels that spin say nothing about how tight a bend it can take.
    const real = this.#drivetrain ? this.#ground.speed : Math.abs(this.speed);
    const pace = Math.max(real, 0.1);
    const follow = 1 - Math.exp(-step / (this.#chassis.steeringSeconds ?? STEERING_SECONDS));
    if (axles) {
      const wanted = pedals.steer * tightestBend(axles, this.#chassis, pace);
      const feels = this.#drivetrain && this.speed > 0;
      const held = feels
        ? feltBend(axles, wanted, this.#motion, pedals.steer, steadiestTurn(this.#chassis, pace))
        : wanted;
      this.bend += (held - this.bend) * follow;
      this.#turning = this.bend * this.speed;
      this.#steer();
    } else {
      const rate = curvature
        ? Math.min(pace * curvature, turnRate) * Math.sign(this.speed)
        : turnRate;
      this.#turning += (pedals.steer * rate - this.#turning) * follow;
    }
    // Both ends of a belt have to slip sideways in a bend, which holds it back.
    const scrub = axles ? 0 : (halfLength ** 2 / offset) * 0.7;
    const across = this.#turning * (offset + scrub);
    const rims = this.#drivetrain?.rims;
    this.belts.forEach((side, i) => {
      const speed = rims?.[i as 0 | 1] ?? this.speed + (i === 0 ? -across : across);
      for (const belt of side) belt.belt = Math.abs(speed) < 1e-3 ? 0 : speed;
      this.travelled[i as 0 | 1] += speed * step;
    });
    this.body.force = this.#suction();
    this.work(pedals, step);
  }

  /** Share of its strength that the engine has left, so that the wheels do not spin. */
  #traction({ steer, drive }: Pedals): number {
    const { wheelspin } = this.#chassis;
    if (!wheelspin || !this.#drivetrain || drive * this.speed <= 0) return 1;
    const { speed } = this.#ground;
    const allowed = mix(...wheelspin, Math.abs(steer)) + TYRE_SPIN * speed;
    return 1 - clamp01((Math.abs(this.speed) - speed - allowed) / allowed);
  }

  #suction(): Vec3 {
    const { downforce = 0 } = this.#chassis;
    if (downforce === 0 || this.#drivetrain?.isFlying) return [0, 0, 0];
    return rotateVector(this.rotation, [0, -downforce * this.#motion.ahead ** 2, 0]);
  }

  #steer(): void {
    const { axles, offset } = this.#chassis;
    if (!axles) return;
    this.angles = [
      steeringAngles(axles, this.bend, -offset),
      steeringAngles(axles, this.bend, offset),
    ];
    this.belts.forEach((side, i) => {
      for (const belt of side) belt.steering = this.angles[i as 0 | 1];
    });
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
    this.#isFollowing = true;
    this.#turning = 0;
    this.travelled[0] = left;
    this.travelled[1] = right;
    this.moveTool(tool);
    this.#steer();
  }

  /** N with which the ground pushes the tools backwards. */
  protected resistance(): number {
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

export const degrees = (radians: number): number => (radians * 180) / Math.PI;

export const leaning = (radians: number): Quaternion => rotationAround([0, 0, 1], degrees(radians));

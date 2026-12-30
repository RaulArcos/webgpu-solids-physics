import {
  compoundMass,
  type Collider,
  type Suspension,
  type TrackCollider,
} from 'webgpu-solids-physics';

export interface Motor {
  /** Share of the force that goes to each axle, in the order of the collider. They add up to 1. */
  readonly drives: readonly number[];
  /** N at the rims of all wheels together: the most of the engine, and of the brakes. */
  readonly force: number;
  readonly brakes: number;
  /** N at the rim of each wheel on every axle, with the handbrake all the way up. */
  readonly handbrake: readonly number[];
  /** W */
  readonly power: number;
  /** m/s */
  readonly topSpeed: number;
  readonly reverseSpeed: number;
}

const GRAVITY = 9.81;
/** Share of the brakes that the engine is while nobody steps on a pedal. */
const ENGINE_BRAKE = 0.06;
/** Share of the way down that the springs have, from which a wheel hangs in the air. */
const HANGING = 0.9;
/** m/s below which the brakes hold a machine that nobody drives. */
const STANDING = 0.4;
/** Seconds for the pedal to go all the way down. */
const PEDAL_SECONDS = 0.18;

interface DriveOptions {
  /** Share of its strength that the engine has left. */
  readonly ease?: number;
  /** How far it is up, from 0 to 1. The driver also steps on the clutch then. */
  readonly handbrake?: number;
}

/** N on each of the two wheels of every axle, on level ground. */
function restingLoads(parts: readonly Collider[], axles: readonly number[]): readonly number[] {
  const { mass, centerOfMass } = compoundMass(parts);
  const [along] = centerOfMass;
  // The loads go up evenly from one end to the other, as if the machine were stiff and the springs were alike.
  const middle = axles.reduce((sum, x) => sum + x, 0) / axles.length;
  const spread = axles.reduce((sum, x) => sum + (x - middle) ** 2, 0);
  const weight = (mass * GRAVITY) / 2;
  return axles.map(
    (x) => weight / axles.length + (weight * (along - middle) * (x - middle)) / spread,
  );
}

/** Springs that hold up a machine made of these parts. `axles` counts from the middle of the machine. */
export const springsFor = (
  parts: readonly Collider[],
  axles: readonly number[],
  springs: Omit<Suspension, 'load'>,
): Suspension => ({ ...springs, load: restingLoads(parts, axles) });

/** Turns what the driver wants into forces on the wheels. How fast they turn is up to the ground. */
export class Drivetrain {
  readonly #motor: Motor;
  readonly #sides: readonly [TrackCollider, TrackCollider];
  #pedal = 0;
  readonly #turned: readonly [number[], number[]] = [[], []];

  constructor(motor: Motor, sides: readonly [TrackCollider, TrackCollider]) {
    this.#motor = motor;
    this.#sides = sides;
  }

  /** m/s at the rims of each side. */
  get rims(): readonly [left: number, right: number] {
    const meanOf = ({ wheels = [] }: TrackCollider) =>
      wheels.reduce((sum, { speed }) => sum + speed, 0) / Math.max(wheels.length, 1);
    return [meanOf(this.#sides[0]), meanOf(this.#sides[1])];
  }

  /** m/s of the wheels, forwards. */
  get speed(): number {
    const [left, right] = this.rims;
    return (left + right) / 2;
  }

  /** Radians that a wheel has turned since the start, forwards. */
  turnOf(side: 0 | 1, axle: number): number {
    return this.#turned[side][axle] ?? 0;
  }

  /** Metres that a wheel is above where it stands at rest. */
  riseOf(side: 0 | 1, axle: number): number {
    return this.#sides[side].wheels?.[axle]?.rise ?? 0;
  }

  /** Whether all of the wheels hang in the air. */
  get isFlying(): boolean {
    return this.#sides.every(({ suspension, wheels = [] }) =>
      wheels.every(({ rise }) => suspension && rise < -HANGING * suspension.droop),
    );
  }

  /** Call every frame. `drive` is from -1 to 1. */
  update(drive: number, elapsed: number, { ease = 1, handbrake = 0 }: DriveOptions = {}): void {
    this.#sides.forEach(({ size, wheels = [] }, side) => {
      const turned = this.#turned[side as 0 | 1];
      wheels.forEach(({ speed }, axle) => {
        turned[axle] = (turned[axle] ?? 0) + (speed / (size[1] / 2)) * elapsed;
      });
    });
    const { drives, force, brakes, handbrake: pull, power, topSpeed, reverseSpeed } = this.#motor;
    this.#pedal += (drive - this.#pedal) * (1 - Math.exp(-elapsed / PEDAL_SECONDS));
    const { speed } = this;
    const isBraking = drive * speed < 0 && Math.abs(speed) > STANDING;
    const isIdle = Math.abs(drive) < 0.02;
    const push = isBraking || isIdle ? 0 : this.#pedal * force * ease * (1 - handbrake);
    let hold = 0;
    if (isBraking) hold = Math.abs(drive);
    else if (isIdle && Math.abs(speed) < STANDING) hold = 1;
    // With the clutch in during a jump, or the wheels would pull the nose down as they slow down.
    else if (isIdle) hold = this.isFlying ? 0 : ENGINE_BRAKE;
    for (const side of this.#sides) {
      side.engine = {
        force: drives.map((share) => (push * share) / 2),
        power: (power * Math.max(...drives) * ease) / 2,
        topSpeed: drive < 0 ? reverseSpeed : topSpeed,
      };
      side.brakes = drives.map(
        (_, axle) => (hold * brakes) / 2 / drives.length + handbrake * pull[axle]!,
      );
    }
  }

  reset(): void {
    this.#pedal = 0;
    this.update(0, 1);
  }
}

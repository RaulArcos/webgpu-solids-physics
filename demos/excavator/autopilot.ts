import type { Vec3 } from 'webgpu-solids-physics';
import { LEVERS_AT_REST, type Excavator, type Levers } from './excavator';
import type { JointName, Joints } from './geometry';

export interface Move {
  /** Angles to go to. The other joints stay where they are. */
  readonly to: Partial<Joints>;
  /** Goes on after this many seconds, even if it did not get there. */
  readonly within: number;
  /** Lifts the boom a little whenever the ground is too much for the stick. */
  readonly digs?: boolean;
  /** Goes back to where it began, since digging drags the machine along and swinging twists it. */
  readonly returns?: boolean;
}

/** Radians from the goal at which a lever starts to go back to the middle. */
const EASE = 0.14;
const SWING_EASE = 0.4;
/** Share of the force of the stick at which it starts to give way. */
const TOO_HARD = 0.6;
const CLOSE_ENOUGH = 0.05;
/** Metres from where it started that do not matter. */
const OFF_SPOT = 0.12;
/** Radians from the way it faced at first that do not matter. */
const TWISTED = 0.06;

/** Something to do over and over. */
export interface Job {
  readonly moves: readonly Move[];
  /** Where to go first, and which way to face there. Without it, right where it is. */
  readonly from?: { readonly at: readonly [x: number, z: number]; readonly heading: number };
}

/** Digs in front of the machine and empties the bucket into the skip on its left. */
export const LOAD: readonly Move[] = [
  { to: { swing: 0, boom: 0.95, stick: -1.2, bucket: -0.45 }, within: 6, returns: true },
  { to: { boom: 0.35, stick: -1.05 }, within: 3 },
  { to: { boom: 0.04 }, within: 2 },
  { to: { boom: -0.02, stick: -1.75, bucket: -0.55 }, within: 4.5, digs: true },
  { to: { boom: 0.02, stick: -2, bucket: -1.9 }, within: 3, digs: true },
  // From here on the bucket stays level.
  { to: { boom: 0.12, stick: -1.75, bucket: -1.8 }, within: 1.5 },
  { to: { boom: 0.8, stick: -1.65, bucket: -2.45 }, within: 4 },
  { to: { swing: Math.PI / 2, boom: 1, stick: -1.5, bucket: -2.7 }, within: 6 },
  { to: { swing: Math.PI / 2, bucket: 0.3 }, within: 4.5 },
  { to: { bucket: -0.5 }, within: 1.5 },
];

const clamp = (lever: number) => Math.min(Math.max(lever, -1), 1);

/** How the arm is held on the road. */
const ON_THE_ROAD: Partial<Joints> = { swing: 0, boom: 0.75, stick: -1.7, bucket: -2.3 };
/** Goes on after this long, even if the arm is held back. */
const LIFT_SECONDS = 4;
/** Metres and radians that count as having arrived. */
const ARRIVED = 0.35;
const FACING = 0.05;

const turnBetween = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** Pulls the levers like an operator would. It feels nothing that a person could not. */
export class Autopilot {
  #job: Job = { moves: LOAD };
  #move = 0;
  #seconds = 0;
  /** Where it started to work. */
  #home: Vec3 | null = null;
  #homeHeading = 0;
  /** What is left of the way there. */
  #road: 'lift' | 'drive' | 'turn' | null = null;
  running = false;

  start(job: Job = { moves: LOAD }): void {
    this.#job = job;
    this.#move = this.#seconds = 0;
    this.#home = null;
    this.#road = job.from ? 'lift' : null;
    this.running = true;
  }

  stop(): void {
    this.running = false;
  }

  /** Number of the move it is at. */
  get step(): number {
    return this.#move;
  }

  read(excavator: Excavator, elapsed: number): Levers {
    this.#seconds += elapsed;
    if (this.#road) return this.#travel(excavator);
    const { moves } = this.#job;
    const { to, within, digs, returns } = moves[this.#move]!;
    const { levers, isThere: isPosed } = reach(excavator, to);
    let isThere = isPosed;
    if (!this.#home) {
      this.#home = excavator.body.position;
      this.#homeHeading = excavator.heading;
    }
    if (returns) {
      const [x, , z] = excavator.body.position;
      const [cos, sin] = [Math.cos(excavator.heading), Math.sin(excavator.heading)];
      const ahead = (x - this.#home[0]) * cos - (z - this.#home[2]) * sin;
      if (Math.abs(ahead) > OFF_SPOT) {
        levers.drive = clamp(-ahead / 0.4);
        isThere = false;
      }
      const twist = turnBetween(excavator.heading, this.#homeHeading);
      if (Math.abs(twist) > TWISTED) {
        levers.steer = clamp(twist / 0.25);
        isThere = false;
      }
    }
    if (digs) {
      const relief = Math.max(excavator.strain.stick - TOO_HARD, 0) * 4;
      levers.boom = clamp(levers.boom + relief);
    }
    if (isThere || this.#seconds > within) {
      this.#move = (this.#move + 1) % moves.length;
      this.#seconds = 0;
    }
    return levers;
  }

  #travel(excavator: Excavator): Levers {
    const { at, heading } = this.#job.from!;
    if (this.#road === 'lift') {
      // Straight up first. Driving or swinging with the bucket in the ground drags the machine along.
      const lifted = { ...ON_THE_ROAD, swing: excavator.joints.swing };
      const { levers, isThere } = reach(excavator, lifted);
      if (isThere || this.#seconds > LIFT_SECONDS) this.#road = 'drive';
      return levers;
    }
    const { levers } = reach(excavator, ON_THE_ROAD);
    const [x, , z] = excavator.body.position;
    const [dx, dz] = [at[0] - x, at[1] - z];
    const distance = Math.hypot(dx, dz);
    if (this.#road === 'drive' && distance > ARRIVED) {
      const straight = turnBetween(excavator.heading, Math.atan2(-dz, dx));
      const isBehind = Math.abs(straight) > Math.PI / 2;
      const turn = isBehind ? turnBetween(Math.PI, straight) : straight;
      levers.steer = clamp(turn / 0.25);
      const pace = clamp(distance) * Math.max(1 - Math.abs(turn) / 0.35, 0);
      levers.drive = isBehind ? -pace : pace;
      return levers;
    }
    this.#road = 'turn';
    const turn = turnBetween(excavator.heading, heading);
    levers.steer = clamp(turn / 0.25);
    if (Math.abs(turn) < FACING) {
      this.#road = null;
      this.#seconds = 0;
    }
    return levers;
  }
}

/** Moves the joints towards where they should be. */
function reach(excavator: Excavator, to: Partial<Joints>): { levers: Levers; isThere: boolean } {
  const levers = { ...LEVERS_AT_REST };
  let isThere = true;
  for (const [joint, goal] of Object.entries(to) as [JointName, number][]) {
    let left = goal - excavator.joints[joint];
    if (joint === 'swing') left = Math.atan2(Math.sin(left), Math.cos(left));
    levers[joint] = clamp(left / (joint === 'swing' ? SWING_EASE : EASE));
    if (Math.abs(left) > CLOSE_ENOUGH) isThere = false;
  }
  return { levers, isThere };
}

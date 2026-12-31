/** Which wheels of a machine steer. */
export interface Axles {
  /** Metres from the middle of the machine to each of them. */
  readonly at: readonly number[];
  readonly steers: readonly boolean[];
  /** The point on the machine that does not slip sideways: between those that do not steer. */
  readonly pivot: number;
}

export interface SteeringLimits {
  /** 1/m of the tightest bend. */
  readonly curvature?: number;
  /** Radians per second at most. */
  readonly turnRate: number;
  /** m/s² sideways that the driver asks of the wheels at most. */
  readonly grip?: number;
  /** Radians that a tyre has to point into a bend before it holds sideways with all of its grip. */
  readonly slip?: number;
}

const TYRE_SLIP = 0.09;

/** 1/m of the tightest bend that a driver steers for at so many m/s. */
export function tightestBend(
  { at, pivot }: Axles,
  { curvature = Infinity, turnRate, grip = Infinity, slip = TYRE_SLIP }: SteeringLimits,
  pace: number,
): number {
  const reach = Math.max(...at.map((x) => Math.abs(x - pivot)));
  return Math.min(curvature, turnRate / pace, grip / pace ** 2 + slip / reach);
}

/** Radians per second that a machine can keep turning with at so many m/s, before its tyres slide. */
export const steadiestTurn = (
  { curvature = Infinity, turnRate, grip = Infinity }: SteeringLimits,
  pace: number,
): number => Math.min(curvature * pace, turnRate, grip / pace);

/** Radians between the way that a tyre points and the way it goes, from which it only ploughs. */
const PLOUGHING = 0.25;
/** Share of a slide that the wheels turn back into, as the castor of a front axle makes them do. */
const CASTOR = 0.6;
/** Radians of it that are normal in a bend, and of a drift that the driver asks for with the wheel turned all the way. */
const EASY_SLIDE = 0.06;
const DRIFT = 0.35;
/** Radians of a drift from which it should not turn any faster, until it should not turn at all. */
const DRIFTS = [0.12, 0.7] as const;
/** Seconds of turning faster than the bend asks for that the wheels are turned back by, before the tail is out. */
const CATCH = 0.6;
/**
 * The most of that at speed, as a share of what stops the turn at once. The same angle turns a fast machine much
 * more, and the driver feels it a moment late, so with any more of it the machine would swing from side to side.
 */
const CALM = 1;
/** m/s below which the wheels may be turned all the way anyhow, and from which they may not. */
const CREEPING = 1;
const ROLLING = 3;

/** How a machine moves over the ground, seen from itself: m/s ahead and to the left, and radians per second. */
export interface Motion {
  readonly ahead: number;
  readonly aside: number;
  readonly turning: number;
}

/**
 * 1/m of the bend that a driver holds who wants another one, but feels when the front tyres let go. In loose
 * ground they stop biting early, and turning them further would only slow the machine down. When the tail
 * slides further than the driver asks for with `steer`, from -1 to 1, or
 * it turns faster than the `steadiest` that it can keep up, the wheels turn back into it.
 */
export function feltBend(
  { at, steers, pivot }: Axles,
  wanted: number,
  motion: Motion,
  steer = 0,
  steadiest = Infinity,
): number {
  const front = Math.max(...at.filter((_, i) => steers[i]));
  const going = Math.atan2(motion.aside + motion.turning * front, Math.max(motion.ahead, 0.1));
  const slow = Math.min(Math.max((ROLLING - motion.ahead) / (ROLLING - CREEPING), 0), 1);
  const slip = PLOUGHING + slow * Math.PI;
  const reach = front - pivot;
  const slide = motion.ahead > ROLLING ? Math.atan2(motion.aside, motion.ahead) : 0;
  // The tail goes out to the other side of the bend.
  const asked = DRIFT * Math.max(-steer * Math.sign(slide), 0);
  const tooFar = Math.min(Math.max(Math.abs(slide) - EASY_SLIDE - asked, 0), 0.6);
  const calm =
    1 - Math.min(Math.max((Math.abs(slide) - DRIFTS[0]) / (DRIFTS[1] - DRIFTS[0]), 0), 1);
  const bendRate = Math.sign(wanted) * Math.min(Math.abs(wanted * motion.ahead), steadiest * calm);
  const spare = Math.sign(motion.turning) * (motion.turning - bendRate);
  const caught =
    motion.ahead > ROLLING
      ? Math.sign(motion.turning) *
        Math.max(spare, 0) *
        Math.min(CATCH, (CALM * reach) / motion.ahead)
      : 0;
  const angle = Math.atan(wanted * reach) + CASTOR * Math.sign(slide) * tooFar - caught;
  const held = Math.min(Math.max(angle, going - slip), going + slip);
  // No joint turns any further than that.
  return Math.tan(Math.min(Math.max(held, -1), 1)) / reach;
}

/**
 * Radians that the wheels on each axle are turned to the left for a bend of so many 1/m, for wheels that are
 * `right` metres right of the middle. Those on the inside turn further, as their circle is smaller.
 */
export const steeringAngles = (
  { at, steers, pivot }: Axles,
  bend: number,
  right = 0,
): readonly number[] =>
  at.map((x, i) => (steers[i] ? Math.atan((bend * (x - pivot)) / (1 + bend * right)) : 0));

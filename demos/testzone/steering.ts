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
}

/** Radians that a tyre has to point into a bend before it holds sideways with all of its grip. */
const TYRE_SLIP = 0.09;

/** 1/m of the tightest bend that a driver steers for at so many m/s. */
export function tightestBend(
  { at, pivot }: Axles,
  { curvature = Infinity, turnRate, grip = Infinity }: SteeringLimits,
  pace: number,
): number {
  const reach = Math.max(...at.map((x) => Math.abs(x - pivot)));
  return Math.min(curvature, turnRate / pace, grip / pace ** 2 + TYRE_SLIP / reach);
}

/** Share of a slide that the wheels turn back into, as the castor of a front axle makes them do. */
const CASTOR = 1.2;
/** Radians of it that are normal in a bend. */
const EASY_SLIDE = 0.06;
/** m/s from which it does. */
const CASTOR_SPEED = 3;

/** 1/m to add to a bend while the machine points `slide` radians further left than where it goes. */
export function castor({ at, pivot }: Axles, slide: number, pace: number): number {
  if (pace < CASTOR_SPEED) return 0;
  const reach = Math.max(...at.map((x) => Math.abs(x - pivot)));
  const tooFar = Math.min(Math.max(Math.abs(slide) - EASY_SLIDE, 0), 0.6);
  return (-CASTOR * Math.sign(slide) * tooFar) / reach;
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

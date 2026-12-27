import { BUCKET_PROFILE, type Vec3 } from 'webgpu-solids-physics';

/**
 * Sizes of a crawler excavator of about 14 tonnes, in metres. Everything on the arm is described in
 * the plane it moves in: x forwards and y up from the slewing ring.
 */

export type Point = readonly [x: number, y: number];

/** Height of the slewing ring above the bottom of the tracks. */
export const RING_HEIGHT = 1;

export const TRACK = { length: 3.9, height: 0.84, width: 0.9, offset: 1.18 } as const;

/** Where the boom is hinged to the house. */
export const BOOM_PIVOT: Point = [0.5, 0.55];
export const BOOM_LENGTH = 4;
/** The boom is bent here, seen from its own hinge. */
export const BOOM_BEND: Point = [1.8, 0.62];
export const STICK_LENGTH = 2.1;

/** Room in the bucket: from the hinge to the teeth, depth and width. */
export const BUCKET_SIZE = [1.3, 0.72, 1.25] as const;
export const BUCKET_WIDTH = BUCKET_SIZE[2];
/** Inside of the bucket seen from the side, from the teeth to the hinge. */
export const BUCKET_OUTLINE: readonly Point[] = BUCKET_PROFILE.map(([x, y]) => [
  x * BUCKET_SIZE[0],
  y * BUCKET_SIZE[1],
]);

/** Hinges of the bucket linkage: on the stick, and on the bucket. */
export const ROCKER_PIVOT: Point = [STICK_LENGTH - 0.36, 0.02];
export const BUCKET_EAR: Point = [-0.146, 0.318];
export const LINK_LENGTH = 0.46;

export const turnPoint = ([x, y]: Point, angle: number): Point => [
  x * Math.cos(angle) - y * Math.sin(angle),
  x * Math.sin(angle) + y * Math.cos(angle),
];
export const addPoints = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];

/** Radians. All are 0 when the arm is stretched out straight ahead. */
export interface Joints {
  /** Growing turns left, seen from above. */
  swing: number;
  /** Growing raises it. */
  boom: number;
  /** Growing stretches it out. */
  stick: number;
  /** Growing opens it, and curling makes it smaller. */
  bucket: number;
}
export type JointName = keyof Joints;

/** Position and angle of each part of the arm in its plane. */
export function solveArm({ boom, stick, bucket }: Joints) {
  const stickAngle = boom + stick;
  const bucketAngle = stickAngle + bucket;
  const elbow = addPoints(BOOM_PIVOT, turnPoint([BOOM_LENGTH, 0], boom));
  const wrist = addPoints(elbow, turnPoint([STICK_LENGTH, 0], stickAngle));
  return {
    boom: { at: BOOM_PIVOT, angle: boom },
    stick: { at: elbow, angle: stickAngle },
    bucket: { at: wrist, angle: bucketAngle },
  };
}
export type ArmPose = ReturnType<typeof solveArm>;

/** Point of a part, in the plane of the arm. */
export const pointOn = ({ at, angle }: { at: Point; angle: number }, point: Point): Point =>
  addPoints(at, turnPoint(point, angle));

/** Where two bars of length `reach` from `a` and `b` meet, to the left of the way from a to b. */
export function joinBars(a: Point, b: Point, reach: number): Point {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const distance = Math.hypot(dx, dy) || 1e-6;
  const height = Math.sqrt(Math.max(reach ** 2 - (distance / 2) ** 2, 0)) / distance;
  return [(a[0] + b[0]) / 2 - dy * height, (a[1] + b[1]) / 2 + dx * height];
}

/** From the plane of the arm to the body, which has its origin below the ring on the ground. */
export function toBody([x, y]: Point, z: number, swing: number): Vec3 {
  const [c, s] = [Math.cos(swing), Math.sin(swing)];
  return [x * c + z * s, RING_HEIGHT + y, z * c - x * s];
}

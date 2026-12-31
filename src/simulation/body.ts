import { SolidsError } from '../errors';
import { NO_ROTATION, rotateVector, type Quaternion } from '../math/quaternion';
import { add, scale, subtract, type Vec3 } from '../math/vec3';
import { massProperties, type Collider } from './collider';
import type { Motion } from './pose';

/**
 * A machine made of several colliders that move as one, such as a digger. Give each of them this as
 * their `body`: their `position` and `rotation` are then relative to it, and moving them moves that
 * part of the machine. Together their densities decide how heavy it is and where it tips over.
 */
export interface Body {
  /**
   * Follows the machine, a few frames late: `poseOf` knows where it is by now. Assign a new value to put
   * it somewhere else.
   */
  position: Vec3;
  rotation?: Quaternion;
  /** How it moves, as late as its `position`. Set by the engine. */
  motion?: Motion;
  /** Extra push in newtons at the centre of mass, in world directions. */
  force?: Vec3;
  /** Extra turning force in newton metres around the world axes. */
  torque?: Vec3;
  /**
   * Holds it where it is, so that the ground around it can fall asleep. For machines that nobody
   * uses: nothing moves them, and their loads keep the last value.
   */
  parked?: boolean;
  /**
   * Goes where `position` and `rotation` say, whatever pushes against it, and shoves the ground aside
   * on the way. For machines that something else moves, such as another player. Set a pose in every
   * frame: it glides from one to the next, and a step of more than a metre puts it down there.
   */
  guided?: boolean;
}

/** What the material does to a collider, averaged over the last moment. In world directions. */
export interface Load {
  /** Newtons. */
  readonly force: Vec3;
  /** Newton metres around the middle of the collider. */
  readonly torque: Vec3;
}

export interface CompoundMass {
  /** kg */
  readonly mass: number;
  /** Relative to the body. */
  readonly centerOfMass: Vec3;
  /** Inverse of the inertia tensor around the centre of mass, in the axes of the body. By column. */
  readonly inverseInertia: readonly [Vec3, Vec3, Vec3];
}

/** Adds up the parts of a machine. Those without a density weigh nothing. */
export function compoundMass(parts: readonly Collider[]): CompoundMass {
  const weighted = parts.flatMap((part) => {
    const properties = massProperties(part);
    return properties ? [{ ...properties, part }] : [];
  });
  const mass = weighted.reduce((sum, part) => sum + part.mass, 0);
  if (!(mass > 0)) {
    throw new SolidsError('invalid-option', 'A body needs a collider with a density');
  }
  let center: Vec3 = [0, 0, 0];
  for (const { part, mass: own } of weighted)
    center = add(center, scale(part.position, own / mass));

  // Symmetric tensor: xx, yy, zz, xy, xz, yz.
  const sum = [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
  for (const { part, mass: own, inertia } of weighted) {
    const rotation = part.rotation ?? NO_ROTATION;
    const axes = [
      rotateVector(rotation, [1, 0, 0]),
      rotateVector(rotation, [0, 1, 0]),
      rotateVector(rotation, [0, 0, 1]),
    ] as const;
    const [x, y, z] = subtract(part.position, center);
    const shift = [y * y + z * z, x * x + z * z, x * x + y * y, -x * y, -x * z, -y * z];
    const turned = (i: 0 | 1 | 2, j: 0 | 1 | 2) =>
      inertia[0] * axes[0][i] * axes[0][j] +
      inertia[1] * axes[1][i] * axes[1][j] +
      inertia[2] * axes[2][i] * axes[2][j];
    sum[0] += turned(0, 0) + own * shift[0]!;
    sum[1] += turned(1, 1) + own * shift[1]!;
    sum[2] += turned(2, 2) + own * shift[2]!;
    sum[3] += turned(0, 1) + own * shift[3]!;
    sum[4] += turned(0, 2) + own * shift[4]!;
    sum[5] += turned(1, 2) + own * shift[5]!;
  }
  const [xx, yy, zz, xy, xz, yz] = sum;
  const a = yy * zz - yz * yz;
  const b = xz * yz - xy * zz;
  const c = xy * yz - xz * yy;
  const determinant = xx * a + xy * b + xz * c;
  const d = (xx * zz - xz * xz) / determinant;
  const e = (xy * xz - xx * yz) / determinant;
  const f = (xx * yy - xy * xy) / determinant;
  return {
    mass,
    centerOfMass: center,
    inverseInertia: [
      [a / determinant, b / determinant, c / determinant],
      [b / determinant, d, e],
      [c / determinant, e, f],
    ],
  };
}

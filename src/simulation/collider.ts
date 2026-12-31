import { SolidsError } from '../errors';
import type { Quaternion } from '../math/quaternion';
import { length, type Vec3 } from '../math/vec3';
import type { Body, Load } from './body';
import type { Motion } from './pose';

interface ColliderBase {
  /** Centre of the solid. Assign a new value to move it. */
  position: Vec3;
  /** Use `rotationAround` to create one. */
  rotation?: Quaternion;
  /**
   * In kg/m³. Set it to let the water carry the solid: below 1000 it floats, above it sinks.
   * `position` and `rotation` then follow the solid, a few frames late. Without a density, the
   * solid stays where you put it.
   *
   * Floating solids should be at least a few grid cells thick. They bounce off the tank walls, but
   * pass through other solids.
   */
  density?: number;
  /**
   * Extra push on a loose solid in newtons, such as an engine. In world directions,
   * at the centre. Stays on until you change it.
   */
  force?: Vec3;
  /** Extra turning force on a loose solid, in newton metres around the world axes. */
  torque?: Vec3;
  /** How a loose solid moves, as late as its `position`. Set by the engine. */
  motion?: Motion;
  /** `#rgb` or `#rrggbb`. Defaults to the `colliderColor` of the appearance. */
  color?: string;
  /** False to feel but not see it, for example because a `Model` is drawn in its place. */
  visible?: boolean;
  /** Friction with the material, instead of the `colliderFriction` of the tank. */
  friction?: number;
  /**
   * Speed in m/s of a belt that runs around the solid, like the tracks of a digger or a conveyor.
   * Forwards is towards the solid's own x axis.
   */
  belt?: number;
  /**
   * For the blade or bucket of a machine on ground that can be dug everywhere (`terrain`). Such a part
   * goes through the loose ground, where other parts stand on it. From just above 0 to 1: how easily it
   * goes deeper, since solids thinner than two grid cells leak but a real cutting edge is thin.
   */
  digs?: number;
  /** Makes it part of a machine. `position` and `rotation` are then relative to that. */
  body?: Body;
  /** Keep `load` up to date. Always on for the parts of a `body`. */
  measureLoad?: boolean;
  /** Filled in by the simulation, a few frames late. */
  load?: Load;
}

export interface SphereCollider extends ColliderBase {
  readonly shape: 'sphere';
  readonly radius: number;
}

export interface BoxCollider extends ColliderBase {
  readonly shape: 'box';
  /** Full size on each axis. Grains may get through anything thinner than two grid cells. */
  readonly size: Vec3;
}

/** A box with a round front and back, for the tracks of a vehicle. */
export interface TrackCollider extends ColliderBase {
  readonly shape: 'track';
  /** Full size on each axis. The ends are half circles as high as the track. */
  readonly size: Vec3;
  /**
   * For a row of wheels as high as the track instead: where their middles are along x, in metres from
   * the middle. At most 4. As part of a `body`, they only stand on the ground there.
   */
  readonly axles?: readonly number[];
  /**
   * Blocks or paddles on the tread, whose tips are at the outside of the wheel. In loose ground they push
   * the soil between them, so they hold better the deeper they are in, and throw more of it. With `axles`.
   */
  readonly lugs?: Lugs;
  /** How many times as well as plain rubber the tread holds, on any ground. Defaults to 1. With `suspension`. */
  readonly grip?: number;
  /** Radians that the wheels on each of the `axles` are turned to the left. Defaults to 0. */
  steering?: readonly number[];
  /**
   * Puts every wheel on a spring of its own. The wheels then turn freely instead of running at the speed
   * of `belt`: `engine` and `brakes` act on them, and so does the ground. Needs `axles` and a `body`.
   */
  readonly suspension?: Suspension;
  engine?: Engine;
  /** N at the rim that the brakes hold each wheel with, at most. Defaults to 0. */
  brakes?: readonly number[];
  /** Filled in by the simulation, a few frames late. One for each of the `axles`, with `suspension`. */
  wheels?: readonly WheelState[];
}

export interface Lugs {
  /** Metres that they stand out. */
  readonly height: number;
  /** Metres from one row to the next. */
  readonly gap: number;
}

/** What holds up a machine on wheels. The wheels are where the collider is while it stands still. */
export interface Suspension {
  /** N on each wheel while the machine stands on level ground. */
  readonly load: readonly number[];
  /** Metres that this load presses the springs together. Less is stiffer. */
  readonly sag: number;
  /** Metres that a wheel can move down and up from there. */
  readonly droop: number;
  readonly bump: number;
  /** Share of the damping that would stop it without swinging. */
  readonly damping: number;
  /** kg of each wheel, on top of what the `density` gives. */
  readonly wheelMass: number;
}

export interface Engine {
  /** N at the rim of each wheel, forwards. */
  readonly force: readonly number[];
  /** W for each wheel. From some speed on there is less force, or it would be more than this. */
  readonly power: number;
  /** m/s at the rim from which it does not push any more. */
  readonly topSpeed: number;
}

export interface WheelState {
  /** Metres above where it is at rest. */
  readonly rise: number;
  /** m/s at the rim, forwards. */
  readonly speed: number;
}

/**
 * An open bucket, such as that of a digger. Give it a `Model` to look at, since it is only felt.
 *
 * Seen from the side, x goes from the hinge to the teeth, and the shell bulges out towards y. The
 * opening looks towards negative y. See `BUCKET_PROFILE` for the exact outline.
 */
export interface BucketCollider extends ColliderBase {
  readonly shape: 'bucket';
  /**
   * Room inside: from hinge to teeth, depth and width. The walls come on top of that, a little
   * thicker than a grid cell. For the mass, `density` counts as if this were a solid block.
   */
  readonly size: Vec3;
}

/** A box without a lid, such as a skip or the hold of a barge. Only felt, so give it a `Model`. */
export interface ContainerCollider extends ColliderBase {
  readonly shape: 'container';
  /**
   * Full size on each axis, measured outside. The walls and the floor are two grid cells thick. For
   * the mass, `density` counts as if this were a solid block.
   */
  readonly size: Vec3;
}

/** Inside of a bucket seen from the side, from the teeth to the hinge, as shares of its size. */
export const BUCKET_PROFILE = [
  [1, 0],
  [0.77, 0.66],
  [0.49, 1],
  [0.18, 0.83],
  [0.03, 0.2],
] as const;

/**
 * A solid that the material piles up against. Those of a `SolidsLayer` are only felt by the material,
 * and not by the water around it.
 */
export type Collider =
  SphereCollider | BoxCollider | TrackCollider | BucketCollider | ContainerCollider;

/** Whether the grains carry it by itself, not as part of a body. */
export const isLoose = ({ density, body }: Collider): boolean =>
  density !== undefined && body === undefined;

/**
 * Values of `shape` in the shaders. 0 marks an unused slot, and 3 to 5 and 9 are the boats
 * of webgpu-water-physics.
 */
export const SHAPE_IDS = { sphere: 1, box: 2, track: 6, bucket: 7, container: 8 } as const;

export function shapeId(collider: Collider): number {
  return SHAPE_IDS[collider.shape];
}

/** Half the size on each axis. */
export function colliderExtent(collider: Collider): Vec3 {
  if (collider.shape === 'sphere') return [collider.radius, collider.radius, collider.radius];
  const [x, y, z] = collider.size;
  return [x / 2, y / 2, z / 2];
}

/** Radius of a sphere around it, where `extent` is in cells. */
export function boundingRadius(collider: Collider, extent: Vec3): number {
  // The walls of a bucket lie outside of its extent, see collider.wgsl.
  return length(extent) + (collider.shape === 'bucket' ? 1.7 : 0);
}

export interface MassProperties {
  readonly mass: number;
  /** Moments of inertia around the solid's own axes. */
  readonly inertia: Vec3;
}

/** In kg and metres, or null for a solid that does not move by itself. */
export function massProperties(collider: Collider): MassProperties | null {
  const { density } = collider;
  if (density === undefined) return null;
  if (!(density > 0)) throw new SolidsError('invalid-option', 'density must be greater than 0');

  if (collider.shape === 'sphere') {
    const mass = density * (4 / 3) * Math.PI * collider.radius ** 3;
    const moment = 0.4 * mass * collider.radius ** 2;
    return { mass, inertia: [moment, moment, moment] };
  }
  const [x, y, z] = collider.size;
  const mass = density * x * y * z;
  return {
    mass,
    inertia: [
      (mass * (y * y + z * z)) / 12,
      (mass * (x * x + z * z)) / 12,
      (mass * (x * x + y * y)) / 12,
    ],
  };
}

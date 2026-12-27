import { SolidsError } from '../errors';
import type { Quaternion } from '../math/quaternion';
import type { Vec3 } from '../math/vec3';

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
  /** `#rgb` or `#rrggbb`. Defaults to the `colliderColor` of the appearance. */
  color?: string;
}

export interface SphereCollider extends ColliderBase {
  readonly shape: 'sphere';
  readonly radius: number;
}

export interface BoxCollider extends ColliderBase {
  readonly shape: 'box';
  /** Full size on each axis. */
  readonly size: Vec3;
}

/** A solid that the material piles up against. */
export type Collider = SphereCollider | BoxCollider;

/**
 * Values of `shape` in the shaders. 0 marks an unused slot, and 3 to 5 are the boats of
 * webgpu-water-physics.
 */
export const SHAPE_IDS = { sphere: 1, box: 2 } as const;

export function shapeId(collider: Collider): number {
  return SHAPE_IDS[collider.shape];
}

/** Half the size on each axis. */
export function colliderExtent(collider: Collider): Vec3 {
  if (collider.shape === 'sphere') return [collider.radius, collider.radius, collider.radius];
  const [x, y, z] = collider.size;
  return [x / 2, y / 2, z / 2];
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

import type { Quaternion } from '../math/quaternion';
import type { Vec3 } from '../math/vec3';

/** Triangles to draw. Reuse one mesh for as many models as you like, and do not change it. */
export interface Mesh {
  /** Corners in metres, nine numbers per triangle, counterclockwise seen from outside. */
  readonly positions: Float32Array;
  /** Unit length, one per corner. */
  readonly normals: Float32Array;
  /**
   * Four numbers per corner: red, green and blue from 0 to 1 as in CSS, and how shiny it is from 0
   * for rubber to 1 for glass.
   */
  readonly colors: Float32Array;
  /**
   * For land: size in metres of the grains or blades that it looks like it is made of. The fourth
   * number of each color is then how wet it is.
   */
  readonly grain?: number;
}

/**
 * Something to look at. The material does not feel it, so put colliders with `visible: false` in
 * its place.
 */
export interface Model {
  readonly mesh: Mesh;
  /**
   * Moves along with a body, or with a floating collider of the water engine. `position` and
   * `rotation` are then relative to it.
   */
  body?: { readonly position: Vec3; readonly rotation?: Quaternion };
  position?: Vec3;
  rotation?: Quaternion;
  /** Defaults to true. */
  visible?: boolean;
  /**
   * Never moves. In a large world, only such models throw shadows outside of the simulated part, since
   * those are drawn once.
   */
  readonly still?: boolean;
}

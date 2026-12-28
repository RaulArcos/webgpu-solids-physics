import { SolidsError } from '../errors';
import type { Vec3 } from '../math/vec3';
import type { LandOptions } from './living-land';
import type { Material } from './material';

/** The ground at one place of a `terrain`. */
export interface TerrainPoint {
  /** Of the surface, in metres above the floor. */
  readonly height: number;
  /** Down to where it can be dug, in metres above the floor. */
  readonly bed: number;
  /** Name of a material. Defaults to the `material` option. */
  readonly material?: string;
  /** What the surface looks like until somebody disturbs it, such as grass. Defaults to `material`. */
  readonly cover?: string;
  /**
   * Metres to the nearest pavement, negative on it. It is as hard as the bedrock. Its edge is sharp,
   * however far apart the points are. Leave it out far away from any.
   */
  readonly toPavement?: number;
  /** How much of the swell gets here, 0 to 1. */
  readonly exposure?: number;
  /** For hollows that are deeper than the sea but dry. */
  readonly isDry?: boolean;
}

/** Ground that can be dug everywhere, however large the world is. */
export interface TerrainOptions {
  /** Called once for a lot of places at the start. */
  at(x: number, z: number): TerrainPoint;
  /** Metres between those places. Defaults to 0.5. */
  readonly resolution?: number;
  /** Level of the sea in metres above the floor. */
  readonly seaLevel: number;
  /** Largest distance between `height` and `bed` where people dig, in metres. Decides the memory. */
  readonly depth: number;
  /**
   * Metres from the `focus` to each side in which the ground is made of grains. It has to be a few metres
   * less than half of the `detailArea`. Defaults to 9.
   */
  readonly reach?: number;
  /**
   * Metres along the edge of that where the surface gives way to the grains bit by bit, so that one does
   * not see it follow. Defaults to 2, and 0 changes over at once.
   */
  readonly blend?: number;
  /** How far machines sink into loose ground at most, in metres. Defaults to 0.05. */
  readonly give?: number;
  /** Name of the material of the pavement. */
  readonly pavement?: string;
  /** Metres that the white line along its edge is wide. Defaults to 0 for none. */
  readonly edgeLine?: number;
}

/** Room inside of a solid, such as the bed of a truck. What is in it does not become part of the ground. */
export interface Hold {
  /** One of the `colliders` of the layer or of the water. */
  readonly solid: object;
  /** Corners of the room, in metres from the middle of the solid and along its own axes. */
  readonly min: Vec3;
  readonly max: Vec3;
}

const FAR = 1e3;

export function toLand(
  options: TerrainOptions,
  materials: readonly Material[],
  indexOf: (name?: string) => number,
): LandOptions {
  const { resolution = 0.5, seaLevel, depth, reach = 9, give = 0.05, pavement } = options;
  for (const [name, value] of Object.entries({ resolution, depth, reach })) {
    if (!(value > 0)) {
      throw new SolidsError('invalid-option', `terrain.${name} must be greater than 0`);
    }
  }
  return {
    resolution,
    seaLevel,
    depth,
    reach,
    blend: Math.max(options.blend ?? 2, 0),
    give,
    edgeLine: options.edgeLine ?? 0,
    pavement: pavement === undefined ? materials.length : indexOf(pavement),
    wetness: materials.map(({ wetness }) => wetness),
    pointAt: (x, z) => {
      const point = options.at(x, z);
      if (!Number.isFinite(point.height) || !Number.isFinite(point.bed)) {
        throw new SolidsError('invalid-option', 'The height of a terrain is not a number');
      }
      const material = indexOf(point.material);
      return {
        height: Math.max(point.height, 0),
        bed: Math.min(Math.max(point.bed, 0), Math.max(point.height, 0)),
        material,
        cover: point.cover === undefined ? material : indexOf(point.cover),
        pavement: pavement === undefined ? FAR : (point.toPavement ?? FAR),
        exposure: Math.min(Math.max(point.exposure ?? 1, 0), 1),
        isDry: point.isDry ?? false,
      };
    },
  };
}

import type { MaterialOptions } from '../../src';
import type { TerrainPoint } from '../../src/water';
import { LAND_SOILS } from '../../demos/offroad/soils';

/** Level ground with nothing on it: a flat bed below the sea on the one half, and soil on the other. */
export const WORLD = { width: 400, depth: 400 } as const;
export const SEA_LEVEL = 1.7;
export const DEPTH = 1.9;
export const SOILS: Readonly<Record<string, MaterialOptions>> = LAND_SOILS;
export const AT_SEA = [-60, -130] as const;
export const ON_LAND = [-14, 60] as const;

const SEABED = 0.06;
const LAND = 2.75;

export const surface = (_x: number, z: number): number =>
  Math.min(Math.max(SEABED + 0.1 * z, SEABED), LAND);
export const exposure = (x: number, z: number): number => (surface(x, z) < SEA_LEVEL - 1 ? 1 : 0);
export const terrainAt = (x: number, z: number): TerrainPoint => {
  const height = surface(x, z);
  return {
    height,
    bed: Math.max(height - DEPTH, 0),
    material: 'topsoil',
    exposure: exposure(x, z),
  };
};

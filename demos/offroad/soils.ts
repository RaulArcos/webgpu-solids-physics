import type { MaterialOptions } from 'webgpu-solids-physics';
import { COAST_SOILS } from '../coast/landscape';
import { SOILS } from '../excavator/terrain';

export const LAND_SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: COAST_SOILS.topsoil!,
  sand: COAST_SOILS.sand!,
  gravel: COAST_SOILS.gravel!,
  // As strong as they are at full size, or nothing could drive there.
  clay: { base: 'clay', cohesion: 9000, dampCohesion: 9000, brittleness: 8, healing: 0.5 },
  mud: SOILS.mud!,
  snow: { base: 'snow', color: '#e3e8ee', cohesion: 2000, dampCohesion: 2500 },
  // Only what the land looks like until somebody drives or digs there.
  grass: { base: 'dirt', color: '#76853f', variation: 0.5, grainSize: 0.03 },
  asphalt: { base: 'gravel', color: '#4b4d50', variation: 0.35, grainSize: 0.012 },
};
